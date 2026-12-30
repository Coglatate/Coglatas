using System.Data;
using Coglatas.Application.SurveyFeedback;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Infrastructure.Persistence.SurveyFeedback;

public sealed class EfSurveyFeedbackRepository(AppDbContext dbContext) : ISurveyFeedbackRepository, IWorkspaceSurveyResultsRepository
{
    public Task<PresentationFeedbackScope?> GetScopeAsync(Guid tenantId, Guid presentationId,
        CancellationToken cancellationToken) =>
        Scopes(tenantId, presentationId).SingleOrDefaultAsync(cancellationToken);

    public Task<bool> IsInvitationEnabledAsync(Guid tenantId, Guid eventId, CancellationToken cancellationToken) =>
        dbContext.Set<FeedbackInvitationPolicy>().AsNoTracking().AnyAsync(policy => policy.TenantId == tenantId &&
            policy.EventId == eventId && policy.Enabled, cancellationToken);

    public Task<FeedbackEventScope?> GetEventScopeAsync(Guid tenantId, Guid eventId,
        CancellationToken cancellationToken) =>
        (from activityEvent in dbContext.Set<ActivityEvent>().AsNoTracking()
         join project in dbContext.Set<Project>().AsNoTracking() on activityEvent.ProjectId equals project.Id
         where activityEvent.Id == eventId && activityEvent.TenantId == tenantId && project.TenantId == tenantId &&
             !activityEvent.DeletedAt.HasValue && !project.DeletedAt.HasValue
         select new FeedbackEventScope(activityEvent.Id, project.Id, project.WorkspaceId))
        .SingleOrDefaultAsync(cancellationToken);

    public async Task<IReadOnlyList<PresentationFeedbackScope>> GetCandidateScopesAsync(Guid tenantId,
        CancellationToken cancellationToken) =>
        await Scopes(tenantId).ToListAsync(cancellationToken);

    public async Task<(bool Presenter, bool Reviewer)> GetAssignmentsAsync(Guid tenantId, Guid presentationId,
        Guid userId, CancellationToken cancellationToken)
    {
        var roles = await dbContext.Set<PresentationParticipant>().AsNoTracking()
            .Where(participant => participant.TenantId == tenantId && participant.PresentationId == presentationId &&
                participant.UserId == userId)
            .Select(participant => participant.Role)
            .ToListAsync(cancellationToken);
        return (roles.Contains(PresentationParticipantRole.Presenter), roles.Contains(PresentationParticipantRole.Reviewer));
    }

    public async Task<IReadOnlyList<Guid>> GetActiveGrantIssuersAsync(Guid tenantId, Guid presentationId,
        Guid userId, DateTimeOffset now, CancellationToken cancellationToken) =>
        await (from grant in dbContext.Set<FeedbackViewerGrant>().AsNoTracking()
               join policy in dbContext.Set<FeedbackInvitationPolicy>().AsNoTracking()
                   on grant.InvitationPolicyId equals policy.Id
               where grant.TenantId == tenantId && grant.PresentationId == presentationId &&
                   grant.RecipientUserId == userId && grant.Status == FeedbackViewerGrantStatus.Active &&
                   grant.ExpiresAtUtc > now && policy.TenantId == tenantId && policy.Enabled &&
                   policy.VersionNo == grant.InvitationPolicyVersion
               select grant.InviterUserId).ToListAsync(cancellationToken);

    public async Task<IReadOnlyList<SurveyFeedbackSnapshot>> ReadAsync(Guid tenantId, Guid presentationId,
        string? fieldKey, string visibility, FeedbackPagePosition? after, int take, string? versionRef,
        CancellationToken cancellationToken)
    {
        var submissions = Submissions(tenantId, presentationId, versionRef);
        var questions = Values(submissions, tenantId, fieldKey);
        if (visibility != "all")
        {
            questions = questions.Where(answer => answer.IsHidden == (visibility == "hidden"));
        }

        if (fieldKey is not null || visibility == "hidden")
        {
            submissions = submissions.Where(submission =>
                questions.Any(answer => answer.SubmissionId == submission.Id));
        }
        var responseRows = await ReadResponseRowsAsync(submissions, questions, after, take, cancellationToken);
        return responseRows.Select(row => new SurveyFeedbackSnapshot(row.Id, presentationId, row.SubmittedAt, row.Answers)).ToArray();
    }

    public Task<IReadOnlyList<WorkspaceSurveyResponseSnapshot>> ReadWorkspaceResponsesAsync(
        Guid tenantId, Guid publicationId, Guid versionId, FeedbackPagePosition? after, int take, CancellationToken token)
    {
        var submissions = WorkspaceSubmissions(tenantId, publicationId, versionId);
        return ReadResponseRowsAsync(submissions, Values(submissions, tenantId, null).Where(answer => !answer.IsHidden), after, take, token);
    }

    public async Task<WorkspaceResponseCatalogueSnapshot> ReadWorkspaceResponseCatalogueAsync(
        Guid tenantId, Guid publicationId, WorkspaceResponseCatalogueQuery query, FeedbackPagePosition? after,
        int take, CancellationToken token)
    {
        var submissions = WorkspaceSubmissions(tenantId, publicationId, versionId: null);
        await using var snapshot = dbContext.Database.IsNpgsql()
            ? await dbContext.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead, token)
            : null;
        var total = await submissions.LongCountAsync(token);

        if (query.VersionId is { } versionId)
            submissions = submissions.Where(row => row.FormVersionId == versionId);
        if (query.SubmittedFrom is { } submittedFrom)
            submissions = submissions.Where(row => row.SubmittedAtUtc >= submittedFrom);
        if (query.SubmittedBefore is { } submittedBefore)
            submissions = submissions.Where(row => row.SubmittedAtUtc < submittedBefore);

        var answers = Values(submissions, tenantId, query.QuestionKey).Where(answer => !answer.IsHidden);
        var searchesResponseId = Guid.TryParse(query.Search, out var responseId);
        if (searchesResponseId)
        {
            submissions = submissions.Where(row => row.Id == responseId);
        }
        else if (query.Search is not null)
        {
            var matchingAnswers = MatchingAnswerIds(tenantId, query.Search);
            answers = answers.Where(answer => answer.FieldType == SurveyFieldType.Text && matchingAnswers.Contains(answer.Id));
        }

        if (query.QuestionKey is not null || query.Search is not null && !searchesResponseId)
        {
            submissions = submissions.Where(row => answers.Any(answer => answer.SubmissionId == row.Id));
        }

        var matchingTotal = query is { VersionId: null, SubmittedFrom: null, SubmittedBefore: null, Search: null, QuestionKey: null }
            ? total
            : await submissions.LongCountAsync(token);

        if (after is not null)
        {
            submissions = query.Order == "oldest"
                ? submissions.Where(row => row.SubmittedAtUtc > after.SubmittedAt ||
                    row.SubmittedAtUtc == after.SubmittedAt && row.Id.CompareTo(after.Id) > 0)
                : submissions.Where(row => row.SubmittedAtUtc < after.SubmittedAt ||
                    row.SubmittedAtUtc == after.SubmittedAt && row.Id.CompareTo(after.Id) < 0);
        }

        var versions = dbContext.Set<FormVersion>().AsNoTracking().Where(version => version.TenantId == tenantId);
        var rows = from row in submissions
                   join version in versions on row.FormVersionId equals version.Id
                   select new { row.Id, row.SubmittedAtUtc, VersionId = version.Id, VersionNo = version.Number };
        var ordered = query.Order == "oldest"
            ? rows.OrderBy(row => row.SubmittedAtUtc).ThenBy(row => row.Id)
            : rows.OrderByDescending(row => row.SubmittedAtUtc).ThenByDescending(row => row.Id);
        var items = await ordered.Take(take)
            .Select(row => new WorkspaceResponseCatalogueRow(row.Id, row.SubmittedAtUtc, row.VersionId, row.VersionNo))
            .ToArrayAsync(token);
        if (snapshot is not null)
            await snapshot.CommitAsync(token);
        return new WorkspaceResponseCatalogueSnapshot(items, total, matchingTotal);
    }

    private IQueryable<Guid> MatchingAnswerIds(Guid tenantId, string search)
    {
        if (dbContext.Database.IsNpgsql())
        {
            // Use a literal substring over decoded JSON strings. User-supplied wildcard characters have no special meaning.
            return dbContext.Database.SqlQuery<Guid>($$"""
                SELECT "Id" AS "Value" FROM form_submission_values
                WHERE "TenantId" = {{tenantId}}
                  AND strpos(lower("ValueJson" #>> '{}'), lower({{search}})) > 0
                """);
        }

        var folded = search.ToLowerInvariant();
        return dbContext.Set<FormSubmissionValue>().AsNoTracking()
            .Where(value => value.TenantId == tenantId && value.ValueJson.ToLower().Contains(folded))
            .Select(value => value.Id);
    }

    public async Task<WorkspaceResponseDetailSnapshot?> ReadWorkspaceResponseDetailAsync(
        Guid tenantId, Guid publicationId, Guid responseId, CancellationToken token)
    {
        var submissions = WorkspaceSubmissions(tenantId, publicationId, versionId: null)
            .Where(row => row.Id == responseId);
        var versions = dbContext.Set<FormVersion>().AsNoTracking().Where(version => version.TenantId == tenantId);
        var header = await (from row in submissions
                            join version in versions on row.FormVersionId equals version.Id
                            select new WorkspaceResponseCatalogueRow(row.Id, row.SubmittedAtUtc, version.Id, version.Number))
            .SingleOrDefaultAsync(token);
        if (header is null)
            return null;

        var answers = await Values(submissions, tenantId, null).Where(answer => !answer.IsHidden)
            .OrderBy(answer => answer.SortOrder).ThenBy(answer => answer.FieldKey).ToArrayAsync(token);
        return new WorkspaceResponseDetailSnapshot(header, answers.Select(ToValue).ToArray());
    }

    private static async Task<IReadOnlyList<WorkspaceSurveyResponseSnapshot>> ReadResponseRowsAsync(
        IQueryable<FormSubmission> submissions, IQueryable<AnswerProjection> questions, FeedbackPagePosition? after,
        int take, CancellationToken cancellationToken)
    {
        if (after is not null)
        {
            submissions = submissions.Where(submission => submission.SubmittedAtUtc < after.SubmittedAt ||
                submission.SubmittedAtUtc == after.SubmittedAt && submission.Id.CompareTo(after.Id) < 0);
        }

        var rows = await submissions
            .OrderByDescending(submission => submission.SubmittedAtUtc)
            .ThenByDescending(submission => submission.Id)
            .Take(take)
            .Select(submission => new { submission.Id, submission.SubmittedAtUtc })
            .ToArrayAsync(cancellationToken);
        var submissionIds = rows.Select(row => row.Id).ToArray();
        var values = await questions.Where(answer => submissionIds.Contains(answer.SubmissionId))
            .OrderBy(answer => answer.SortOrder)
            .ThenBy(answer => answer.FieldKey)
            .ToListAsync(cancellationToken);

        var bySubmission = values.ToLookup(answer => answer.SubmissionId);
        return rows.Select(row => new WorkspaceSurveyResponseSnapshot(row.Id, row.SubmittedAtUtc,
            bySubmission[row.Id].Select(ToValue).ToArray())).ToArray();
    }

    public Task<FeedbackSummaryInput> ReadSummaryAsync(Guid tenantId, Guid presentationId, string? fieldKey,
        string? versionRef, CancellationToken cancellationToken, bool includeVersions = false, string? versionsAfter = null)
    {
        var submissions = Submissions(tenantId, presentationId, versionRef);
        var versionSource = includeVersions ? Submissions(tenantId, presentationId, null) : null;
        return ReadSummarySnapshotAsync(submissions, Values(submissions, tenantId, fieldKey), versionSource, tenantId, versionsAfter, cancellationToken);
    }

    public async Task<WorkspaceSurveySummaryInput> ReadWorkspaceSummaryAsync(
        Guid tenantId, Guid publicationId, Guid versionId, DateTimeOffset? from, DateTimeOffset? before, CancellationToken token)
    {
        var submissions = WorkspaceSubmissions(tenantId, publicationId, versionId);
        if (from is { } start)
            submissions = submissions.Where(submission => submission.SubmittedAtUtc >= start);
        if (before is { } end)
            submissions = submissions.Where(submission => submission.SubmittedAtUtc < end);
        var answers = Values(submissions, tenantId, null).Where(answer => !answer.IsHidden);

        await using var snapshot = dbContext.Database.IsNpgsql()
            ? await dbContext.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead, token)
            : null;
        var total = await submissions.LongCountAsync(token);
        var values = snapshot is null
            ? (await answers.ToListAsync(token)).Select(ToValue).ToArray()
            : await ReadSummaryValuesAsync(answers, token);
        // Npgsql translates DateTimeOffset.Date with an explicit UTC zone; the stored submission timestamps are UTC.
        var days = await submissions.GroupBy(submission => submission.SubmittedAtUtc.Date)
            .Select(group => new { DateUtc = group.Key, Responses = group.LongCount() })
            .OrderByDescending(day => day.DateUtc)
            .Take(90)
            .ToArrayAsync(token);
        if (snapshot is not null)
            await snapshot.CommitAsync(token);

        return new(new(total, values), days.Reverse()
            .Select(day => new WorkspaceSurveyDay(DateOnly.FromDateTime(day.DateUtc), day.Responses)).ToArray());
    }

    private async Task<FeedbackSummaryInput> ReadSummarySnapshotAsync(IQueryable<FormSubmission> submissions,
        IQueryable<AnswerProjection> query, IQueryable<FormSubmission>? versionSource, Guid tenantId, string? versionsAfter,
        CancellationToken cancellationToken)
    {
        // The count and question cells must describe the same admitted responses
        // even if a guest submit, void or visibility decision commits mid-read.
        await using var snapshot = dbContext.Database.IsNpgsql()
            ? await dbContext.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead, cancellationToken)
            : null;
        var total = await submissions.LongCountAsync(cancellationToken);
        var values = snapshot is null
            ? (await query.ToListAsync(cancellationToken)).Select(ToValue).ToArray()
            : await ReadSummaryValuesAsync(query, cancellationToken);
        var versions = versionSource is null ? null : await ReadSummaryVersionsAsync(versionSource, tenantId, versionsAfter, cancellationToken);
        if (snapshot is not null)
            await snapshot.CommitAsync(cancellationToken);

        return new FeedbackSummaryInput(total, values, versions);
    }

    private async Task<FeedbackSummaryVersions> ReadSummaryVersionsAsync(IQueryable<FormSubmission> submissions,
        Guid tenantId, string? versionsAfter, CancellationToken cancellationToken)
    {
        const int limit = 100;
        var candidates = dbContext.Set<PublishedSurveySchema>().AsNoTracking()
            .Where(schema => schema.TenantId == tenantId && submissions.Any(submission =>
                submission.SurveyTargetId == schema.SurveyTargetId && submission.PublishedSurveySchemaId == schema.Id))
            .GroupBy(schema => schema.VersionRef)
            .Select(group => new { VersionRef = group.Key, PublishedAtUtc = group.Max(schema => schema.PublishedAtUtc) });
        if (versionsAfter is not null)
        {
            var anchor = await candidates.SingleOrDefaultAsync(version => version.VersionRef == versionsAfter, cancellationToken);
            if (anchor is null)
                return new FeedbackSummaryVersions([], false);
            candidates = candidates.Where(version => version.PublishedAtUtc < anchor.PublishedAtUtc ||
                (version.PublishedAtUtc == anchor.PublishedAtUtc && string.Compare(version.VersionRef, anchor.VersionRef) > 0));
        }

        var versions = await candidates.OrderByDescending(version => version.PublishedAtUtc).ThenBy(version => version.VersionRef)
            .Take(limit + 1).Select(version => new FeedbackSummaryVersion(version.VersionRef, version.PublishedAtUtc))
            .ToArrayAsync(cancellationToken);
        return new FeedbackSummaryVersions(versions.Take(limit).ToArray(), versions.Length > limit);
    }

    private IQueryable<FormSubmission> WorkspaceSubmissions(Guid tenantId, Guid publicationId, Guid? versionId) =>
        dbContext.FormSubmissions.AsNoTracking().Where(submission => submission.TenantId == tenantId &&
            submission.WorkspaceSurveyPublicationId == publicationId &&
            (versionId == null || submission.FormVersionId == versionId) &&
            submission.Status == FormSubmissionStatus.Submitted);

    private static async Task<FeedbackValueSnapshot[]> ReadSummaryValuesAsync(
        IQueryable<AnswerProjection> query, CancellationToken cancellationToken)
    {
        // The summary only needs presence for text, date and Boolean answers.
        var cells = await (from answer in query
            let presenceOnly = answer.FieldType == SurveyFieldType.Text || answer.FieldType == SurveyFieldType.Date
                || answer.FieldType == SurveyFieldType.Boolean
            select new
            {
                answer.Id, answer.FieldKey, answer.FieldType, answer.CompatibilityRootFieldId,
                answer.IsHidden, answer.VisibilityVersionNo, answer.Label, answer.OptionsJson,
                ValueJson = presenceOnly ? null : answer.ValueJson,
                Present = presenceOnly && (answer.IsHidden || EF.Functions.JsonTypeof(answer.ValueJson) != "null"),
            }).ToArrayAsync(cancellationToken);

        return cells.Select(answer => new FeedbackValueSnapshot(answer.Id, answer.FieldKey, answer.FieldType.ToString(),
            answer.CompatibilityRootFieldId.ToString("D"), answer.ValueJson ?? (answer.Present ? "true" : "null"),
            answer.IsHidden, answer.VisibilityVersionNo, answer.Label, answer.OptionsJson)).ToArray();
    }

    private IQueryable<PresentationFeedbackScope> Scopes(Guid tenantId, Guid? presentationId = null) =>
        from presentation in dbContext.Set<Presentation>().AsNoTracking()
        join activityEvent in dbContext.Set<ActivityEvent>().AsNoTracking() on presentation.EventId equals activityEvent.Id
        join project in dbContext.Set<Project>().AsNoTracking() on presentation.ProjectId equals project.Id
        where presentation.TenantId == tenantId && activityEvent.TenantId == tenantId && project.TenantId == tenantId &&
            (!presentationId.HasValue || presentation.Id == presentationId) && !activityEvent.DeletedAt.HasValue && !project.DeletedAt.HasValue && activityEvent.ProjectId == project.Id
        select new PresentationFeedbackScope(tenantId, presentation.Id, presentation.EventId, presentation.ProjectId,
            project.WorkspaceId, presentation.Title, presentation.StartsAtUtc, presentation.EndsAtUtc, presentation.Venue,
            dbContext.Set<EventFeedbackSettings>().Any(settings => settings.TenantId == tenantId &&
                settings.EventId == presentation.EventId && settings.ResultsStopped) ||
            dbContext.Set<PresentationFeedbackSettings>().Any(settings => settings.TenantId == tenantId &&
                settings.PresentationId == presentation.Id && settings.ResultsStopped));

    internal static IQueryable<SurveyTarget> ReadableTargets(AppDbContext context, Guid tenantId) =>
        context.Set<SurveyTarget>().AsNoTracking().Where(target => target.TenantId == tenantId && !target.ResultsStopped &&
            !context.Set<EventFeedbackSettings>().Any(settings => settings.TenantId == tenantId &&
                settings.EventId == target.EventId && settings.ResultsStopped) &&
            !context.Set<PresentationFeedbackSettings>().Any(settings => settings.TenantId == tenantId &&
                settings.PresentationId == target.PresentationId && settings.ResultsStopped));

    private IQueryable<FormSubmission> Submissions(Guid tenantId, Guid presentationId, string? versionRef)
    {
        var submissions =
            from submission in dbContext.Set<FormSubmission>().AsNoTracking()
            join target in ReadableTargets(dbContext, tenantId) on submission.SurveyTargetId equals target.Id
            where submission.TenantId == tenantId && target.PresentationId == presentationId &&
                submission.Status == FormSubmissionStatus.Submitted
            select submission;

        return versionRef is null ? submissions : submissions.Where(submission =>
            dbContext.Set<PublishedSurveySchema>().Any(schema =>
                schema.TenantId == tenantId && schema.SurveyTargetId == submission.SurveyTargetId &&
                schema.Id == submission.PublishedSurveySchemaId && schema.VersionRef == versionRef));
    }

    private IQueryable<AnswerProjection> Values(IQueryable<FormSubmission> submissions, Guid tenantId, string? fieldKey) =>
        from submission in submissions
        join answer in dbContext.Set<FormSubmissionValue>().AsNoTracking()
            on submission.Id equals answer.FormSubmissionId
        join field in dbContext.Set<FormFieldDefinition>().AsNoTracking() on answer.FormFieldDefinitionId equals field.Id
        join visibility in dbContext.Set<AnswerVisibilityDecision>().AsNoTracking().Where(item => item.TenantId == tenantId)
            on answer.Id equals visibility.FormSubmissionValueId into decisions
        from decision in decisions.DefaultIfEmpty()
        where answer.TenantId == tenantId && field.TenantId == tenantId &&
            (fieldKey == null || field.FieldKey == fieldKey)
        let hidden = decision != null && decision.IsHidden
        select new AnswerProjection
        {
            Id = answer.Id,
            SubmissionId = submission.Id,
            CompatibilityRootFieldId = field.CompatibilityRootFieldId ?? field.Id,
            FieldKey = field.FieldKey,
            Label = field.Label,
            OptionsJson = field.OptionsJson,
            FieldType = field.FieldType,
            ValueJson = hidden ? "true" : answer.ValueJson,
            SortOrder = field.SortOrder,
            IsHidden = hidden,
            VisibilityVersionNo = decision == null ? 1 : decision.VersionNo
        };

    private static FeedbackValueSnapshot ToValue(AnswerProjection answer) =>
        new(answer.Id, answer.FieldKey, answer.FieldType.ToString(), answer.CompatibilityRootFieldId.ToString("D"), answer.ValueJson, answer.IsHidden, answer.VisibilityVersionNo, Label: answer.Label, OptionsJson: answer.OptionsJson);

    private sealed class AnswerProjection
    {
        public Guid Id { get; init; }
        public Guid SubmissionId { get; init; }
        public Guid CompatibilityRootFieldId { get; init; }
        public required string FieldKey { get; init; }
        public required string Label { get; init; }
        public required string OptionsJson { get; init; }
        public SurveyFieldType FieldType { get; init; }
        public required string ValueJson { get; init; }
        public int SortOrder { get; init; }
        public bool IsHidden { get; init; }
        public long VisibilityVersionNo { get; init; }
    }
}
