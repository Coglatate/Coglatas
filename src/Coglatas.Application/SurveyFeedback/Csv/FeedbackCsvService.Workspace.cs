using System.Text.Json;
using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Application.Security.Redaction;
using Coglatas.Domain.Entities;

namespace Coglatas.Application.SurveyFeedback.Csv;

public sealed partial class FeedbackCsvService
{
    public async Task<Result<FeedbackCsvRequestReceipt>> RequestStoredWorkspaceAsync(Guid formId, Guid versionId,
        FeedbackCsvRequest request, string? key, string requestId, IFeedbackExportEnrollment enrollment, CancellationToken token)
    {
        var actor = await CurrentActorAsync(token);
        if (actor is null)
            return SurveyFeedbackService.AuthenticationRequired<FeedbackCsvRequestReceipt>();
        if (!FeedbackCsvFormatter.IsValidRequest(request))
            return SurveyFeedbackService.Invalid<FeedbackCsvRequestReceipt>();
        if (request.Columns!.Contains("respondentName", StringComparer.Ordinal))
            return Failure<FeedbackCsvRequestReceipt>("RestrictedFieldDenied", "This export field is unavailable.");
        if (ValidateKey(key) is { } keyError)
            return Result<FeedbackCsvRequestReceipt>.Failure(keyError);

        var access = await AuthorizeWorkspaceAsync(actor, formId, versionId, request.Mode!, token);
        if (!access.IsSuccess)
            return Forward<FeedbackCsvRequestReceipt, AqWorkspaceSurveyExportSource>(access);
        var scope = access.Value!.Scope;
        var id = Guid.NewGuid();
        var fingerprint = Digest(new { formId, versionId, request.Mode, request.Columns, Execution = "durable" });
        var intent = new CreateIdempotencyContext(actor.TenantId, actor.UserId, "survey.workspace.csv.request",
            key!, fingerprint, nameof(SurveyFeedbackExportRequest), id);
        try
        {
            var outcome = await idempotency.ExecuteAsync(intent, async cancellation =>
            {
                var source = await ReadWorkspaceSnapshotAsync(scope, cancellation);
                if (!source.IsSuccess)
                    throw new FeedbackCsvRejectedException(source.ErrorDetail!);
                var context = WorkspaceExportContext(actor, scope, request.Mode!);
                var formatted = FeedbackCsvFormatter.Format(request, source.Value!, redaction, context);
                if (!formatted.IsSuccess)
                    throw new FeedbackCsvRejectedException(formatted.ErrorDetail!);

                var current = await AuthorizeWorkspaceAsync(actor, formId, versionId, request.Mode!, cancellation);
                if (!current.IsSuccess)
                    throw new FeedbackCsvRejectedException(current.ErrorDetail!);
                if (current.Value!.Scope != scope)
                    throw new FeedbackCsvRejectedException(new ApplicationErrorDetail(
                        "ConcurrentModification", "The Survey changed during export preparation."));

                var entity = SurveyFeedbackExportRequest.PrepareWorkspaceSurvey(id, current.Value.Publication, current.Value.Version,
                    actor.UserId, request.Mode!, JsonSerializer.Serialize(request.Columns), formatted.Value!.SourceDigest,
                    requestId, clock.UtcNow.Add(PackageLifetime));
                await enrollment.StageAsync(entity, FeedbackExportScope.ForWorkspaceSurvey(scope), cancellation);
                return entity;
            }, (recordId, cancellation) => repository.FindRequestAsync(actor.TenantId, actor.UserId, recordId, cancellation), token);

            if (outcome.Value is not { } export)
                return IdempotencyFailure<FeedbackCsvRequestReceipt>(outcome.Disposition);
            var final = await AuthorizeWorkspaceAsync(actor, formId, versionId, request.Mode!, token);
            if (!final.IsSuccess)
                return Forward<FeedbackCsvRequestReceipt, AqWorkspaceSurveyExportSource>(final);
            if (!FeedbackExportScope.ForWorkspaceSurvey(final.Value!.Scope).Matches(export) ||
                clock.UtcNow >= export.ExpiresAtUtc ||
                await repository.IsLegacyRequestAsync(actor.TenantId, actor.UserId, export.Id, token))
                return Expired<FeedbackCsvRequestReceipt>();

            return Result<FeedbackCsvRequestReceipt>.Success(new(
                new FeedbackCsvQueued(export.Id, "queued") { Execution = "durable" }, export.ReceiptRequestId));
        }
        catch (FeedbackCsvRejectedException exception)
        {
            return Result<FeedbackCsvRequestReceipt>.Failure(exception.Detail);
        }
    }

    public Task<Result<FeedbackExportExecutionKey>> FindWorkspaceStoredKeyAsync(Guid formId, Guid id, CancellationToken token) =>
        repository.ReadCurrentAuthorizationAsync(async cancellation =>
        {
            var result = await FindAuthorizedWorkspaceRequestAsync(formId, id, cancellation);
            if (!result.IsSuccess)
                return Forward<FeedbackExportExecutionKey, SurveyFeedbackExportRequest>(result);
            var request = result.Value!;
            return Result<FeedbackExportExecutionKey>.Success(new FeedbackExportExecutionKey(request.TenantId, request.RequesterId, request.Id));
        }, token);

    public Task<Result<FeedbackCsvStatus>> WorkspaceStoredStatusAsync(Guid formId, Guid id,
        IFeedbackExportExecutionStore executions, CancellationToken token) =>
        repository.ReadCurrentAuthorizationAsync(async cancellation =>
        {
            var result = await FindAuthorizedWorkspaceRequestAsync(formId, id, cancellation);
            if (!result.IsSuccess)
                return Forward<FeedbackCsvStatus, SurveyFeedbackExportRequest>(result);
            var request = result.Value!;
            return await ReadAuthorizedStoredStatusAsync(new FeedbackExportExecutionKey(request.TenantId, request.RequesterId, id),
                request, executions, cancellation);
        }, token);

    private async Task<Result<SurveyFeedbackExportRequest>> FindAuthorizedWorkspaceRequestAsync(Guid? formId, Guid id, CancellationToken token)
    {
        var actor = await CurrentActorAsync(token);
        if (actor is null)
            return SurveyFeedbackService.AuthenticationRequired<SurveyFeedbackExportRequest>();
        var request = await repository.FindRequestAsync(actor.TenantId, actor.UserId, id, token);
        if (request?.FormDefinitionId is not { } requestForm || formId.HasValue && formId != requestForm ||
            request.FormVersionId is not { } versionId || request.WorkspaceSurveyPublicationId is null)
            return SurveyFeedbackService.NotFound<SurveyFeedbackExportRequest>();

        var result = await AuthorizeWorkspaceAsync(actor, requestForm, versionId, request.Mode, token);
        if (!result.IsSuccess)
            return Forward<SurveyFeedbackExportRequest, AqWorkspaceSurveyExportSource>(result);
        return FeedbackExportScope.ForWorkspaceSurvey(result.Value!.Scope).Matches(request)
            ? Result<SurveyFeedbackExportRequest>.Success(request)
            : SurveyFeedbackService.NotFound<SurveyFeedbackExportRequest>();
    }

    private async Task<Result<FeedbackExportWorkInput>> ReadStoredWorkspaceSourceAsync(
        FeedbackActor actor, SurveyFeedbackExportRequest request, CancellationToken token)
    {
        if (request.FormDefinitionId is not { } formId || request.FormVersionId is not { } versionId)
            return SurveyFeedbackService.NotFound<FeedbackExportWorkInput>();
        var access = await AuthorizeWorkspaceAsync(actor, formId, versionId, request.Mode, token);
        if (!access.IsSuccess)
            return Forward<FeedbackExportWorkInput, AqWorkspaceSurveyExportSource>(access);
        var scope = FeedbackExportScope.ForWorkspaceSurvey(access.Value!.Scope);
        if (!scope.Matches(request))
            return SurveyFeedbackService.NotFound<FeedbackExportWorkInput>();

        FeedbackCsvRequest selection;
        try
        {
            selection = new FeedbackCsvRequest(request.Mode, JsonSerializer.Deserialize<string[]>(request.ColumnsJson));
        }
        catch (JsonException)
        {
            return SurveyFeedbackService.Invalid<FeedbackExportWorkInput>();
        }
        if (!FeedbackCsvFormatter.IsValidRequest(selection) || selection.Columns!.Contains("respondentName", StringComparer.Ordinal))
            return SurveyFeedbackService.Invalid<FeedbackExportWorkInput>();
        var source = await ReadWorkspaceSnapshotAsync(access.Value.Scope, token);
        if (!source.IsSuccess)
            return Forward<FeedbackExportWorkInput, FeedbackCsvSnapshot>(source);
        var context = WorkspaceExportContext(actor, access.Value.Scope, request.Mode);
        var formatted = FeedbackCsvFormatter.Format(selection, source.Value!, redaction, context);
        if (!formatted.IsSuccess)
            return Forward<FeedbackExportWorkInput, FeedbackCsvFile>(formatted);
        if (!string.Equals(formatted.Value!.SourceDigest, request.SourceDigest, StringComparison.Ordinal))
            return Expired<FeedbackExportWorkInput>();

        var final = await AuthorizeWorkspaceAsync(actor, formId, versionId, request.Mode, token);
        if (!final.IsSuccess)
            return Forward<FeedbackExportWorkInput, AqWorkspaceSurveyExportSource>(final);
        if (final.Value!.Scope != access.Value.Scope || clock.UtcNow >= request.ExpiresAtUtc)
            return Expired<FeedbackExportWorkInput>();
        return Result<FeedbackExportWorkInput>.Success(new FeedbackExportWorkInput(request, scope, source.Value!, context));
    }

    private async Task<Result<AqWorkspaceSurveyExportSource>> AuthorizeWorkspaceAsync(
        FeedbackActor actor, Guid formId, Guid versionId, string mode, CancellationToken token)
    {
        if (workspaceSurveys is null)
            return SurveyFeedbackService.NotFound<AqWorkspaceSurveyExportSource>();
        if (!await CurrentSessionAsync(actor, token))
            return SurveyFeedbackService.AuthenticationRequired<AqWorkspaceSurveyExportSource>();
        return await workspaceSurveys.AuthorizeExportAsync(actor, formId, versionId, mode, token);
    }

    private Task<Result<FeedbackCsvSnapshot>> ReadWorkspaceSnapshotAsync(WorkspaceSurveyExportScope scope, CancellationToken token) =>
        repository.ReadWorkspaceVisibleAsync(scope, FeedbackCsvFormatter.MaxRows, token);

    private static AuthorizationContext WorkspaceExportContext(FeedbackActor actor, WorkspaceSurveyExportScope scope, string mode) =>
        ExportContext(actor, scope.PublicationId, mode);
}
