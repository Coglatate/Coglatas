using System.Text;
using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Application.Projects;
using Coglatas.Application.Security.Redaction;
using Coglatas.Application.SurveyFeedback;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Application.Tenancy;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Tests.Aq;

public sealed class FeedbackCsvLifecycleTests
{
    [Fact]
    public async Task RequestGrantAndDownloadReauthorizeAndReplayOnlyOriginalReceipts()
    {
        var fixture = new Fixture();
        var service = fixture.CreateService();
        var input = new FeedbackCsvRequest("detail", ["questionLabel", "answerValue"]);

        var first = await service.RequestAsync(fixture.Scope.Id, input, "request-key", "request-1", CancellationToken.None);
        var replay = await service.RequestAsync(fixture.Scope.Id, input, "request-key", "request-2", CancellationToken.None);
        var conflict = await service.RequestAsync(fixture.Scope.Id,
            new FeedbackCsvRequest("detail", ["questionLabel"]), "request-key", "request-3", CancellationToken.None);

        Assert.True(first.IsSuccess);
        Assert.Equal(first.Value, replay.Value);
        Assert.Equal("IdempotencyConflict", conflict.ErrorDetail!.Code);
        Assert.Single(fixture.Requests);
        Assert.Equal("queued", first.Value!.Data.State);

        var id = first.Value.Data.ExportRequestId;
        Assert.Equal("ready", (await service.StatusAsync(id, CancellationToken.None)).Value!.State);
        var grant = await service.GrantAsync(id, "download-key", "grant-1", CancellationToken.None);
        var grantReplay = await service.GrantAsync(id, "download-key", "grant-2", CancellationToken.None);
        Assert.True(grant.IsSuccess);
        Assert.Equal(grant.Value, grantReplay.Value);
        Assert.Single(fixture.Grants);

        var file = await service.DownloadAsync(id, grant.Value!.Data.GrantId, CancellationToken.None);
        Assert.True(file.IsSuccess);
        Assert.Contains("visible feedback", Encoding.UTF8.GetString(file.Value!.Content));
        Assert.Contains(fixture.Audits, item => item.Action == "SurveyFeedbackCsvDeliveryAuthorized");

        fixture.Scope = fixture.Scope with { ResultsStopped = true };
        var stopped = await service.DownloadAsync(id, grant.Value.Data.GrantId, CancellationToken.None);
        Assert.Equal("NotFound", stopped.ErrorDetail!.Code);
        Assert.Null(stopped.Value);
    }

    [Fact]
    public async Task PublicationSelectionSurvivesLegacyRequestGrantAndDeliveryAndBindsReplay()
    {
        var fixture = new Fixture();
        var service = fixture.CreateService();
        var input = new FeedbackCsvRequest("detail", ["answerValue"], "historic-version");
        var created = await service.RequestAsync(fixture.Scope.Id, input, "pinned-request", "request", CancellationToken.None);
        Assert.True(created.IsSuccess);
        Assert.Equal("historic-version", Assert.Single(fixture.Requests).PublicationVersionRef);

        var changed = await service.RequestAsync(fixture.Scope.Id, input with { VersionRef = "another-version" },
            "pinned-request", "replay", CancellationToken.None);
        Assert.Equal("IdempotencyConflict", changed.ErrorDetail!.Code);

        var id = created.Value!.Data.ExportRequestId;
        var grant = await service.GrantAsync(id, "pinned-grant", "grant", CancellationToken.None);
        Assert.True(grant.IsSuccess);
        var file = await service.DownloadAsync(id, grant.Value!.Data.GrantId, CancellationToken.None);
        Assert.True(file.IsSuccess);
        Assert.NotEmpty(fixture.ReadVersions);
        Assert.All(fixture.ReadVersions, version => Assert.Equal("historic-version", version));
    }

    [Fact]
    public async Task DeniesNamesGrantOnlyActorsAndSessionLossBeforePersisting()
    {
        var fixture = new Fixture();
        var service = fixture.CreateService();
        var identity = await service.RequestAsync(fixture.Scope.Id, new("detail", ["respondentName"]),
            "identity-key", "request-1", CancellationToken.None);
        Assert.Equal("RestrictedFieldDenied", identity.ErrorDetail!.Code);
        Assert.Equal(0, fixture.SourceReads);

        fixture.Reviewer = false;
        fixture.GrantOnly = true;
        var grantOnly = await service.RequestAsync(fixture.Scope.Id, new("detail", ["answerValue"]),
            "grant-only-key", "request-2", CancellationToken.None);
        Assert.Equal("CapabilityDenied", grantOnly.ErrorDetail!.Code);
        Assert.Equal(0, fixture.SourceReads);

        fixture.GrantOnly = false;
        fixture.Reviewer = true;
        fixture.OnRead = () => fixture.Session.RevokedAt = fixture.UtcNow;
        var revoked = await service.RequestAsync(fixture.Scope.Id, new("detail", ["answerValue"]),
            "revoked-key", "request-3", CancellationToken.None);
        Assert.Equal("AuthenticationRequired", revoked.ErrorDetail!.Code);
        Assert.Empty(fixture.Requests);
    }

    [Fact]
    public async Task StaleVisibilityAndWrongGrantDenyBytes()
    {
        var fixture = new Fixture();
        var service = fixture.CreateService();
        var admitted = await service.RequestAsync(fixture.Scope.Id, new("detail", ["questionKey"]),
            "request-key", "request-1", CancellationToken.None);
        var id = admitted.Value!.Data.ExportRequestId;
        var grant = await service.GrantAsync(id, "download-key", "grant-1", CancellationToken.None);
        Assert.True(grant.IsSuccess);

        var wrongGrant = await service.DownloadAsync(id, Guid.NewGuid(), CancellationToken.None);
        Assert.Equal("NotFound", wrongGrant.ErrorDetail!.Code);
        var current = Assert.Single(fixture.Snapshot.Answers);
        fixture.Snapshot = fixture.Snapshot with { Answers = [current with { VisibilityVersionNo = 3 }] };

        var status = await service.StatusAsync(id, CancellationToken.None);
        Assert.Equal("revoked", status.Value!.State);
        var stale = await service.DownloadAsync(id, grant.Value!.Data.GrantId, CancellationToken.None);
        Assert.Equal("ExportExpired", stale.ErrorDetail!.Code);
        Assert.Null(stale.Value);
    }

    [Fact]
    public async Task DownloadGrantExpiresAtItsOwnDeadlineAndCanBeReissuedForTheSameSnapshot()
    {
        var fixture = new Fixture();
        var service = fixture.CreateService();
        var request = await service.RequestAsync(fixture.Scope.Id, new("detail", ["questionKey"]),
            "request-key", "request-1", CancellationToken.None);
        Assert.True(request.IsSuccess);
        var requestId = request.Value!.Data.ExportRequestId;
        var first = await service.GrantAsync(requestId, "download-key", "grant-1", CancellationToken.None);
        Assert.True(first.IsSuccess);
        var grant = first.Value!.Data;

        fixture.UtcNow = grant.ExpiresAt.AddTicks(-1);
        var beforeExpiry = await service.DownloadAsync(requestId, grant.GrantId, FeedbackExportFormat.Json, CancellationToken.None);
        Assert.True(beforeExpiry.IsSuccess);
        var reads = fixture.SourceReads;
        var audits = fixture.Audits.Count;

        fixture.UtcNow = grant.ExpiresAt;
        var expired = await service.DownloadAsync(requestId, grant.GrantId, FeedbackExportFormat.Json, CancellationToken.None);
        Assert.Equal("ExportExpired", expired.ErrorDetail!.Code);
        Assert.Null(expired.Value);
        Assert.Equal(reads, fixture.SourceReads);
        Assert.Equal(audits, fixture.Audits.Count);

        var replay = await service.GrantAsync(requestId, "download-key", "grant-replay", CancellationToken.None);
        Assert.Equal("ExportExpired", replay.ErrorDetail!.Code);
        var replacement = await service.GrantAsync(requestId, "replacement-key", "grant-2", CancellationToken.None);
        Assert.True(replacement.IsSuccess);
        Assert.NotEqual(grant.GrantId, replacement.Value!.Data.GrantId);
        var downloaded = await service.DownloadAsync(requestId, replacement.Value.Data.GrantId,
            FeedbackExportFormat.Json, CancellationToken.None);
        Assert.True(downloaded.IsSuccess);
        Assert.Equal(beforeExpiry.Value!.SourceDigest, downloaded.Value!.SourceDigest);
    }

    [Fact]
    public async Task DownloadWithholdsBytesWhenCapabilityIsRevokedDuringProjection()
    {
        var fixture = new Fixture();
        var service = fixture.CreateService();
        var request = await service.RequestAsync(fixture.Scope.Id, new("detail", ["answerValue"]),
            "request-key", "request-1", CancellationToken.None);
        Assert.True(request.IsSuccess);
        var requestId = request.Value!.Data.ExportRequestId;
        var grant = await service.GrantAsync(requestId, "download-key", "grant-1", CancellationToken.None);
        Assert.True(grant.IsSuccess);
        fixture.OnRead = () => fixture.DetailCapability = false;

        var denied = await service.DownloadAsync(requestId, grant.Value!.Data.GrantId, FeedbackExportFormat.Pdf, CancellationToken.None);
        Assert.Equal("CapabilityDenied", denied.ErrorDetail!.Code);
        Assert.Null(denied.Value);
        Assert.DoesNotContain(fixture.Audits, item => item.Action == "SurveyFeedbackPdfDeliveryAuthorized");
    }

    [Fact]
    public async Task LegacyRoutesRejectEnrolledRequestsAndExistingGrantsAcrossFormats()
    {
        var fixture = new Fixture();
        var service = fixture.CreateService();
        var request = await service.RequestAsync(fixture.Scope.Id, new("detail", ["answerValue"]),
            "request-key", "request-1", CancellationToken.None);
        var requestId = request.Value!.Data.ExportRequestId;
        var grant = await service.GrantAsync(requestId, "download-key", "grant-1", CancellationToken.None);
        var reads = fixture.SourceReads;
        var audits = fixture.Audits.Count;

        fixture.IsLegacyRequest = false;
        var status = await service.StatusAsync(requestId, CancellationToken.None);
        Assert.Equal("NotFound", status.ErrorDetail?.Code);
        foreach (var key in new[] { "download-key", "different-key" })
        {
            var denied = await service.GrantAsync(requestId, key, "grant-2", CancellationToken.None);
            Assert.Equal("NotFound", denied.ErrorDetail?.Code);
        }

        foreach (var format in Enum.GetValues<FeedbackExportFormat>())
        {
            var denied = await service.DownloadAsync(requestId, grant.Value!.Data.GrantId, format, CancellationToken.None);
            Assert.Equal("NotFound", denied.ErrorDetail?.Code);
            Assert.Null(denied.Value);
        }

        Assert.Single(fixture.Grants);
        Assert.Equal(reads, fixture.SourceReads);
        Assert.Equal(audits, fixture.Audits.Count);
    }

    [Fact]
    public async Task LegacyDownloadWithholdsBytesWhenEnrollmentOccursDuringProjection()
    {
        var fixture = new Fixture();
        var service = fixture.CreateService();
        var request = await service.RequestAsync(fixture.Scope.Id, new("detail", ["answerValue"]),
            "request-key", "request-1", CancellationToken.None);
        var requestId = request.Value!.Data.ExportRequestId;
        var grant = await service.GrantAsync(requestId, "download-key", "grant-1", CancellationToken.None);
        fixture.OnRead = () => fixture.IsLegacyRequest = false;

        var denied = await service.DownloadAsync(requestId, grant.Value!.Data.GrantId, CancellationToken.None);
        Assert.Equal("NotFound", denied.ErrorDetail?.Code);
        Assert.Null(denied.Value);
        Assert.DoesNotContain(fixture.Audits, entry => entry.Action == "SurveyFeedbackCsvDeliveryAuthorized");
    }

    [Fact]
    public async Task LegacyDownloadRechecksGrantExpiryAfterTheFinalModeLookup()
    {
        var fixture = new Fixture();
        var service = fixture.CreateService();
        var request = await service.RequestAsync(fixture.Scope.Id, new("detail", ["answerValue"]),
            "request-key", "request-1", CancellationToken.None);
        var requestId = request.Value!.Data.ExportRequestId;
        var grant = (await service.GrantAsync(requestId, "download-key", "grant-1", CancellationToken.None)).Value!.Data;
        fixture.OnLegacyLookup = () =>
        {
            if (fixture.Audits.Any(entry => entry.Action == "SurveyFeedbackCsvDeliveryAuthorized"))
                fixture.UtcNow = grant.ExpiresAt;
        };

        var denied = await service.DownloadAsync(requestId, grant.GrantId, CancellationToken.None);
        Assert.Equal("ExportExpired", denied.ErrorDetail?.Code);
        Assert.Null(denied.Value);
    }

    [Fact]
    public async Task InactiveWorkerSourceReusesSessionCapabilityAndCanonicalFingerprint()
    {
        var fixture = new Fixture();
        var service = fixture.CreateService();
        var admitted = await service.RequestAsync(fixture.Scope.Id, new("detail", ["answerValue"]),
            "worker-source-key", "request-1", CancellationToken.None);
        Assert.True(admitted.IsSuccess);
        var request = Assert.Single(fixture.Requests);
        var key = new FeedbackExportExecutionKey(request.TenantId, request.RequesterId, request.Id);
        var source = (IFeedbackExportWorkSource)service;
        var authorized = await source.ReadAsync(key, CancellationToken.None);
        Assert.True(authorized.IsSuccess);
        Assert.Equal(request.Id, authorized.Value!.Request.Id);
        Assert.Equal(request.SourceDigest, authorized.Value.Request.SourceDigest);
        Assert.Equal(fixture.Scope, authorized.Value.Scope);
        Assert.Equal(key.RequesterId, authorized.Value.Context.ActorId);
        Assert.Equal(key.TenantId, authorized.Value.Context.TenantId);
        Assert.Empty(fixture.Grants);
        var reads = fixture.SourceReads;
        Assert.False((await source.ReadAsync(key with { RequesterId = Guid.NewGuid() }, CancellationToken.None)).IsSuccess);
        Assert.False((await source.ReadAsync(key with { TenantId = Guid.NewGuid() }, CancellationToken.None)).IsSuccess);
        Assert.False((await source.ReadAsync(key with { ExportRequestId = Guid.NewGuid() }, CancellationToken.None)).IsSuccess);
        Assert.Equal(reads, fixture.SourceReads);

        fixture.DetailCapability = false;
        var denied = await source.ReadAsync(key, CancellationToken.None);
        Assert.Equal("CapabilityDenied", denied.ErrorDetail!.Code);
        Assert.Null(denied.Value);
        Assert.Equal(reads, fixture.SourceReads);
        fixture.DetailCapability = true;
        fixture.Session.RevokedAt = fixture.UtcNow;
        var revokedSession = await source.ReadAsync(key, CancellationToken.None);
        Assert.False(revokedSession.IsSuccess);
        Assert.Null(revokedSession.Value);
        Assert.Equal(reads, fixture.SourceReads);
        Assert.Empty(fixture.Grants);
    }

    [Fact]
    public async Task InactiveWorkerSourceRejectsChangedSnapshotAndCapabilityLossDuringRead()
    {
        var fixture = new Fixture();
        var service = fixture.CreateService();
        var admitted = await service.RequestAsync(fixture.Scope.Id, new("detail", ["answerValue"]),
            "worker-stale-key", "request-1", CancellationToken.None);
        Assert.True(admitted.IsSuccess);
        var request = Assert.Single(fixture.Requests);
        var key = new FeedbackExportExecutionKey(request.TenantId, request.RequesterId, request.Id);
        var source = (IFeedbackExportWorkSource)service;
        var original = fixture.Snapshot;
        fixture.Snapshot = original with { PresentationVersion = original.PresentationVersion + 1 };
        var changed = await source.ReadAsync(key, CancellationToken.None);
        Assert.Equal("ExportExpired", changed.ErrorDetail!.Code);
        Assert.Null(changed.Value);
        fixture.Snapshot = original;
        fixture.OnRead = () => fixture.DetailCapability = false;
        var revoked = await source.ReadAsync(key, CancellationToken.None);
        Assert.Equal("CapabilityDenied", revoked.ErrorDetail!.Code);
        Assert.Null(revoked.Value);
        Assert.Empty(fixture.Grants);
        Assert.DoesNotContain(fixture.Audits, item => item.Action.EndsWith("DeliveryAuthorized", StringComparison.Ordinal));
    }

    [Fact]
    public async Task InactiveWorkerSourceDetachesCollectionsAndRejectsExactExpiry()
    {
        var fixture = new Fixture();
        var service = fixture.CreateService();
        var answers = fixture.Snapshot.Answers.ToArray();
        fixture.Snapshot = fixture.Snapshot with { Answers = answers };
        var admitted = await service.RequestAsync(fixture.Scope.Id, new("detail", ["answerValue"]),
            "worker-detach-key", "request-1", CancellationToken.None);
        Assert.True(admitted.IsSuccess);
        var request = Assert.Single(fixture.Requests);
        var key = new FeedbackExportExecutionKey(request.TenantId, request.RequesterId, request.Id);
        var source = (IFeedbackExportWorkSource)service;
        var authorized = await source.ReadAsync(key, CancellationToken.None);
        Assert.True(authorized.IsSuccess);
        var original = Assert.Single(authorized.Value!.Snapshot.Answers);
        answers[0] = original with { ValueJson = "\"changed\"" };
        Assert.Equal(original, Assert.Single(authorized.Value.Snapshot.Answers));
        Assert.Equal("ExportExpired", (await source.ReadAsync(key, CancellationToken.None)).ErrorDetail!.Code);

        fixture.Snapshot = fixture.Snapshot with { Answers = [original] };
        fixture.UtcNow = request.ExpiresAtUtc;
        var reads = fixture.SourceReads;
        Assert.Equal("ExportExpired", (await source.ReadAsync(key, CancellationToken.None)).ErrorDetail!.Code);
        Assert.Equal(reads, fixture.SourceReads);
        using var cancelled = new CancellationTokenSource();
        await cancelled.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => source.ReadAsync(key, cancelled.Token));
        Assert.Equal(reads, fixture.SourceReads);
        Assert.Empty(fixture.Grants);
    }

    private sealed class Fixture : ICurrentTenant, ICurrentUser, IClock, IProjectAuthorizationService,
        ITenantRepository, IWorkspaceRepository, ICapabilityGrantEvaluator, ISurveyFeedbackRepository, IFeedbackCsvRepository,
        ISessionRepository, ICreateIdempotencyCoordinator, IUnitOfWork, IAuditLogger, IAqLinkedSurveyPrivacy
    {
        private readonly Dictionary<(string Operation, string Key), CreateIdempotencyContext> _claims = [];
        private readonly Guid _requester = Guid.NewGuid();
        private readonly Guid _issuer = Guid.NewGuid();

        public Fixture()
        {
            Scope = new PresentationFeedbackScope(TenantId, Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(),
                Guid.NewGuid(), "Synthetic presentation", UtcNow, UtcNow.AddHours(1), null, false);
            Session = new Session { UserId = _requester, ExpiresAt = UtcNow.AddDays(1), User = new User() };
            var submission = new FeedbackCsvSubmission(Guid.NewGuid(), UtcNow, 1);
            Snapshot = new FeedbackCsvSnapshot(1, 1, 1, [], [submission],
                [new FeedbackCsvAnswer(Guid.NewGuid(), submission.Id, Guid.NewGuid(), "comment", "Comment",
                    SurveyFieldType.Text, "[]", "\"visible feedback\"", 1, false)]);
        }

        public PresentationFeedbackScope Scope { get; set; }
        public FeedbackCsvSnapshot Snapshot { get; set; }
        public Session Session { get; }
        public bool Reviewer { get; set; } = true;
        public bool DetailCapability { get; set; } = true;
        public bool GrantOnly { get; set; }
        public bool IsLegacyRequest { get; set; } = true;
        public int SourceReads { get; private set; }
        public List<string?> ReadVersions { get; } = [];
        public Action? OnRead { get; set; }
        public Action? OnLegacyLookup { get; set; }
        public List<AuditLogEntry> Audits { get; } = [];
        public List<SurveyFeedbackExportRequest> Requests { get; } = [];
        public List<SurveyFeedbackExportGrant> Grants { get; } = [];

        public Guid TenantId { get; } = Guid.NewGuid();
        public bool IsAvailable => true;
        public bool IsPlatformScope => false;
        public string TenantSlug => "fixture";
        public Guid? UserId => _requester;
        public Guid? SessionId => Session.Id;
        public string? Email => null;
        public SystemRole? SystemRole => null;
        public bool IsAuthenticated => true;
        public DateTimeOffset UtcNow { get; set; } = DateTimeOffset.UnixEpoch.AddYears(50);

        public FeedbackCsvService CreateService() =>
            new(new SurveyFeedbackAuthorization(this, this, this, this, this, this, this, this, this),
                this, this, this, this, this, this, new CanonicalRedactionService(), this);

        public Task<bool> AllowsLinkedFeedbackAsync(
            Guid tenantId, Guid actor, Guid workspaceId, Guid eventId, Guid? presentationId, CancellationToken token) =>
            Task.FromResult(true);

        public Task<TenantUser?> GetTenantUserAsync(Guid tenantId, Guid userId, CancellationToken cancellationToken) =>
            Task.FromResult(tenantId == TenantId
                ? new TenantUser
                {
                    TenantId = TenantId,
                    UserId = userId,
                    Tenant = new Tenant(TenantId),
                    User = new User(),
                    Status = TenantUserStatus.Active
                }
                : null);
        public Task<bool> CanViewProject(Guid userId, Guid projectId, CancellationToken cancellationToken) =>
            Task.FromResult(projectId == Scope.ProjectId);
        public Task<bool> HasActiveGrantAsync(Guid subjectUserId, Guid tenantId, string capabilityKey,
            CapabilityScopeType scopeType, Guid? scopeId, CancellationToken cancellationToken) =>
            Task.FromResult(capabilityKey == "feedback.export.detail" && subjectUserId == _requester && DetailCapability ||
                capabilityKey == "feedback.invite.create" && subjectUserId == _issuer);
        public Task<PresentationFeedbackScope?> GetScopeAsync(Guid tenantId, Guid presentationId, CancellationToken cancellationToken) =>
            Task.FromResult(tenantId == TenantId && presentationId == Scope.Id ? Scope : null);
        public Task<(bool Presenter, bool Reviewer)> GetAssignmentsAsync(
            Guid tenantId, Guid presentationId, Guid userId, CancellationToken cancellationToken) =>
            Task.FromResult((userId == _issuer, userId == _requester && Reviewer));
        public Task<IReadOnlyList<Guid>> GetActiveGrantIssuersAsync(
            Guid tenantId, Guid presentationId, Guid userId, DateTimeOffset now, CancellationToken cancellationToken) =>
            Task.FromResult<IReadOnlyList<Guid>>(GrantOnly ? [_issuer] : []);
        public Task<Session?> GetByIdWithUserAsync(Guid sessionId, CancellationToken cancellationToken) =>
            Task.FromResult(sessionId == Session.Id ? Session : null);

        public Task<Result<FeedbackCsvSnapshot>> ReadVisibleAsync(PresentationFeedbackScope scope, int maximum,
            CancellationToken cancellationToken, string? versionRef = null)
        {
            SourceReads++;
            ReadVersions.Add(versionRef);
            OnRead?.Invoke();
            return Task.FromResult(Result<FeedbackCsvSnapshot>.Success(Snapshot));
        }

        public Task<Result<FeedbackCsvSnapshot>> ReadWorkspaceVisibleAsync(WorkspaceSurveyExportScope scope, int maximum,
            CancellationToken cancellationToken) => throw new NotSupportedException();

        public Task<IReadOnlyList<FeedbackCsvHistoryRow>> ReadWorkspaceHistoryAsync(WorkspaceSurveyExportScope scope,
            Guid requesterId, IReadOnlyList<string> modes, int take, CancellationToken cancellationToken) => throw new NotSupportedException();

        public Task<SurveyFeedbackExportRequest?> FindRequestAsync(Guid tenantId, Guid requesterId, Guid requestId,
            CancellationToken cancellationToken) =>
            Task.FromResult(Requests.SingleOrDefault(item => item.TenantId == tenantId &&
                item.RequesterId == requesterId && item.Id == requestId));

        public async Task<bool> IsLegacyRequestAsync(
            Guid tenantId, Guid requesterId, Guid requestId, CancellationToken cancellationToken)
        {
            OnLegacyLookup?.Invoke();
            return IsLegacyRequest && await FindRequestAsync(tenantId, requesterId, requestId, cancellationToken) is not null;
        }

        public Task<SurveyFeedbackExportGrant?> FindGrantAsync(Guid tenantId, Guid requesterId, Guid exportRequestId,
            Guid grantId, CancellationToken cancellationToken) =>
            Task.FromResult(Grants.SingleOrDefault(item => item.TenantId == tenantId &&
                item.RecipientUserId == requesterId && item.ExportRequestId == exportRequestId && item.Id == grantId));

        public void AddRequest(SurveyFeedbackExportRequest request) => Requests.Add(request);
        public void AddGrant(SurveyFeedbackExportGrant grant) => Grants.Add(grant);
        public Task<int> SaveChangesAsync(CancellationToken cancellationToken) => Task.FromResult(1);

        public Task LogAsync(AuditLogEntry entry, CancellationToken cancellationToken = default)
        {
            Audits.Add(entry);
            return Task.CompletedTask;
        }

        public async Task<IdempotentCreateResult<T>> ExecuteAsync<T>(CreateIdempotencyContext context,
            Func<CancellationToken, Task<T>> stageCreation, Func<Guid, CancellationToken, Task<T?>> loadCommittedResource,
            CancellationToken cancellationToken = default) where T : class
        {
            var identity = (context.Operation, context.ClientRequestIdentity);
            if (_claims.TryGetValue(identity, out var previous))
            {
                if (context.RequestHash != previous.RequestHash)
                    return new(IdempotentCreateDisposition.RequestMismatch, null);

                return new(IdempotentCreateDisposition.Replayed,
                    await loadCommittedResource(previous.ResourceId, cancellationToken));
            }

            var created = await stageCreation(cancellationToken);
            _claims.Add(identity, context);
            return new(IdempotentCreateDisposition.Created, created);
        }

        public Task<bool> CanManageProject(Guid userId, Guid projectId, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<bool> CanCreateProject(Guid userId, Guid workspaceId, Guid groupId, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<IReadOnlyList<Tenant>> ListTenantsAsync(CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<Tenant?> GetTenantAsync(Guid tenantId, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<Tenant?> GetTenantBySlugAsync(string slug, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<Tenant?> GetTenantByPrimaryDomainAsync(string primaryDomain, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task AddTenantAsync(Tenant tenant, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<IReadOnlyList<TenantUser>> ListTenantUsersAsync(Guid tenantId, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<IReadOnlyList<TenantUser>> ListUserTenantMembershipsAsync(Guid userId, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task AddTenantUserAsync(TenantUser tenantUser, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<User?> GetUserAsync(Guid userId, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<IReadOnlyList<Workspace>> ListForUserAsync(Guid userId, bool includeAll, CancellationToken cancellationToken) =>
            throw new NotSupportedException();
        public Task<Workspace?> GetByIdAsync(Guid workspaceId, CancellationToken cancellationToken) =>
            throw new NotSupportedException();
        public Task<WorkspaceMember?> GetMemberAsync(Guid workspaceId, Guid userId, CancellationToken cancellationToken) =>
            throw new NotSupportedException();
        public Task<IReadOnlyList<WorkspaceMember>> ListMembersAsync(Guid workspaceId, CancellationToken cancellationToken) =>
            throw new NotSupportedException();
        public Task AddAsync(Workspace workspace, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task AddMemberAsync(WorkspaceMember member, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<bool> IsInvitationEnabledAsync(Guid tenantId, Guid eventId, CancellationToken cancellationToken) =>
            throw new NotSupportedException();
        public Task<FeedbackEventScope?> GetEventScopeAsync(Guid tenantId, Guid eventId, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<IReadOnlyList<PresentationFeedbackScope>> GetCandidateScopesAsync(Guid tenantId, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<IReadOnlyList<SurveyFeedbackSnapshot>> ReadAsync(Guid tenantId, Guid presentationId, string? fieldKey,
            string visibility, FeedbackPagePosition? after, int take, string? versionRef,
            CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<FeedbackSummaryInput> ReadSummaryAsync(Guid tenantId, Guid presentationId, string? fieldKey,
            string? versionRef, CancellationToken cancellationToken, bool includeVersions = false, string? versionsAfter = null) => throw new NotSupportedException();
        public Task AddAsync(Session session, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<bool> RevokeAsync(Guid sessionId, DateTimeOffset revokedAt, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task StagePasswordChangeInvalidationsAsync(Guid userId, IClock clock, CancellationToken cancellationToken) =>
            throw new NotSupportedException();

        public Task<int> RevokeUserSessionsAsync(Guid userId, DateTimeOffset revokedAt, Guid? exceptSessionId,
            CancellationToken cancellationToken) => throw new NotSupportedException();
    }
}
