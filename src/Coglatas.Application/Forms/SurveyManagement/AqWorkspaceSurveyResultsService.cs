using System.Text.Json;
using System.Text.Json.Serialization;
using Coglatas.Application.Common;
using Coglatas.Application.SurveyFeedback;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Application.Tenancy;
using Coglatas.Application.Workspaces;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed record AqWorkspaceSurveyResponse(Guid Id, DateTimeOffset SubmittedAt, IReadOnlyList<FeedbackAnswer> Answers);
public sealed record AqWorkspaceResponseCatalogueItem(
    Guid Id, DateTimeOffset SubmittedAt, Guid VersionId, int VersionNo, string Status);
public sealed record AqWorkspaceResponseCatalogue(IReadOnlyList<AqWorkspaceResponseCatalogueItem> Items,
    long Total, long MatchingTotal,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? NextCursor);
public sealed record AqWorkspaceResponseDetail(Guid Id, DateTimeOffset SubmittedAt, Guid VersionId,
    int VersionNo, string Status, IReadOnlyList<FeedbackAnswer> Answers);
public sealed record AqWorkspaceSurveySummary(long Responses, IReadOnlyList<FeedbackQuestionSummary> Questions,
    bool CanExportAggregate, IReadOnlyList<WorkspaceSurveyDay> Trend);
public sealed record AqWorkspaceSurveyExportSource(WorkspaceSurveyExportScope Scope, WorkspaceSurveyPublication Publication, FormVersion Version);

public sealed class AqWorkspaceSurveyResultsService(
    IAqSurveyManagementStore forms,
    SurveyFeedbackAuthorization authorization,
    IWorkspaceAuthorizationService workspaces,
    ICapabilityGrantEvaluator capabilities,
    IWorkspaceSurveyResultsRepository results,
    ISurveyFeedbackCursor cursors,
    AqSurveyManagementService surveyManagement)
{
    public async Task<Result<AqWorkspaceResponseCatalogue>> ReadCatalogueAsync(
        Guid formId, WorkspaceResponseCatalogueQuery query, string? cursor, int pageSize, CancellationToken token)
    {
        var scope = await RequirePublicationScopeAsync(formId, token);
        if (!scope.IsSuccess)
            return Result<AqWorkspaceResponseCatalogue>.Failure(scope.ErrorDetail!);
        var (actor, workspaceId, publication) = scope.Value;

        query = query with
        {
            SubmittedFrom = query.SubmittedFrom?.ToUniversalTime(),
            SubmittedBefore = query.SubmittedBefore?.ToUniversalTime(),
            Search = NormalizeFilter(query.Search),
            QuestionKey = NormalizeFilter(query.QuestionKey)
        };
        if (pageSize is < 1 or > 100 || query.VersionId == Guid.Empty || query.Order is not ("newest" or "oldest")
            || query.SubmittedFrom >= query.SubmittedBefore || query.Search?.Length > 128
            || query.QuestionKey?.Length > 128 || query.Search?.Contains('\0') == true
            || query.QuestionKey?.Contains('\0') == true)
            return SurveyFeedbackService.Invalid<AqWorkspaceResponseCatalogue>();

        var cursorScope = new FeedbackCursorScope(actor.TenantId, actor.UserId, formId,
            JsonSerializer.Serialize(new { PublicationId = publication.Id, Filters = query }));
        FeedbackPagePosition? after = null;
        if (cursor is not null && !cursors.TryRead(cursor, cursorScope, out after))
            return SurveyFeedbackService.Invalid<AqWorkspaceResponseCatalogue>();

        var result = await results.ReadWorkspaceResponseCatalogueAsync(
            actor.TenantId, publication.Id, query, after, pageSize + 1, token);
        if (!await CanReadCurrentAsync(actor, workspaceId, formId, token, allowOwn: true))
            return SurveyFeedbackService.NotFound<AqWorkspaceResponseCatalogue>();

        var next = result.Items.Count > pageSize
            ? cursors.Write(cursorScope, new FeedbackPagePosition(
                result.Items[pageSize - 1].SubmittedAt, result.Items[pageSize - 1].Id))
            : null;
        var items = result.Items.Take(pageSize).Select(row =>
            new AqWorkspaceResponseCatalogueItem(row.Id, row.SubmittedAt, row.VersionId, row.VersionNo, "submitted"))
            .ToArray();
        return Result<AqWorkspaceResponseCatalogue>.Success(new(items, result.Total, result.MatchingTotal, next));
    }

    public async Task<Result<AqWorkspaceResponseDetail>> ReadDetailAsync(
        Guid formId, Guid responseId, CancellationToken token)
    {
        var scope = await RequirePublicationScopeAsync(formId, token);
        if (!scope.IsSuccess)
            return Result<AqWorkspaceResponseDetail>.Failure(scope.ErrorDetail!);
        var (actor, workspaceId, publication) = scope.Value;

        var detail = await results.ReadWorkspaceResponseDetailAsync(actor.TenantId, publication.Id, responseId, token);
        if (detail is null || !await CanReadCurrentAsync(actor, workspaceId, formId, token, allowOwn: true))
            return SurveyFeedbackService.NotFound<AqWorkspaceResponseDetail>();

        var row = detail.Response;
        var answers = detail.Answers.Select(answer => SurveyFeedbackService.ToAnswer(answer, canModerate: false)).ToArray();
        return Result<AqWorkspaceResponseDetail>.Success(new(
            row.Id, row.SubmittedAt, row.VersionId, row.VersionNo, "submitted", answers));
    }

    private static string? NormalizeFilter(string? input) => string.IsNullOrWhiteSpace(input) ? null : input.Trim();

    private async Task<bool> CanReadCurrentAsync(FeedbackActor actor, Guid workspaceId, Guid formId,
        CancellationToken token, bool allowOwn) =>
        await authorization.ReadActorAsync(token) == actor &&
        await CanReadAsync(actor, workspaceId, formId, token, allowOwn);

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
        if (!await CanReadCurrentAsync(actor, workspaceId, formId, token, allowOwn: true))
            return SurveyFeedbackService.NotFound<FeedbackPage<AqWorkspaceSurveyResponse>>();

        var next = rows.Count > pageSize
            ? cursors.Write(cursorScope, new FeedbackPagePosition(rows[pageSize - 1].SubmittedAt, rows[pageSize - 1].Id))
            : null;
        var items = rows.Take(pageSize).Select(row => new AqWorkspaceSurveyResponse(row.Id, row.SubmittedAt,
            row.Answers.Select(answer => SurveyFeedbackService.ToAnswer(answer, canModerate: false)).ToArray())).ToArray();
        return Result<FeedbackPage<AqWorkspaceSurveyResponse>>.Success(new(items, next));
    }

    public async Task<Result<AqWorkspaceSurveySummary>> ReadSummaryAsync(
        Guid formId, Guid versionId, DateTimeOffset? submittedFrom, DateTimeOffset? submittedBefore,
        bool exportAvailable, CancellationToken token, bool archivedHistory = false)
    {
        var scope = await RequireScopeAsync(formId, versionId, token, archivedHistory);
        if (!scope.IsSuccess)
            return Result<AqWorkspaceSurveySummary>.Failure(scope.ErrorDetail!);
        var (actor, workspaceId, publication, _) = scope.Value;

        if (submittedFrom >= submittedBefore)
            return SurveyFeedbackService.Invalid<AqWorkspaceSurveySummary>();
        var input = await results.ReadWorkspaceSummaryAsync(actor.TenantId, publication.Id, versionId,
            submittedFrom?.ToUniversalTime(), submittedBefore?.ToUniversalTime(), token);
        if (!await CanReadCurrentAsync(actor, workspaceId, formId, token, allowOwn: !archivedHistory))
            return SurveyFeedbackService.NotFound<AqWorkspaceSurveySummary>();
        if (archivedHistory)
        {
            var current = await RequireScopeAsync(formId, versionId, token, archivedHistory: true);
            if (!current.IsSuccess || current.Value.Actor != actor || current.Value.WorkspaceId != workspaceId ||
                current.Value.Publication.Id != publication.Id)
                return SurveyFeedbackService.NotFound<AqWorkspaceSurveySummary>();
        }
        var canExport = !archivedHistory && exportAvailable && await CanExportAsync(actor, workspaceId, formId, "aggregate", token);
        var summary = SurveyFeedbackAggregation.Summarize(input.Summary);
        return Result<AqWorkspaceSurveySummary>.Success(new(summary.Responses, summary.Questions, canExport, input.Trend));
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
        if (!await CanExportAsync(actor, workspaceId, formId, mode, token))
            return Result<AqWorkspaceSurveyExportSource>.Failure(new ApplicationErrorDetail(
                "CapabilityDenied", "The current scope does not permit this export."));

        return Result<AqWorkspaceSurveyExportSource>.Success(new(
            new WorkspaceSurveyExportScope(actor.TenantId, workspaceId, publication.Id, formId, versionId), publication, version));
    }

    private async Task<Result<(FeedbackActor Actor, Guid WorkspaceId, WorkspaceSurveyPublication Publication, FormVersion Version)>> RequireScopeAsync(
        Guid formId, Guid versionId, CancellationToken token, bool archivedHistory = false)
    {
        if (versionId == Guid.Empty)
        {
            return await authorization.ReadActorAsync(token) is null
                ? SurveyFeedbackService.AuthenticationRequired<(FeedbackActor, Guid, WorkspaceSurveyPublication, FormVersion)>()
                : SurveyFeedbackService.Invalid<(FeedbackActor, Guid, WorkspaceSurveyPublication, FormVersion)>();
        }

        var scope = await RequirePublicationScopeAsync(formId, token, archivedHistory);
        if (!scope.IsSuccess)
            return Result<(FeedbackActor, Guid, WorkspaceSurveyPublication, FormVersion)>.Failure(scope.ErrorDetail!);

        var (actor, workspaceId, publication) = scope.Value;
        var version = await forms.FindAsync<FormVersion>(item => item.Id == versionId && item.FormDefinitionId == formId, token);
        if (version is null)
            return SurveyFeedbackService.NotFound<(FeedbackActor, Guid, WorkspaceSurveyPublication, FormVersion)>();
        return Result<(FeedbackActor, Guid, WorkspaceSurveyPublication, FormVersion)>.Success((actor, workspaceId, publication, version));
    }

    private async Task<Result<(FeedbackActor Actor, Guid WorkspaceId, WorkspaceSurveyPublication Publication)>> RequirePublicationScopeAsync(
        Guid formId, CancellationToken token, bool archivedHistory = false)
    {
        var actor = await authorization.ReadActorAsync(token);
        if (actor is null)
            return SurveyFeedbackService.AuthenticationRequired<(FeedbackActor, Guid, WorkspaceSurveyPublication)>();

        var form = await forms.FindAsync<FormDefinition>(item => item.Id == formId &&
            item.Purpose == FormPurpose.Survey && item.DeletedAt == null &&
            (archivedHistory ? item.Status == FormStatus.Archived : item.Status != FormStatus.Archived), token);
        if (form?.WorkspaceId is not { } workspaceId || !await CanReadAsync(actor, workspaceId, formId, token, allowOwn: !archivedHistory) ||
            (archivedHistory && !await capabilities.HasActiveGrantAsync(actor.UserId, actor.TenantId, "survey.manage",
                CapabilityScopeType.Workspace, workspaceId, token)))
            return SurveyFeedbackService.NotFound<(FeedbackActor, Guid, WorkspaceSurveyPublication)>();

        var publication = await forms.FindAsync<WorkspaceSurveyPublication>(item => item.FormDefinitionId == formId, token);
        return publication is null
            ? SurveyFeedbackService.NotFound<(FeedbackActor, Guid, WorkspaceSurveyPublication)>()
            : Result<(FeedbackActor, Guid, WorkspaceSurveyPublication)>.Success((actor, workspaceId, publication));
    }

    private async Task<bool> CanReadAsync(FeedbackActor actor, Guid workspaceId, Guid formId,
        CancellationToken token, bool allowOwn) =>
        (await workspaces.CanViewWorkspace(actor.UserId, workspaceId, token) &&
            await capabilities.HasActiveGrantAsync(actor.UserId, actor.TenantId, "feedback.read.managed",
                CapabilityScopeType.Workspace, workspaceId, token) &&
            await surveyManagement.AllowsWorkspaceSurveyManagedAccessAsync(actor.UserId, workspaceId, formId, token)) ||
        (allowOwn && await surveyManagement.HasOwnFormAuthoringAsync(actor.UserId, workspaceId, formId, token));

    private async Task<bool> CanExportAsync(FeedbackActor actor, Guid workspaceId, Guid formId,
        string mode, CancellationToken token) =>
        (await capabilities.HasActiveGrantAsync(actor.UserId, actor.TenantId, "feedback.export." + mode,
            CapabilityScopeType.Workspace, workspaceId, token) &&
            await surveyManagement.AllowsWorkspaceSurveyManagedAccessAsync(actor.UserId, workspaceId, formId, token)) ||
        await surveyManagement.HasOwnFormAuthoringAsync(actor.UserId, workspaceId, formId, token);
}
