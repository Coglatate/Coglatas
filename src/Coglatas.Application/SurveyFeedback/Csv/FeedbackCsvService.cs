using System.Security.Cryptography;
using System.Text.Json;
using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Application.Security.Redaction;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.SurveyFeedback.Csv;

public sealed partial class FeedbackCsvService(
    SurveyFeedbackAuthorization authorization,
    IFeedbackCsvRepository repository,
    ISessionRepository sessions,
    ICurrentUser currentUser,
    ICreateIdempotencyCoordinator idempotency,
    IUnitOfWork unitOfWork,
    IAuditLogger audit,
    IRedactionService redaction,
    IClock clock,
    AqWorkspaceSurveyResultsService? workspaceSurveys = null) : IFeedbackExportWorkSource
{
    private static readonly TimeSpan PackageLifetime = TimeSpan.FromMinutes(30);
    private static readonly TimeSpan GrantLifetime = TimeSpan.FromMinutes(5);

    public Task<Result<FeedbackCsvRequestReceipt>> RequestAsync(
        Guid presentationId, FeedbackCsvRequest request, string? key, string requestId, CancellationToken cancellationToken) =>
        RequestAsync(presentationId, request, key, requestId, null, cancellationToken);

    public Task<Result<FeedbackCsvRequestReceipt>> RequestStoredAsync(Guid presentationId,
        FeedbackCsvRequest request, string? key, string requestId, IFeedbackExportEnrollment enrollment,
        CancellationToken cancellationToken) =>
        RequestAsync(presentationId, request, key, requestId, enrollment, cancellationToken);

    private async Task<Result<FeedbackCsvRequestReceipt>> RequestAsync(
        Guid presentationId, FeedbackCsvRequest request, string? key, string requestId,
        IFeedbackExportEnrollment? enrollment, CancellationToken cancellationToken)
    {
        var durable = enrollment is not null;
        var actor = await CurrentActorAsync(cancellationToken);
        if (actor is null)
            return SurveyFeedbackService.AuthenticationRequired<FeedbackCsvRequestReceipt>();

        var access = await AuthorizeAsync(actor, presentationId, request.Mode, cancellationToken);
        if (!access.IsSuccess)
            return Forward<FeedbackCsvRequestReceipt, PresentationFeedbackScope>(access);

        if (!FeedbackCsvFormatter.IsValidRequest(request))
            return SurveyFeedbackService.Invalid<FeedbackCsvRequestReceipt>();

        // An independently approved identity export projection is required before this column can be used.
        if (request.Columns!.Contains("respondentName", StringComparer.Ordinal))
            return Failure<FeedbackCsvRequestReceipt>("RestrictedFieldDenied", "This export field is unavailable.");

        var keyError = ValidateKey(key);
        if (keyError is not null)
            return Result<FeedbackCsvRequestReceipt>.Failure(keyError);

        var newId = Guid.NewGuid();
        var fingerprint = request.VersionRef is null
            ? (durable
                ? Digest(new { presentationId, request.Mode, request.Columns, Execution = "durable" })
                : Digest(new { presentationId, request.Mode, request.Columns }))
            : Digest(new { presentationId, request.Mode, request.Columns, request.VersionRef, Execution = durable ? "durable" : "legacy" });
        var intent = new CreateIdempotencyContext(actor.TenantId, actor.UserId, "survey.feedback.csv.request",
            key!, fingerprint, nameof(SurveyFeedbackExportRequest), newId);
        try
        {
            var outcome = await idempotency.ExecuteAsync(intent, async token =>
            {
                var built = await BuildFingerprintAsync(actor, presentationId, request, token);
                if (!built.IsSuccess)
                    throw new FeedbackCsvRejectedException(built.ErrorDetail!);

                var entity = SurveyFeedbackExportRequest.Prepare(newId, actor.TenantId, presentationId, actor.UserId,
                    request.Mode!, JsonSerializer.Serialize(request.Columns), built.Value!,
                    requestId, clock.UtcNow.Add(PackageLifetime), request.VersionRef);
                if (enrollment is null)
                {
                    repository.AddRequest(entity);
                    await AuditAsync(actor, access.Value!, "SurveyFeedbackCsvRequested", entity.Id, token);
                }
                else
                {
                    var currentAccess = await AuthorizeAsync(actor, presentationId, request.Mode, token);
                    if (!currentAccess.IsSuccess)
                        throw new FeedbackCsvRejectedException(currentAccess.ErrorDetail!);
                    if (currentAccess.Value != access.Value)
                        throw new FeedbackCsvRejectedException(new ApplicationErrorDetail(
                            "ConcurrentModification", "The presentation changed during export preparation."));
                    await enrollment.StageAsync(entity, currentAccess.Value!, token);
                }
                return entity;
            }, (recordId, token) => repository.FindRequestAsync(actor.TenantId, actor.UserId, recordId, token),
                cancellationToken);

            if (outcome.Value is not { } export)
                return IdempotencyFailure<FeedbackCsvRequestReceipt>(outcome.Disposition);

            var current = await AuthorizeAsync(actor, presentationId, request.Mode, cancellationToken);
            if (!current.IsSuccess)
                return Forward<FeedbackCsvRequestReceipt, PresentationFeedbackScope>(current);
            if (durable && (await repository.IsLegacyRequestAsync(actor.TenantId, actor.UserId, export.Id, cancellationToken) ||
                clock.UtcNow >= export.ExpiresAtUtc))
                return Expired<FeedbackCsvRequestReceipt>();

            return Result<FeedbackCsvRequestReceipt>.Success(new(
                new FeedbackCsvQueued(export.Id, "queued") { Execution = durable ? "durable" : null },
                export.ReceiptRequestId));
        }
        catch (FeedbackCsvRejectedException rejected)
        {
            return Result<FeedbackCsvRequestReceipt>.Failure(rejected.Detail);
        }
    }

    public Task<Result<FeedbackExportExecutionKey?>> FindStoredKeyAsync(Guid id, CancellationToken token) =>
        repository.ReadCurrentAuthorizationAsync(cancellation => ReadStoredKeyAsync(id, cancellation), token);

    private async Task<Result<FeedbackExportExecutionKey?>> ReadStoredKeyAsync(Guid id, CancellationToken token)
    {
        var access = await FindAuthorizedRequestAsync(id, token);
        if (!access.IsSuccess)
            return Forward<FeedbackExportExecutionKey?, AuthorizedExport>(access);

        var export = access.Value!;
        var key = await IsLegacyRequestAsync(export, token)
            ? null : new FeedbackExportExecutionKey(export.Actor.TenantId, export.Actor.UserId, id);
        return Result<FeedbackExportExecutionKey?>.Success(key);
    }

    public Task<Result<FeedbackCsvStatus>> StoredStatusAsync(FeedbackExportExecutionKey key,
        IFeedbackExportExecutionStore executions, CancellationToken token) =>
        repository.ReadCurrentAuthorizationAsync(cancellation => ReadStoredStatusAsync(key, executions, cancellation), token);

    private async Task<Result<FeedbackCsvStatus>> ReadStoredStatusAsync(FeedbackExportExecutionKey key,
        IFeedbackExportExecutionStore executions, CancellationToken token)
    {
        var access = await FindAuthorizedRequestAsync(key.ExportRequestId, token);
        if (!access.IsSuccess)
            return Forward<FeedbackCsvStatus, AuthorizedExport>(access);

        var export = access.Value!;
        if (export.Actor.TenantId != key.TenantId || export.Actor.UserId != key.RequesterId)
            return SurveyFeedbackService.NotFound<FeedbackCsvStatus>();

        return await ReadAuthorizedStoredStatusAsync(key, export.Request, executions, token);
    }

    private async Task<Result<FeedbackCsvStatus>> ReadAuthorizedStoredStatusAsync(FeedbackExportExecutionKey key,
        SurveyFeedbackExportRequest request, IFeedbackExportExecutionStore executions, CancellationToken token)
    {
        var execution = await executions.ReadAsync(key, token);
        if (execution is null || execution.PresentationId != request.PresentationId ||
            execution.WorkspaceSurveyPublicationId != request.WorkspaceSurveyPublicationId || execution.FormVersionId != request.FormVersionId ||
            execution.ExpiresAtUtc != request.ExpiresAtUtc ||
            !string.Equals(execution.SourceDigest, request.SourceDigest, StringComparison.Ordinal))
            return SurveyFeedbackService.NotFound<FeedbackCsvStatus>();

        var state = execution.State;
        if (clock.UtcNow >= execution.ExpiresAtUtc)
            state = SurveyFeedbackExportExecutionState.Expired;
        else if (state is SurveyFeedbackExportExecutionState.Queued or SurveyFeedbackExportExecutionState.Building
                 or SurveyFeedbackExportExecutionState.Ready)
        {
            var source = await ((IFeedbackExportWorkSource)this).ReadAsync(key, token);
            if (!source.IsSuccess && source.ErrorDetail?.Code is not ("ExportExpired" or "ExportTooLarge" or "ConcurrentModification"))
                return Forward<FeedbackCsvStatus, FeedbackExportWorkInput>(source);

            state = clock.UtcNow >= execution.ExpiresAtUtc
                ? SurveyFeedbackExportExecutionState.Expired
                : source.IsSuccess ? execution.State : SurveyFeedbackExportExecutionState.Revoked;
        }

        return Result<FeedbackCsvStatus>.Success(new FeedbackCsvStatus(key.ExportRequestId,
            state.ToString().ToLowerInvariant(),
            state == SurveyFeedbackExportExecutionState.Ready ? execution.ExpiresAtUtc : null)
        {
            AttemptCount = execution.AttemptCount
        });
    }

    public async Task<Result<FeedbackCsvStatus>> StatusAsync(Guid id, CancellationToken cancellationToken)
    {
        var access = await FindAuthorizedRequestAsync(id, cancellationToken);
        if (!access.IsSuccess)
            return Forward<FeedbackCsvStatus, AuthorizedExport>(access);

        var export = access.Value!;
        var prepared = await RevalidateFingerprintAsync(export, cancellationToken);
        if (clock.UtcNow < export.Request.ExpiresAtUtc &&
            prepared.ErrorDetail?.Code is "ExportExpired" or "ConcurrentModification" or "ExportTooLarge")
            return Result<FeedbackCsvStatus>.Success(new FeedbackCsvStatus(id, "revoked", null));

        return prepared.IsSuccess
            ? Result<FeedbackCsvStatus>.Success(new FeedbackCsvStatus(id, "ready", export.Request.ExpiresAtUtc))
            : Forward<FeedbackCsvStatus, string>(prepared);
    }

    public async Task<Result<FeedbackCsvGrantResponse>> GrantAsync(
        Guid id, string? key, string requestId, CancellationToken cancellationToken)
    {
        var access = await FindAuthorizedRequestAsync(id, cancellationToken);
        if (!access.IsSuccess)
            return Forward<FeedbackCsvGrantResponse, AuthorizedExport>(access);

        var keyError = ValidateKey(key);
        if (keyError is not null)
            return Result<FeedbackCsvGrantResponse>.Failure(keyError);

        var export = access.Value!;
        var grantId = Guid.NewGuid();
        var intent = new CreateIdempotencyContext(export.Actor.TenantId, export.Actor.UserId,
            "survey.feedback.csv.grant", key!, Digest(new { exportRequestId = id }),
            nameof(SurveyFeedbackExportGrant), grantId);
        try
        {
            var outcome = await idempotency.ExecuteAsync(intent, async token =>
            {
                var prepared = await RevalidateFingerprintAsync(export, token);
                if (!prepared.IsSuccess)
                    throw new FeedbackCsvRejectedException(GrantFailure(prepared.ErrorDetail!));

                var proposedExpiry = clock.UtcNow.Add(GrantLifetime);
                var issuedGrant = SurveyFeedbackExportGrant.Issue(grantId, export.Request, requestId,
                    proposedExpiry < export.Request.ExpiresAtUtc ? proposedExpiry : export.Request.ExpiresAtUtc);
                repository.AddGrant(issuedGrant);
                await AuditAsync(export.Actor, export.Scope, "SurveyFeedbackCsvGrantIssued", issuedGrant.Id, token);
                return issuedGrant;
            }, (recordId, token) => repository.FindGrantAsync(
                export.Actor.TenantId, export.Actor.UserId, id, recordId, token), cancellationToken);

            if (outcome.Value is not { } grant)
                return IdempotencyFailure<FeedbackCsvGrantResponse>(outcome.Disposition);

            if (clock.UtcNow >= grant.ExpiresAtUtc)
                return Expired<FeedbackCsvGrantResponse>();

            // Replay must pass the package checks again. The receipt is no proof of current authority.
            if (outcome.Disposition == IdempotentCreateDisposition.Replayed)
            {
                var current = await RevalidateFingerprintAsync(export, cancellationToken);
                if (!current.IsSuccess)
                    return Result<FeedbackCsvGrantResponse>.Failure(GrantFailure(current.ErrorDetail!));
            }

            var finalScope = await AuthorizeAsync(export.Actor, export.Scope.Id, export.Request.Mode,
                cancellationToken);
            if (!finalScope.IsSuccess)
                return Forward<FeedbackCsvGrantResponse, PresentationFeedbackScope>(finalScope);

            if (!await IsLegacyRequestAsync(export, cancellationToken))
                return SurveyFeedbackService.NotFound<FeedbackCsvGrantResponse>();
            if (clock.UtcNow >= grant.ExpiresAtUtc)
                return Expired<FeedbackCsvGrantResponse>();

            return Result<FeedbackCsvGrantResponse>.Success(
                new(new FeedbackCsvGrantReceipt(grant.Id, grant.ExpiresAtUtc), grant.ReceiptRequestId));
        }
        catch (FeedbackCsvRejectedException rejected)
        {
            return Result<FeedbackCsvGrantResponse>.Failure(rejected.Detail);
        }
    }

    public Task<Result<FeedbackCsvFile>> DownloadAsync(Guid id, Guid grantId, CancellationToken cancellationToken) =>
        DownloadAsync(id, grantId, FeedbackExportFormat.Csv, cancellationToken);

    public async Task<Result<FeedbackCsvFile>> DownloadAsync(
        Guid id, Guid grantId, FeedbackExportFormat format, CancellationToken cancellationToken)
    {
        var access = await FindAuthorizedRequestAsync(id, cancellationToken);
        if (!access.IsSuccess)
            return Forward<FeedbackCsvFile, AuthorizedExport>(access);

        var export = access.Value!;
        var grant = await repository.FindGrantAsync(export.Actor.TenantId, export.Actor.UserId,
            export.Request.Id, grantId, cancellationToken);
        if (grant is null)
            return SurveyFeedbackService.NotFound<FeedbackCsvFile>();

        if (clock.UtcNow >= grant.ExpiresAtUtc)
            return Expired<FeedbackCsvFile>();

        var package = await RevalidatePackageAsync(export, format, cancellationToken);
        if (!package.IsSuccess)
            return package.ErrorDetail?.Code == "ConcurrentModification" ? Expired<FeedbackCsvFile>() : package;

        var action = format switch
        {
            FeedbackExportFormat.Json => "SurveyFeedbackJsonDeliveryAuthorized",
            FeedbackExportFormat.Xlsx => "SurveyFeedbackXlsxDeliveryAuthorized",
            FeedbackExportFormat.Pdf => "SurveyFeedbackPdfDeliveryAuthorized",
            _ => "SurveyFeedbackCsvDeliveryAuthorized"
        };
        await AuditAsync(export.Actor, export.Scope, action, grant.Id, cancellationToken);
        await unitOfWork.SaveChangesAsync(cancellationToken);

        if (clock.UtcNow >= grant.ExpiresAtUtc)
            return Expired<FeedbackCsvFile>();

        var current = await AuthorizeAsync(export.Actor, export.Scope.Id, export.Request.Mode, cancellationToken);
        if (!current.IsSuccess)
            return Forward<FeedbackCsvFile, PresentationFeedbackScope>(current);

        if (!await IsLegacyRequestAsync(export, cancellationToken))
            return SurveyFeedbackService.NotFound<FeedbackCsvFile>();

        return clock.UtcNow < grant.ExpiresAtUtc ? package : Expired<FeedbackCsvFile>();
    }

    /// <summary>
    /// Cancels a requester-owned durable export using current authority over
    /// its presentation. A stale source snapshot can still be cancelled.
    /// </summary>
    public async Task<Result<FeedbackExportCancellationReceipt>> CancelStoredAsync(Guid id,
        IFeedbackExportStoredMutationBoundary mutations, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var access = await FindAuthorizedRequestAsync(id, cancellationToken);
        if (!access.IsSuccess)
            return Forward<FeedbackExportCancellationReceipt, AuthorizedExport>(access);

        var export = access.Value!;
        var scope = export.Scope;
        var key = new FeedbackExportExecutionKey(export.Actor.TenantId, export.Actor.UserId, id);
        if (export.Request.Id != id || export.Request.TenantId != key.TenantId ||
            export.Request.RequesterId != key.RequesterId || scope.TenantId != key.TenantId ||
            scope.Id != export.Request.PresentationId)
            return SurveyFeedbackService.NotFound<FeedbackExportCancellationReceipt>();

        ApplicationErrorDetail? denial = null;
        async Task<bool> ReauthorizeAsync(string persistedMode, CancellationToken token)
        {
            if (!string.Equals(export.Request.Mode, persistedMode, StringComparison.Ordinal))
                return false;

            var current = await AuthorizeAsync(export.Actor, scope.Id, persistedMode, token);
            denial = current.ErrorDetail;
            if (current.Value is not { } authorized || authorized.Id != scope.Id ||
                authorized.TenantId != scope.TenantId || authorized.EventId != scope.EventId ||
                authorized.ProjectId != scope.ProjectId || authorized.WorkspaceId != scope.WorkspaceId)
                return false;

            // Presentation and capability lookups can await database reads.
            if (await CurrentSessionAsync(export.Actor, token) &&
                await authorization.IsCurrentMemberAsync(export.Actor, token))
                return true;

            denial = SurveyFeedbackService.AuthenticationRequired<FeedbackExportCancellationReceipt>().ErrorDetail;
            return false;
        }

        var receipt = await mutations.CancelAsync(key, scope, ReauthorizeAsync, cancellationToken);
        if (receipt is not null)
            return Result<FeedbackExportCancellationReceipt>.Success(receipt);

        return denial is null
            ? SurveyFeedbackService.NotFound<FeedbackExportCancellationReceipt>()
            : Result<FeedbackExportCancellationReceipt>.Failure(denial);
    }

    private Task<bool> IsLegacyRequestAsync(AuthorizedExport export, CancellationToken cancellationToken) =>
        repository.IsLegacyRequestAsync(export.Actor.TenantId, export.Actor.UserId, export.Request.Id, cancellationToken);

    private Task<Result<FeedbackCsvFile>> RevalidatePackageAsync(
        AuthorizedExport export, FeedbackExportFormat format, CancellationToken cancellationToken) =>
        RevalidateProjectionAsync<FeedbackCsvFile>(export,
            (request, source, context, token) => FeedbackCsvFormatter.Format(request, source, redaction, context, format, token),
            static file => file.SourceDigest, cancellationToken);

    private Task<Result<string>> RevalidateFingerprintAsync(AuthorizedExport export, CancellationToken cancellationToken) =>
        RevalidateProjectionAsync<string>(export,
            (request, source, context, token) => FeedbackCsvFormatter.ComputeSourceDigest(request, source, redaction, context, token),
            static digest => digest, cancellationToken);

    private async Task<Result<T>> RevalidateProjectionAsync<T>(AuthorizedExport export,
        Func<FeedbackCsvRequest, FeedbackCsvSnapshot, AuthorizationContext, CancellationToken, Result<T>> project,
        Func<T, string> fingerprint, CancellationToken cancellationToken)
    {
        if (!await IsLegacyRequestAsync(export, cancellationToken))
            return SurveyFeedbackService.NotFound<T>();

        if (clock.UtcNow >= export.Request.ExpiresAtUtc)
            return Expired<T>();

        var columns = JsonSerializer.Deserialize<string[]>(export.Request.ColumnsJson);
        var request = new FeedbackCsvRequest(export.Request.Mode, columns, export.Request.PublicationVersionRef);
        var built = await BuildProjectionAsync(export.Actor, export.Scope.Id, request, project, cancellationToken);
        if (!built.IsSuccess)
            return built;

        if (!await IsLegacyRequestAsync(export, cancellationToken))
            return SurveyFeedbackService.NotFound<T>();

        return clock.UtcNow < export.Request.ExpiresAtUtc &&
            string.Equals(export.Request.SourceDigest, fingerprint(built.Value!), StringComparison.Ordinal)
            ? built
            : Expired<T>();
    }

    private Task<Result<string>> BuildFingerprintAsync(
        FeedbackActor actor, Guid presentationId, FeedbackCsvRequest request, CancellationToken cancellationToken) =>
        BuildProjectionAsync<string>(actor, presentationId, request,
            (selection, source, context, token) => FeedbackCsvFormatter.ComputeSourceDigest(selection, source, redaction, context, token),
            cancellationToken);

    private async Task<Result<T>> BuildProjectionAsync<T>(
        FeedbackActor actor, Guid presentationId, FeedbackCsvRequest request,
        Func<FeedbackCsvRequest, FeedbackCsvSnapshot, AuthorizationContext, CancellationToken, Result<T>> project,
        CancellationToken cancellationToken)
    {
        var access = await AuthorizeAsync(actor, presentationId, request.Mode, cancellationToken);
        if (!access.IsSuccess)
            return Forward<T, PresentationFeedbackScope>(access);

        var source = await repository.ReadVisibleAsync(access.Value!, FeedbackCsvFormatter.MaxRows, cancellationToken, request.VersionRef);
        if (!source.IsSuccess)
            return Forward<T, FeedbackCsvSnapshot>(source);

        var context = ExportContext(actor, presentationId, request.Mode);
        var result = project(request, source.Value!, context, cancellationToken);
        var current = await AuthorizeAsync(actor, presentationId, request.Mode, cancellationToken);
        cancellationToken.ThrowIfCancellationRequested();
        return current.IsSuccess ? result : Forward<T, PresentationFeedbackScope>(current);
    }

    // Inactive execution adapter. It deliberately reuses the real current
    // session, existing access policy and canonical CSV fingerprint. No user
    // is synthesized from a queued request and no background identity is granted.
    Task<Result<FeedbackExportWorkInput>> IFeedbackExportWorkSource.ReadAsync(
        FeedbackExportExecutionKey key, CancellationToken cancellationToken) =>
        repository.ReadCurrentAuthorizationAsync(token => ReadStoredSourceAsync(key, token), cancellationToken);

    private async Task<Result<FeedbackExportWorkInput>> ReadStoredSourceAsync(
        FeedbackExportExecutionKey key, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var actor = await CurrentActorAsync(cancellationToken);
        if (actor is null || actor.TenantId != key.TenantId || actor.UserId != key.RequesterId)
            return SurveyFeedbackService.AuthenticationRequired<FeedbackExportWorkInput>();

        var request = await repository.FindRequestAsync(actor.TenantId, actor.UserId,
            key.ExportRequestId, cancellationToken);
        if (request is null || request.Id != key.ExportRequestId ||
            request.TenantId != key.TenantId || request.RequesterId != key.RequesterId)
            return SurveyFeedbackService.NotFound<FeedbackExportWorkInput>();
        if (clock.UtcNow >= request.ExpiresAtUtc)
            return Expired<FeedbackExportWorkInput>();
        if (request.PresentationId is not { } presentationId)
            return await ReadStoredWorkspaceSourceAsync(actor, request, cancellationToken);

        var access = await AuthorizeAsync(actor, presentationId, request.Mode, cancellationToken);
        if (!access.IsSuccess)
            return Forward<FeedbackExportWorkInput, PresentationFeedbackScope>(access);

        string[]? columns;
        try
        {
            columns = JsonSerializer.Deserialize<string[]>(request.ColumnsJson);
        }
        catch (JsonException)
        {
            return SurveyFeedbackService.Invalid<FeedbackExportWorkInput>();
        }

        var selection = new FeedbackCsvRequest(request.Mode, columns, request.PublicationVersionRef);
        if (columns is null || columns.Any(string.IsNullOrWhiteSpace) ||
            !FeedbackCsvFormatter.IsValidRequest(selection))
            return SurveyFeedbackService.Invalid<FeedbackExportWorkInput>();
        if (columns.Contains("respondentName", StringComparer.Ordinal))
            return Failure<FeedbackExportWorkInput>("RestrictedFieldDenied", "This export field is unavailable.");

        var scope = access.Value!;
        if (scope.TenantId != key.TenantId || scope.Id != request.PresentationId || scope.ResultsStopped)
            return SurveyFeedbackService.NotFound<FeedbackExportWorkInput>();
        var source = await repository.ReadVisibleAsync(scope, FeedbackCsvFormatter.MaxRows, cancellationToken, selection.VersionRef);
        if (!source.IsSuccess)
            return Forward<FeedbackExportWorkInput, FeedbackCsvSnapshot>(source);

        var projection = source.Value!;
        var snapshot = projection with
        {
            Targets = Array.AsReadOnly(projection.Targets.ToArray()),
            Submissions = Array.AsReadOnly(projection.Submissions.ToArray()),
            Answers = Array.AsReadOnly(projection.Answers.ToArray())
        };
        var context = ExportContext(actor, presentationId, request.Mode);
        var prepared = FeedbackCsvFormatter.ComputeSourceDigest(selection, snapshot, redaction, context, cancellationToken);
        if (!prepared.IsSuccess)
            return Forward<FeedbackExportWorkInput, string>(prepared);
        if (!string.Equals(prepared.Value, request.SourceDigest, StringComparison.Ordinal))
            return Expired<FeedbackExportWorkInput>();

        // Recheck actual session and authority after the potentially long read.
        var current = await AuthorizeAsync(actor, presentationId, request.Mode, cancellationToken);
        if (!current.IsSuccess)
            return Forward<FeedbackExportWorkInput, PresentationFeedbackScope>(current);
        if (clock.UtcNow >= request.ExpiresAtUtc || current.Value != scope)
            return Expired<FeedbackExportWorkInput>();
        cancellationToken.ThrowIfCancellationRequested();
        return Result<FeedbackExportWorkInput>.Success(new FeedbackExportWorkInput(request, scope, snapshot, context));
    }

    private static AuthorizationContext ExportContext(FeedbackActor actor, Guid presentationId, string? mode) =>
        new(actor.UserId, actor.TenantId, "SurveyFeedback", RedactionPurpose.ExportBuild,
            presentationId.ToString("N"), RedactionAuthorizationState.Allowed,
            mode == "detail" ? FieldAccessPolicySnapshot.ThroughConfidential : FieldAccessPolicySnapshot.StandardAuthorized);

    private async Task<Result<AuthorizedExport>> FindAuthorizedRequestAsync(
        Guid id, CancellationToken cancellationToken)
    {
        var actor = await CurrentActorAsync(cancellationToken);
        if (actor is null)
            return SurveyFeedbackService.AuthenticationRequired<AuthorizedExport>();

        var request = await repository.FindRequestAsync(actor.TenantId, actor.UserId, id, cancellationToken);
        if (request?.PresentationId is not { } presentationId)
            return SurveyFeedbackService.NotFound<AuthorizedExport>();

        var access = await AuthorizeAsync(actor, presentationId, request.Mode, cancellationToken);
        return access.IsSuccess
            ? Result<AuthorizedExport>.Success(new AuthorizedExport(actor, request, access.Value!))
            : Forward<AuthorizedExport, PresentationFeedbackScope>(access);
    }

    private async Task<Result<PresentationFeedbackScope>> AuthorizeAsync(
        FeedbackActor actor, Guid presentationId, string? mode, CancellationToken cancellationToken)
    {
        if (!await CurrentSessionAsync(actor, cancellationToken) ||
            !await authorization.IsCurrentMemberAsync(actor, cancellationToken))
            return SurveyFeedbackService.AuthenticationRequired<PresentationFeedbackScope>();

        var access = await authorization.ReadAccessAsync(actor, presentationId, cancellationToken);
        if (access is not { CanRead: true })
            return SurveyFeedbackService.NotFound<PresentationFeedbackScope>();

        if (mode is not ("aggregate" or "detail"))
            return SurveyFeedbackService.Invalid<PresentationFeedbackScope>();

        return await authorization.CanExportAsync(actor, access, detail: mode == "detail", cancellationToken)
            ? Result<PresentationFeedbackScope>.Success(access.Scope)
            : Failure<PresentationFeedbackScope>("CapabilityDenied", "The current scope does not permit this export.");
    }

    private async Task<FeedbackActor?> CurrentActorAsync(CancellationToken cancellationToken)
    {
        var actor = await authorization.ReadActorAsync(cancellationToken);
        return actor is not null && await CurrentSessionAsync(actor, cancellationToken) ? actor : null;
    }

    private async Task<bool> CurrentSessionAsync(FeedbackActor actor, CancellationToken cancellationToken)
    {
        if (currentUser.SessionId is not { } sessionId || !currentUser.IsAuthenticated ||
            currentUser.UserId != actor.UserId)
            return false;

        var session = await sessions.GetCurrentByIdWithUserAsync(sessionId, cancellationToken);
        return session is { RevokedAt: null, User: { Status: UserStatus.Active, DeletedAt: null } } &&
            session.UserId == actor.UserId && session.MatchesAccountGeneration() && clock.UtcNow < session.ExpiresAt;
    }

    private Task AuditAsync(FeedbackActor actor, PresentationFeedbackScope scope, string action, Guid entityId,
        CancellationToken cancellationToken) =>
        audit.LogAsync(new AuditLogEntry(actor.UserId, action, "SurveyFeedbackCsv", entityId,
            WorkspaceId: scope.WorkspaceId, ProjectId: scope.ProjectId, TenantId: actor.TenantId), cancellationToken);

    internal static ApplicationErrorDetail? ValidateKey(string? key) =>
        string.IsNullOrWhiteSpace(key)
            ? new ApplicationErrorDetail("MissingIdempotencyKey", "An Idempotency-Key header is required.", Target: "header.Idempotency-Key")
            : key.Length is < 8 or > 128 || key.Any(character => character is < ' ' or > '~')
                ? new ApplicationErrorDetail("InvalidIdempotencyKey", "The Idempotency-Key header is invalid.", Target: "header.Idempotency-Key")
                : null;

    private static string Digest<T>(T intent) =>
        Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(intent)));

    private static ApplicationErrorDetail Expiry() =>
        new("ExportExpired", "The export is no longer available.");

    private static Result<T> Expired<T>() => Result<T>.Failure(Expiry());

    private static ApplicationErrorDetail GrantFailure(ApplicationErrorDetail detail) =>
        detail.Code == "ExportTooLarge" ? Expiry() : detail;

    private static Result<T> IdempotencyFailure<T>(IdempotentCreateDisposition disposition) =>
        disposition == IdempotentCreateDisposition.RequestMismatch
            ? Failure<T>("IdempotencyConflict", "The key was already used for a different export operation.")
            : Failure<T>("ConcurrentModification", "The export request could not be reconciled.");

    private static Result<T> Failure<T>(string code, string message) =>
        Result<T>.Failure(new ApplicationErrorDetail(code, message));

    private static Result<T> Forward<T, TSource>(Result<TSource> source) =>
        Result<T>.Failure(source.ErrorDetail!);

    private sealed record AuthorizedExport(FeedbackActor Actor, SurveyFeedbackExportRequest Request, PresentationFeedbackScope Scope);

    private sealed class FeedbackCsvRejectedException(ApplicationErrorDetail detail) : Exception(detail.Code)
    {
        public ApplicationErrorDetail Detail { get; } = detail;
    }
}
