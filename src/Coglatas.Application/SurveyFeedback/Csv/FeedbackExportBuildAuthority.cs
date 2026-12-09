using System.Text.Json;
using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Security.Redaction;
using Coglatas.Domain.Entities;

namespace Coglatas.Application.SurveyFeedback.Csv;

public sealed record AuthorizedFeedbackExportSource(
    SurveyFeedbackExportRequest Request,
    PresentationFeedbackScope Scope,
    FeedbackCsvSnapshot Snapshot,
    AuthorizationContext RedactionContext);

/// <summary>
/// Inactive background-build authority. Resolve the stored requester, never
/// an invented HTTP session or worker principal with elevated export rights.
/// Every call rechecks current membership, project access, relationship,
/// export capability, result stops and the existing immutable CSV fingerprint.
/// Request and delivery HTTP paths retain their own session requirements.
/// </summary>
public sealed class FeedbackExportBuildAuthority(
    ICurrentTenant currentTenant,
    SurveyFeedbackAuthorization authorization,
    IFeedbackCsvRepository repository,
    IRedactionService redaction,
    IClock clock) : IFeedbackExportCompletionAuthority
{
    public async Task<Result<AuthorizedFeedbackExportSource>> ResolveAsync(
        FeedbackExportExecutionKey key, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (!IsCurrentScope(key))
            return Denied();

        var request = await repository.FindRequestAsync(key.TenantId, key.RequesterId, key.ExportRequestId, token);
        if (request is null || request.Id != key.ExportRequestId || request.TenantId != key.TenantId ||
            request.RequesterId != key.RequesterId)
            return Denied();

        if (clock.UtcNow >= request.ExpiresAtUtc)
            return Expired();

        var actor = new FeedbackActor(key.TenantId, key.RequesterId);
        var access = await AuthorizeAsync(key, actor, request, token);
        if (access is null)
            return Denied();

        string[]? columns;
        try
        {
            columns = JsonSerializer.Deserialize<string[]>(request.ColumnsJson);
        }
        catch (JsonException)
        {
            return Invalid();
        }

        var selection = new FeedbackCsvRequest(request.Mode, columns);
        if (columns is null || columns.Any(string.IsNullOrWhiteSpace) ||
            !FeedbackCsvFormatter.IsValidRequest(selection) || columns.Contains("respondentName", StringComparer.Ordinal))
            return Invalid();

        var source = await repository.ReadVisibleAsync(access, FeedbackCsvFormatter.MaxRows, token);
        if (!source.IsSuccess)
            return Result<AuthorizedFeedbackExportSource>.Failure(source.ErrorDetail ??
                new ApplicationErrorDetail("ExportUnavailable", "The export source is unavailable."));

        var context = new AuthorizationContext(actor.UserId, actor.TenantId, "SurveyFeedback",
            RedactionPurpose.ExportBuild, request.PresentationId.ToString("N"),
            RedactionAuthorizationState.Allowed, request.Mode == "detail"
                ? FieldAccessPolicySnapshot.ThroughConfidential
                : FieldAccessPolicySnapshot.StandardAuthorized);
        var fingerprint = FeedbackCsvFormatter.Format(selection, source.Value!, redaction, context);
        if (!fingerprint.IsSuccess)
            return Result<AuthorizedFeedbackExportSource>.Failure(fingerprint.ErrorDetail ??
                new ApplicationErrorDetail("ExportUnavailable", "The export source is unavailable."));

        if (clock.UtcNow >= request.ExpiresAtUtc ||
            !string.Equals(fingerprint.Value!.SourceDigest, request.SourceDigest, StringComparison.Ordinal))
            return Expired();

        var current = await AuthorizeAsync(key, actor, request, token);
        token.ThrowIfCancellationRequested();
        if (current is null || current.EventId != access.EventId || current.ProjectId != access.ProjectId ||
            current.WorkspaceId != access.WorkspaceId || !IsCurrentScope(key))
            return Denied();

        return clock.UtcNow >= request.ExpiresAtUtc ? Expired() :
            Result<AuthorizedFeedbackExportSource>.Success(new AuthorizedFeedbackExportSource(
                request, current, source.Value!, context));
    }

    public async Task<PresentationFeedbackScope?> ResolveCompletionAsync(FeedbackExportExecutionKey key,
        SurveyFeedbackExportExecution execution, CancellationToken token)
    {
        if (execution.TenantId != key.TenantId || execution.RequesterId != key.RequesterId ||
            execution.ExportRequestId != key.ExportRequestId)
            return null;

        var decision = await ResolveAsync(key, token);
        if (!decision.IsSuccess || decision.Value is not { } authorized)
            return null;

        var request = authorized.Request;
        return request.PresentationId == execution.PresentationId && request.Mode == execution.Mode &&
            request.ExpiresAtUtc == execution.ExpiresAtUtc &&
            string.Equals(request.SourceDigest, execution.SourceDigest, StringComparison.Ordinal)
            ? authorized.Scope : null;
    }

    private async Task<PresentationFeedbackScope?> AuthorizeAsync(FeedbackExportExecutionKey key,
        FeedbackActor actor, SurveyFeedbackExportRequest request, CancellationToken token)
    {
        if (!IsCurrentScope(key) || request.Mode is not ("aggregate" or "detail") ||
            !await authorization.IsCurrentMemberAsync(actor, token))
            return null;

        var access = await authorization.ReadAccessAsync(actor, request.PresentationId, token);
        if (access is not { CanRead: true } || access.Scope.TenantId != key.TenantId ||
            access.Scope.Id != request.PresentationId ||
            !await authorization.CanExportAsync(actor, access, request.Mode == "detail", token))
            return null;

        return IsCurrentScope(key) ? access.Scope : null;
    }

    private bool IsCurrentScope(FeedbackExportExecutionKey key) =>
        currentTenant is { IsAvailable: true, IsPlatformScope: false } &&
        key.TenantId != Guid.Empty && key.RequesterId != Guid.Empty && key.ExportRequestId != Guid.Empty &&
        currentTenant.TenantId == key.TenantId;

    private static Result<AuthorizedFeedbackExportSource> Denied() => Result<AuthorizedFeedbackExportSource>.Failure(
        new ApplicationErrorDetail("CapabilityDenied", "The export is no longer authorized."));

    private static Result<AuthorizedFeedbackExportSource> Expired() => Result<AuthorizedFeedbackExportSource>.Failure(
        new ApplicationErrorDetail("ExportExpired", "The export is no longer available."));

    private static Result<AuthorizedFeedbackExportSource> Invalid() => Result<AuthorizedFeedbackExportSource>.Failure(
        new ApplicationErrorDetail("ValidationFailed", "The stored export request is invalid."));
}
