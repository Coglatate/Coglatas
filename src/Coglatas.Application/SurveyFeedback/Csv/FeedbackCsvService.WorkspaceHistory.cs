using Coglatas.Application.Common;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Domain.Entities;

namespace Coglatas.Application.SurveyFeedback.Csv;

public sealed partial class FeedbackCsvService
{
    private const int WorkspaceExportHistoryLimit = 20;
    private sealed record WorkspaceExportHistoryAccess(WorkspaceSurveyExportScope Scope, IReadOnlyList<string> Modes);

    public Task<Result<FeedbackCsvHistoryPage>> WorkspaceStoredHistoryAsync(Guid formId, Guid versionId, CancellationToken token) =>
        repository.ReadCurrentAuthorizationAsync(async cancellation =>
        {
            var actor = await CurrentActorAsync(cancellation);
            if (actor is null)
                return SurveyFeedbackService.AuthenticationRequired<FeedbackCsvHistoryPage>();

            var initial = await ReadWorkspaceHistoryAccessAsync(actor, formId, versionId, cancellation);
            if (!initial.IsSuccess)
                return Forward<FeedbackCsvHistoryPage, WorkspaceExportHistoryAccess>(initial);

            var allowed = initial.Value!;
            var rows = await repository.ReadWorkspaceHistoryAsync(allowed.Scope, actor.UserId, allowed.Modes,
                WorkspaceExportHistoryLimit + 1, cancellation);
            var current = await ReadWorkspaceHistoryAccessAsync(actor, formId, versionId, cancellation);
            if (!current.IsSuccess)
                return Forward<FeedbackCsvHistoryPage, WorkspaceExportHistoryAccess>(current);
            if (current.Value!.Scope != allowed.Scope || !current.Value.Modes.SequenceEqual(allowed.Modes))
                return Failure<FeedbackCsvHistoryPage>("ConcurrentModification", "Export access changed. Refresh the history.");

            var now = clock.UtcNow;
            var items = rows.Take(WorkspaceExportHistoryLimit).Select(row => new FeedbackCsvHistoryItem(
                row.ExportRequestId, row.Mode, row.CreatedAtUtc,
                (now >= row.ExpiresAtUtc ? SurveyFeedbackExportExecutionState.Expired : row.State).ToString().ToLowerInvariant(),
                row.AttemptCount)).ToArray();
            return Result<FeedbackCsvHistoryPage>.Success(new FeedbackCsvHistoryPage(items, rows.Count > WorkspaceExportHistoryLimit));
        }, token);

    private async Task<Result<WorkspaceExportHistoryAccess>> ReadWorkspaceHistoryAccessAsync(
        FeedbackActor actor, Guid formId, Guid versionId, CancellationToken token)
    {
        WorkspaceSurveyExportScope? scope = null;
        var modes = new List<string>(2);
        foreach (var mode in new[] { "aggregate", "detail" })
        {
            var authorized = await AuthorizeWorkspaceAsync(actor, formId, versionId, mode, token);
            if (authorized.ErrorDetail?.Code == "CapabilityDenied")
                continue;
            if (!authorized.IsSuccess)
                return Forward<WorkspaceExportHistoryAccess, AqWorkspaceSurveyExportSource>(authorized);

            if (scope is not null && scope != authorized.Value!.Scope)
                return Failure<WorkspaceExportHistoryAccess>("ConcurrentModification", "The Survey changed. Refresh the history.");

            scope = authorized.Value!.Scope;
            modes.Add(mode);
        }

        return scope is null
            ? Failure<WorkspaceExportHistoryAccess>("CapabilityDenied", "The current scope does not permit this export.")
            : Result<WorkspaceExportHistoryAccess>.Success(new WorkspaceExportHistoryAccess(scope, modes));
    }
}
