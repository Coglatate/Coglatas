using System.Security.Cryptography;
using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Security.Redaction;
using Coglatas.Application.SurveyFeedback;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;

namespace Coglatas.Tests.Aq;

public sealed class FeedbackExportStoredDeliveryTests
{
    [Theory]
    [InlineData(SurveyFeedbackExportArtifactFormat.Csv)]
    [InlineData(SurveyFeedbackExportArtifactFormat.Json)]
    [InlineData(SurveyFeedbackExportArtifactFormat.Xlsx)]
    [InlineData(SurveyFeedbackExportArtifactFormat.Pdf)]
    public async Task DeliversOnlyTheVerifiedBytesForTheGrantedCompletedClaim(SurveyFeedbackExportArtifactFormat format)
    {
        var fixture = new Fixture();

        var result = await fixture.DownloadAsync(format);

        Assert.True(result.IsSuccess);
        Assert.Equal(Fixture.Content(format), result.Value!.Content);
        Assert.Equal(fixture.Request.SourceDigest, result.Value.SourceDigest);
        Assert.Single(fixture.OpenedKeys);
        Assert.Equal(new[] { format }, fixture.AuditedFormats);
    }

    [Fact]
    public async Task RejectsMismatchedGrantAndScopeBeforeReadingStorage()
    {
        var fixture = new Fixture();
        var grant = fixture.Grant!;
        foreach (var invalid in new[]
        {
            grant with { Key = fixture.Key with { TenantId = Guid.NewGuid() } },
            grant with { Key = fixture.Key with { RequesterId = Guid.NewGuid() } },
            grant with { Key = fixture.Key with { ExportRequestId = Guid.NewGuid() } },
            grant with { Id = Guid.NewGuid() },
            grant with { CompletedClaimToken = Guid.NewGuid() },
            grant with { SourceDigest = new string('B', 64) },
            grant with { ManifestDigest = null },
            grant with { ManifestDigest = new string('F', 64) },
            grant with { ExpiresAtUtc = fixture.UtcNow },
            grant with { ExpiresAtUtc = fixture.Request.ExpiresAtUtc.AddTicks(1) }
        })
        {
            fixture.Grant = invalid;
            AssertDenied(await fixture.DownloadAsync());
        }

        fixture.Grant = null;
        AssertDenied(await fixture.DownloadAsync());
        Assert.Empty(fixture.OpenedKeys);
        Assert.Empty(fixture.AuditedFormats);
    }

    [Fact]
    public async Task RejectsMismatchedSourceAuthorizationContextBeforeReadingStorage()
    {
        var fixture = new Fixture();
        var key = fixture.Key;
        var contexts = new[]
        {
            new AuthorizationContext(Guid.NewGuid(), key.TenantId, "SurveyFeedback", RedactionPurpose.ExportBuild,
                "request-1", RedactionAuthorizationState.Allowed),
            new AuthorizationContext(key.RequesterId, Guid.NewGuid(), "SurveyFeedback", RedactionPurpose.ExportBuild,
                "request-1", RedactionAuthorizationState.Allowed),
            new AuthorizationContext(key.RequesterId, key.TenantId, "Files", RedactionPurpose.ExportBuild,
                "request-1", RedactionAuthorizationState.Allowed),
            new AuthorizationContext(key.RequesterId, key.TenantId, "SurveyFeedback", RedactionPurpose.NormalOperation,
                "request-1", RedactionAuthorizationState.Allowed),
            new AuthorizationContext(key.RequesterId, key.TenantId, "SurveyFeedback", RedactionPurpose.ExportBuild,
                "request-1", RedactionAuthorizationState.Denied),
            new AuthorizationContext(key.RequesterId, key.TenantId, "SurveyFeedback", RedactionPurpose.ExportBuild,
                "request-1", RedactionAuthorizationState.Unknown)
        };

        foreach (var context in contexts)
        {
            fixture.Context = context;
            AssertDenied(await fixture.DownloadAsync());
        }

        Assert.Empty(fixture.OpenedKeys);
        Assert.Empty(fixture.AuditedFormats);
    }

    [Fact]
    public async Task DeniesWhenSourceContextChangesDuringRead()
    {
        var fixture = new Fixture();
        fixture.OnOpen = () => fixture.Context = new AuthorizationContext(fixture.Key.RequesterId,
            fixture.Key.TenantId, "SurveyFeedback", RedactionPurpose.ExportBuild, "request-1",
            RedactionAuthorizationState.Denied);

        AssertDenied(await fixture.DownloadAsync());

        Assert.Single(fixture.OpenedKeys);
        Assert.Empty(fixture.AuditedFormats);
    }

    [Fact]
    public async Task DeniesWhenCurrentSourceAuthorityChangesDuringRead()
    {
        var fixture = new Fixture();
        fixture.OnOpen = () => fixture.SourceAuthorized = false;

        AssertDenied(await fixture.DownloadAsync());

        Assert.Single(fixture.OpenedKeys);
        Assert.Empty(fixture.AuditedFormats);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task DeniesGrantExpiryOrReadyRevocationDuringAudit(bool expireGrant)
    {
        var fixture = new Fixture();
        fixture.OnAudit = () =>
        {
            if (expireGrant)
                fixture.UtcNow = fixture.Grant!.ExpiresAtUtc;
            else
                fixture.Execution = fixture.Execution.TryRevoke(fixture.UtcNow)!;
        };

        AssertDenied(await fixture.DownloadAsync());

        Assert.Single(fixture.OpenedKeys);
        Assert.Single(fixture.AuditedFormats);
    }

    [Fact]
    public async Task WithholdsBytesWhenAuditCannotBeConfirmed()
    {
        var fixture = new Fixture { AuditCommitted = false };

        AssertDenied(await fixture.DownloadAsync());

        Assert.Single(fixture.OpenedKeys);
        Assert.Single(fixture.AuditedFormats);
    }

    [Fact]
    public async Task RejectsTamperedStoredBytesWithoutAuditingDelivery()
    {
        var fixture = new Fixture { CorruptStorage = true };

        AssertDenied(await fixture.DownloadAsync());

        Assert.Single(fixture.OpenedKeys);
        Assert.Empty(fixture.AuditedFormats);
    }

    private static void AssertDenied(Result<FeedbackCsvFile> result)
    {
        Assert.False(result.IsSuccess);
        Assert.Equal("NotFound", result.ErrorDetail?.Code);
        Assert.Null(result.Value);
    }

    private sealed class Fixture : IFeedbackExportWorkSource, IFeedbackExportExecutionStore,
        IFeedbackExportStoredDeliveryBoundary, IFileStorageService, IClock
    {
        private readonly Guid _grantId = Guid.NewGuid();
        private readonly Dictionary<string, byte[]> _files = [];
        private readonly FeedbackExportStoredDelivery _service;
        private readonly PresentationFeedbackScope _scope;

        public Fixture()
        {
            var key = new FeedbackExportExecutionKey(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());
            Request = SurveyFeedbackExportRequest.Prepare(key.ExportRequestId, key.TenantId, Guid.NewGuid(), key.RequesterId,
                "aggregate", "[]", new string('A', 64), "request-1", UtcNow.AddMinutes(30));
            _scope = new PresentationFeedbackScope(key.TenantId, Assert.IsType<Guid>(Request.PresentationId), Guid.NewGuid(),
                Guid.NewGuid(), Guid.NewGuid(), "Synthetic presentation", UtcNow, UtcNow.AddHours(1), null, false);
            Context = new AuthorizationContext(key.RequesterId, key.TenantId, "SurveyFeedback", RedactionPurpose.ExportBuild,
                "request-1", RedactionAuthorizationState.Allowed);
            var building = SurveyFeedbackExportExecution.Queue(Request, UtcNow).TryClaim(UtcNow, TimeSpan.FromMinutes(2))!;
            var manifests = Enum.GetValues<SurveyFeedbackExportArtifactFormat>().Select(format =>
            {
                var content = Content(format);
                var manifest = new SurveyFeedbackExportArtifactManifest(key.TenantId, key.ExportRequestId,
                    building.ClaimToken!.Value, format, Guid.NewGuid(), content.Length,
                    Convert.ToHexString(SHA256.HashData(content)), Request.SourceDigest);
                _files.Add($"aq-exports/{key.TenantId:N}/{key.ExportRequestId:N}/{manifest.ClaimToken:N}/{manifest.ArtifactId:N}." +
                    format.ToString().ToLowerInvariant(), content);
                return manifest;
            }).ToArray();
            Execution = building.TryComplete(building.ClaimToken!.Value, UtcNow, manifests)!;
            Grant = new FeedbackExportStoredGrant(_grantId, key, Execution.CompletedClaimToken!.Value, Request.SourceDigest,
                UtcNow.AddMinutes(5)) { ManifestDigest = FeedbackExportStoredGrant.ComputeManifestDigest(Execution) };
            _service = new FeedbackExportStoredDelivery(this, this, this, new FeedbackExportArtifactStorage(this, this), this);
        }

        public SurveyFeedbackExportRequest Request { get; }
        public FeedbackExportExecutionKey Key => new(Request.TenantId, Request.RequesterId, Request.Id);
        public SurveyFeedbackExportExecution Execution { get; set; }
        public FeedbackExportStoredGrant? Grant { get; set; }
        public AuthorizationContext Context { get; set; }
        public DateTimeOffset UtcNow { get; set; } = new(2026, 12, 1, 12, 0, 0, TimeSpan.Zero);
        public Action? OnOpen { get; set; }
        public Action? OnAudit { get; set; }
        public bool SourceAuthorized { get; set; } = true;
        public bool AuditCommitted { get; init; } = true;
        public bool CorruptStorage { get; init; }
        public List<string> OpenedKeys { get; } = [];
        public List<SurveyFeedbackExportArtifactFormat> AuditedFormats { get; } = [];

        public static byte[] Content(SurveyFeedbackExportArtifactFormat format) => [(byte)format, 7, 19];

        public Task<Result<FeedbackCsvFile>> DownloadAsync(
            SurveyFeedbackExportArtifactFormat format = SurveyFeedbackExportArtifactFormat.Csv) =>
            _service.DownloadAsync(Key, _grantId, format, CancellationToken.None);

        Task<Result<FeedbackExportWorkInput>> IFeedbackExportWorkSource.ReadAsync(
            FeedbackExportExecutionKey key, CancellationToken token) =>
            Task.FromResult(SourceAuthorized
                ? Result<FeedbackExportWorkInput>.Success(new(Request, _scope, new(0, 0, 0, [], [], []), Context))
                : Result<FeedbackExportWorkInput>.Failure("CapabilityDenied"));

        public Task<SurveyFeedbackExportExecution?> ReadAsync(FeedbackExportExecutionKey key, CancellationToken token) =>
            Task.FromResult<SurveyFeedbackExportExecution?>(Execution);

        public Task<FeedbackExportStoredGrant?> FindGrantAsync(
            FeedbackExportExecutionKey key, Guid id, CancellationToken token) => Task.FromResult(Grant);

        public Task<bool> TryRecordAuthorizationAsync(FeedbackExportStoredGrant grant, long readyVersion,
            FeedbackExportScope currentScope, SurveyFeedbackExportArtifactFormat format, CancellationToken token)
        {
            Assert.Equal(Grant, grant);
            Assert.Equal(Execution.VersionNo, readyVersion);
            Assert.Equal(_scope, currentScope.Presentation);
            AuditedFormats.Add(format);
            OnAudit?.Invoke();
            return Task.FromResult(AuditCommitted);
        }

        public Task<Stream> OpenReadAsync(string storageKey, CancellationToken cancellationToken = default)
        {
            OpenedKeys.Add(storageKey);
            OnOpen?.Invoke();
            return Task.FromResult<Stream>(new MemoryStream(CorruptStorage ? [42, 7, 19] : _files[storageKey]));
        }

        public Task<SurveyFeedbackExportExecution?> TryQueueAsync(FeedbackExportExecutionKey key, CancellationToken token) =>
            throw new NotSupportedException();
        public Task<SurveyFeedbackExportExecution?> TryClaimAsync(FeedbackExportExecutionKey key, long expectedVersion,
            TimeSpan lease, CancellationToken token) => throw new NotSupportedException();
        public Task<SurveyFeedbackExportExecution?> TryRenewAsync(FeedbackExportExecutionKey key, long expectedVersion,
            Guid claimToken, TimeSpan lease, CancellationToken token) => throw new NotSupportedException();
        public Task<SurveyFeedbackExportExecution?> TryCompleteAsync(FeedbackExportExecutionKey key, long expectedVersion,
            Guid claimToken, VerifiedFeedbackExportArtifacts verified, CancellationToken token) => throw new NotSupportedException();
        public Task<SurveyFeedbackExportExecution?> TryReleaseAsync(FeedbackExportExecutionKey key, long expectedVersion,
            Guid claimToken, CancellationToken token) => throw new NotSupportedException();
        public Task<SurveyFeedbackExportExecution?> TryFailAsync(FeedbackExportExecutionKey key, long expectedVersion,
            Guid claimToken, CancellationToken token) => throw new NotSupportedException();
        public Task<SurveyFeedbackExportExecution?> TryCancelAsync(FeedbackExportExecutionKey key, long expectedVersion,
            CancellationToken token) => throw new NotSupportedException();
        public Task<SurveyFeedbackExportExecution?> TryRevokeAsync(FeedbackExportExecutionKey key, long expectedVersion,
            CancellationToken token) => throw new NotSupportedException();
        public Task<SurveyFeedbackExportExecution?> TryExpireAsync(FeedbackExportExecutionKey key, long expectedVersion,
            CancellationToken token) => throw new NotSupportedException();
        public Task<Result> SaveAsync(string storageKey, Stream stream, string contentType,
            CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task DeleteAsync(string storageKey, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<bool> ExistsAsync(string storageKey, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<string?> CreateSignedReadUrlAsync(string storageKey, TimeSpan expiresIn,
            CancellationToken cancellationToken = default) => throw new NotSupportedException();
    }
}
