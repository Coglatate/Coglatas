using Coglatas.Application.Common;
using Coglatas.Application.SurveyFeedback;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Application.Tenancy;
using Coglatas.Application.Workspaces;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed record AqWorkspaceSurveyResponse(Guid Id, DateTimeOffset SubmittedAt, IReadOnlyList<FeedbackAnswer> Answers);
public sealed record AqWorkspaceSurveySummary(long Responses, IReadOnlyList<FeedbackQuestionSummary> Questions, bool CanExportAggregate);
public sealed record AqWorkspaceSurveyExportSource(WorkspaceSurveyExportScope Scope, WorkspaceSurveyPublication Publication, FormVersion Version);

public sealed class AqWorkspaceSurveyResultsService(
    IAqSurveyManagementStore forms,
    SurveyFeedbackAuthorization authorization,
    IWorkspaceAuthorizationService workspaces,
    ICapabilityGrantEvaluator capabilities,
    IWorkspaceSurveyResultsRepository results,
    ISurveyFeedbackCursor cursors)
{
    public async Task<Result<FeedbackPage<AqWorkspaceSurveyResponse>>> ReadResponsesAsync(
        Guid formId, Guid versionId, string? cursor, int pageSize, CancellationToken token)
    {
        var scope = await RequireScopeAsync(formId, versionId, token);
        if (!scope.IsSuccess)
            return Result<FeedbackPage<AqWorkspaceSurveyResponse>>.Failure(scope.ErrorDetail!);
        var (actor, workspaceId, publication, _) = scope.Value;

        var cursorScope = new FeedbackCursorScope(actor.TenantId, actor.UserId, formId, $"workspace-survey/{versionId:D}");
        FeedbackPagePosition? after = null;
        if (pageSize is < 1 or > 100 || cursor is not null && !cursors.TryRead(cursor, cursorScope, out after))
            return SurveyFeedbackService.Invalid<FeedbackPage<AqWorkspaceSurveyResponse>>();

        var rows = await results.ReadWorkspaceResponsesAsync(actor.TenantId, publication.Id, versionId, after, pageSize + 1, token);
        if (!await CanReadAsync(actor, workspaceId, token))
            return SurveyFeedbackService.NotFound<FeedbackPage<AqWorkspaceSurveyResponse>>();

        var next = rows.Count > pageSize
            ? cursors.Write(cursorScope, new FeedbackPagePosition(rows[pageSize - 1].SubmittedAt, rows[pageSize - 1].Id))
            : null;
        var items = rows.Take(pageSize).Select(row => new AqWorkspaceSurveyResponse(row.Id, row.SubmittedAt,
            row.Answers.Select(answer => SurveyFeedbackService.ToAnswer(answer, canModerate: false)).ToArray())).ToArray();
        return Result<FeedbackPage<AqWorkspaceSurveyResponse>>.Success(new(items, next));
    }

    public async Task<Result<AqWorkspaceSurveySummary>> ReadSummaryAsync(
        Guid formId, Guid versionId, bool exportAvailable, CancellationToken token)
    {
        var scope = await RequireScopeAsync(formId, versionId, token);
        if (!scope.IsSuccess)
            return Result<AqWorkspaceSurveySummary>.Failure(scope.ErrorDetail!);
        var (actor, workspaceId, publication, _) = scope.Value;

        var input = await results.ReadWorkspaceSummaryAsync(actor.TenantId, publication.Id, versionId, token);
        if (!await CanReadAsync(actor, workspaceId, token))
            return SurveyFeedbackService.NotFound<AqWorkspaceSurveySummary>();
        var canExport = exportAvailable && await HasExportGrantAsync(actor, workspaceId, "aggregate", token);
        var summary = SurveyFeedbackAggregation.Summarize(input);
        return Result<AqWorkspaceSurveySummary>.Success(new(summary.Responses, summary.Questions, canExport));
    }

    public async Task<Result<AqWorkspaceSurveyExportSource>> AuthorizeExportAsync(FeedbackActor actor,
        Guid formId, Guid versionId, string mode, CancellationToken token)
    {
        var result = await RequireScopeAsync(formId, versionId, token);
        if (!result.IsSuccess)
            return Result<AqWorkspaceSurveyExportSource>.Failure(result.ErrorDetail!);
        var (current, workspaceId, publication, version) = result.Value;
        if (actor != current)
            return SurveyFeedbackService.NotFound<AqWorkspaceSurveyExportSource>();

        if (mode is not ("aggregate" or "detail"))
            return SurveyFeedbackService.Invalid<AqWorkspaceSurveyExportSource>();
        if (!await HasExportGrantAsync(actor, workspaceId, mode, token))
            return Result<AqWorkspaceSurveyExportSource>.Failure(new ApplicationErrorDetail(
                "CapabilityDenied", "The current scope does not permit this export."));

        return Result<AqWorkspaceSurveyExportSource>.Success(new(
            new WorkspaceSurveyExportScope(actor.TenantId, workspaceId, publication.Id, formId, versionId), publication, version));
    }

    private async Task<Result<(FeedbackActor Actor, Guid WorkspaceId, WorkspaceSurveyPublication Publication, FormVersion Version)>> RequireScopeAsync(
        Guid formId, Guid versionId, CancellationToken token)
    {
        var actor = await authorization.ReadActorAsync(token);
        if (actor is null)
            return SurveyFeedbackService.AuthenticationRequired<(FeedbackActor, Guid, WorkspaceSurveyPublication, FormVersion)>();
        if (versionId == Guid.Empty)
            return SurveyFeedbackService.Invalid<(FeedbackActor, Guid, WorkspaceSurveyPublication, FormVersion)>();

        var form = await forms.FindAsync<FormDefinition>(item => item.Id == formId &&
            item.Purpose == FormPurpose.Survey && item.DeletedAt == null && item.Status != FormStatus.Archived, token);
        if (form?.WorkspaceId is not { } workspaceId || !await CanReadAsync(actor, workspaceId, token))
            return SurveyFeedbackService.NotFound<(FeedbackActor, Guid, WorkspaceSurveyPublication, FormVersion)>();

        var publication = await forms.FindAsync<WorkspaceSurveyPublication>(item => item.FormDefinitionId == formId, token);
        var version = await forms.FindAsync<FormVersion>(item => item.Id == versionId && item.FormDefinitionId == formId, token);
        if (publication is null || version is null)
            return SurveyFeedbackService.NotFound<(FeedbackActor, Guid, WorkspaceSurveyPublication, FormVersion)>();

        return Result<(FeedbackActor, Guid, WorkspaceSurveyPublication, FormVersion)>.Success((actor, workspaceId, publication, version));
    }

    private async Task<bool> CanReadAsync(FeedbackActor actor, Guid workspaceId, CancellationToken token) =>
        await workspaces.CanViewWorkspace(actor.UserId, workspaceId, token) &&
        await capabilities.HasActiveGrantAsync(actor.UserId, actor.TenantId, "feedback.read.managed",
            CapabilityScopeType.Workspace, workspaceId, token);

    private Task<bool> HasExportGrantAsync(FeedbackActor actor, Guid workspaceId, string mode, CancellationToken token) =>
        capabilities.HasActiveGrantAsync(actor.UserId, actor.TenantId, "feedback.export." + mode,
            CapabilityScopeType.Workspace, workspaceId, token);
}
