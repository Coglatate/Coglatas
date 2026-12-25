using System.Data;
using Coglatas.Application.Common;
using Coglatas.Application.SurveyFeedback;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Persistence.Configurations;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Infrastructure.Persistence.SurveyFeedback;

public sealed class EfFeedbackCsvRepository(AppDbContext dbContext) : IFeedbackCsvRepository
{
    public async Task<T> ReadCurrentAuthorizationAsync<T>(Func<CancellationToken, Task<T>> read,
        CancellationToken cancellationToken)
    {
        var previousTracking = dbContext.ChangeTracker.QueryTrackingBehavior;
        try
        {
            dbContext.ChangeTracker.QueryTrackingBehavior = QueryTrackingBehavior.NoTracking;
            return await read(cancellationToken);
        }
        finally
        {
            dbContext.ChangeTracker.QueryTrackingBehavior = previousTracking;
        }
    }

    public async Task<IReadOnlyList<FeedbackCsvHistoryRow>> ReadWorkspaceHistoryAsync(WorkspaceSurveyExportScope scope,
        Guid requesterId, IReadOnlyList<string> modes, int take, CancellationToken cancellationToken)
    {
        if (dbContext.ActiveTenantId != scope.TenantId || requesterId == Guid.Empty)
            return [];

        return await dbContext.Set<SurveyFeedbackExportRequest>().AsNoTracking()
            .Where(item => item.TenantId == scope.TenantId && item.RequesterId == requesterId &&
                item.PresentationId == null && item.WorkspaceSurveyPublicationId == scope.PublicationId &&
                item.FormDefinitionId == scope.FormId && item.FormVersionId == scope.VersionId &&
                modes.Contains(item.Mode) && EF.Property<int?>(item, FeedbackExportExecutionColumns.StateColumn) != null)
            .OrderByDescending(item => item.CreatedAt).ThenByDescending(item => item.Id)
            .Take(Math.Clamp(take, 1, 21))
            .Select(item => new FeedbackCsvHistoryRow(item.Id, item.Mode, item.CreatedAt, item.ExpiresAtUtc,
                (SurveyFeedbackExportExecutionState)EF.Property<int?>(item, FeedbackExportExecutionColumns.StateColumn)!.Value,
                EF.Property<int?>(item, FeedbackExportExecutionColumns.AttemptColumn)!.Value))
            .ToArrayAsync(cancellationToken);
    }

    public Task<SurveyFeedbackExportRequest?> FindRequestAsync(
        Guid tenantId, Guid requesterId, Guid requestId, CancellationToken cancellationToken) =>
        dbContext.Set<SurveyFeedbackExportRequest>().AsNoTracking().SingleOrDefaultAsync(
            item => item.TenantId == tenantId && item.RequesterId == requesterId && item.Id == requestId,
            cancellationToken);

    public Task<bool> IsLegacyRequestAsync(
        Guid tenantId, Guid requesterId, Guid requestId, CancellationToken cancellationToken) =>
        dbContext.ActiveTenantId == tenantId
            ? dbContext.Set<SurveyFeedbackExportRequest>().AnyAsync(
                item => item.TenantId == tenantId && item.RequesterId == requesterId && item.Id == requestId &&
                    EF.Property<int?>(item, FeedbackExportExecutionColumns.StateColumn) == null,
                cancellationToken)
            : Task.FromResult(false);

    public Task<SurveyFeedbackExportGrant?> FindGrantAsync(
        Guid tenantId, Guid requesterId, Guid exportRequestId, Guid grantId, CancellationToken cancellationToken) =>
        dbContext.Set<SurveyFeedbackExportGrant>().AsNoTracking().SingleOrDefaultAsync(
            item => item.TenantId == tenantId && item.RecipientUserId == requesterId &&
                item.ExportRequestId == exportRequestId && item.Id == grantId, cancellationToken);

    public void AddRequest(SurveyFeedbackExportRequest request) => dbContext.Set<SurveyFeedbackExportRequest>().Add(request);

    public void AddGrant(SurveyFeedbackExportGrant grant) => dbContext.Set<SurveyFeedbackExportGrant>().Add(grant);

    public async Task<Result<FeedbackCsvSnapshot>> ReadVisibleAsync(
        PresentationFeedbackScope scope, int maximum, CancellationToken cancellationToken, string? versionRef = null)
    {
        var legalScope = LegalScope(scope);
        var settings = await legalScope.SingleOrDefaultAsync(cancellationToken);
        if (settings is null)
            return Result<FeedbackCsvSnapshot>.Failure(new ApplicationErrorDetail("NotFound", "The requested resource was not found."));

        var targets = dbContext.Set<SurveyTarget>().AsNoTracking().Where(target =>
            target.TenantId == scope.TenantId && target.EventId == scope.EventId &&
            target.PresentationId == scope.Id && legalScope.Any());
        var publishedSchemas = dbContext.Set<PublishedSurveySchema>().AsNoTracking().Where(schema =>
            schema.TenantId == scope.TenantId && schema.VersionRef == versionRef);
        if (versionRef is not null)
            targets = targets.Where(target => publishedSchemas.Any(schema => schema.SurveyTargetId == target.Id));

        var targetVersions = await targets.OrderBy(item => item.Id)
            .Select(item => new FeedbackCsvTarget(item.Id, item.VersionNo, item.ResultsStopped))
            .Take(maximum + 1).ToArrayAsync(cancellationToken);
        if (targetVersions.Length > maximum)
            return TooLarge();

        var submissions =
            from submission in dbContext.Set<FormSubmission>().AsNoTracking()
            join target in targets on submission.SurveyTargetId equals target.Id
            where submission.TenantId == scope.TenantId && !target.ResultsStopped &&
                submission.Status == FormSubmissionStatus.Submitted
            select submission;
        if (versionRef is not null)
        {
            if (targetVersions.Length == 0)
                return Result<FeedbackCsvSnapshot>.Failure(new ApplicationErrorDetail("NotFound", "The requested publication was not found."));
            submissions = submissions.Where(submission => publishedSchemas.Any(schema =>
                schema.SurveyTargetId == submission.SurveyTargetId && schema.Id == submission.PublishedSurveySchemaId));
        }
        Task<FeedbackCsvSubmission[]> ReadSubmissionVersionsAsync() => submissions.OrderBy(item => item.Id)
            .Select(item => new FeedbackCsvSubmission(item.Id, item.SubmittedAtUtc, item.VersionNo))
            .Take(maximum + 1).ToArrayAsync(cancellationToken);
        var submissionVersions = await ReadSubmissionVersionsAsync();
        if (submissionVersions.Length > maximum)
            return TooLarge();

        var values = await VisibleAnswers(submissions, scope.TenantId).Take(maximum + 1).ToArrayAsync(cancellationToken);
        if (values.Length > maximum)
            return TooLarge();

        var currentSettings = await legalScope.SingleOrDefaultAsync(cancellationToken);
        var currentTargetVersions = await targets.OrderBy(item => item.Id)
            .Select(item => new FeedbackCsvTarget(item.Id, item.VersionNo, item.ResultsStopped))
            .Take(maximum + 1).ToArrayAsync(cancellationToken);
        var currentSubmissionVersions = await ReadSubmissionVersionsAsync();
        var submissionIds = submissionVersions.Select(item => item.Id).ToHashSet();
        if (currentSettings != settings || !currentTargetVersions.SequenceEqual(targetVersions) ||
            !currentSubmissionVersions.SequenceEqual(submissionVersions) ||
            values.Any(item => !submissionIds.Contains(item.SubmissionId)))
        {
            return Result<FeedbackCsvSnapshot>.Failure(new ApplicationErrorDetail(
                "ConcurrentModification", "The presentation changed during export preparation."));
        }

        return Result<FeedbackCsvSnapshot>.Success(new FeedbackCsvSnapshot(
            settings.PresentationVersion, settings.EventVersion, settings.PresentationSettingsVersion,
            targetVersions, submissionVersions, values));
    }

    public async Task<Result<FeedbackCsvSnapshot>> ReadWorkspaceVisibleAsync(
        WorkspaceSurveyExportScope scope, int maximum, CancellationToken cancellationToken)
    {
        await using var snapshot = dbContext.Database.CurrentTransaction is null
            ? await dbContext.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead, cancellationToken)
            : null;
        var exists = await (from publication in dbContext.WorkspaceSurveyPublications.AsNoTracking()
                            join form in dbContext.FormDefinitions.AsNoTracking() on publication.FormDefinitionId equals form.Id
                            join workspace in dbContext.Workspaces.AsNoTracking() on form.WorkspaceId equals workspace.Id
                            join version in dbContext.FormVersions.AsNoTracking() on form.Id equals version.FormDefinitionId
                            where publication.Id == scope.PublicationId && publication.TenantId == scope.TenantId &&
                                form.Id == scope.FormId && form.TenantId == scope.TenantId && form.DeletedAt == null &&
                                form.Status != FormStatus.Archived && form.Purpose == FormPurpose.Survey &&
                                workspace.Id == scope.WorkspaceId && workspace.TenantId == scope.TenantId &&
                                workspace.DeletedAt == null && workspace.Status == WorkspaceStatus.Active &&
                                version.Id == scope.VersionId && version.TenantId == scope.TenantId
                            select version.Id).AnyAsync(cancellationToken);
        if (!exists)
            return Result<FeedbackCsvSnapshot>.Failure(new ApplicationErrorDetail("NotFound", "The requested resource was not found."));

        var submissions = dbContext.FormSubmissions.AsNoTracking().Where(item =>
            item.TenantId == scope.TenantId && item.WorkspaceSurveyPublicationId == scope.PublicationId &&
            item.FormVersionId == scope.VersionId && item.Status == FormSubmissionStatus.Submitted);
        var submissionVersions = await submissions.OrderBy(item => item.Id)
            .Select(item => new FeedbackCsvSubmission(item.Id, item.SubmittedAtUtc, item.VersionNo))
            .Take(maximum + 1).ToArrayAsync(cancellationToken);
        if (submissionVersions.Length > maximum)
            return TooLarge();
        var answers = await VisibleAnswers(submissions, scope.TenantId).Take(maximum + 1).ToArrayAsync(cancellationToken);
        if (answers.Length > maximum)
            return TooLarge();
        if (snapshot is not null)
            await snapshot.CommitAsync(cancellationToken);
        return Result<FeedbackCsvSnapshot>.Success(new FeedbackCsvSnapshot(0, 0, 0, [], submissionVersions, answers)
        {
            WorkspaceSurvey = scope
        });
    }

    private IQueryable<FeedbackCsvAnswer> VisibleAnswers(IQueryable<FormSubmission> submissions, Guid tenantId) =>
        from submission in submissions
        join answer in dbContext.Set<FormSubmissionValue>().AsNoTracking() on submission.Id equals answer.FormSubmissionId
        join field in dbContext.Set<FormFieldDefinition>().AsNoTracking() on answer.FormFieldDefinitionId equals field.Id
        join decision in dbContext.Set<AnswerVisibilityDecision>().AsNoTracking().Where(item => item.TenantId == tenantId)
            on answer.Id equals decision.FormSubmissionValueId into decisions
        from visibility in decisions.DefaultIfEmpty()
        where answer.TenantId == tenantId && field.TenantId == tenantId && (visibility == null || !visibility.IsHidden)
        orderby submission.SubmittedAtUtc, submission.Id, field.SortOrder, answer.Id
        select new FeedbackCsvAnswer(answer.Id, submission.Id, field.Id, field.FieldKey, field.Label, field.FieldType,
            field.OptionsJson, answer.ValueJson, visibility == null ? 1 : visibility.VersionNo, false, field.CompatibilityRootFieldId);

    private IQueryable<SettingsVersions> LegalScope(PresentationFeedbackScope scope) =>
        from presentation in dbContext.Set<Presentation>().AsNoTracking()
        join activityEvent in dbContext.Set<ActivityEvent>().AsNoTracking() on presentation.EventId equals activityEvent.Id
        join project in dbContext.Set<Project>().AsNoTracking() on presentation.ProjectId equals project.Id
        where presentation.TenantId == scope.TenantId && presentation.Id == scope.Id &&
            activityEvent.TenantId == scope.TenantId && activityEvent.Id == scope.EventId &&
            project.TenantId == scope.TenantId && project.Id == scope.ProjectId && project.WorkspaceId == scope.WorkspaceId &&
            !activityEvent.DeletedAt.HasValue && !project.DeletedAt.HasValue && activityEvent.ProjectId == project.Id
        where !dbContext.Set<EventFeedbackSettings>().Any(settings =>
                settings.TenantId == scope.TenantId && settings.EventId == activityEvent.Id && settings.ResultsStopped) &&
            !dbContext.Set<PresentationFeedbackSettings>().Any(settings =>
                settings.TenantId == scope.TenantId && settings.PresentationId == presentation.Id && settings.ResultsStopped)
        select new SettingsVersions(presentation.VersionNo,
            dbContext.Set<EventFeedbackSettings>()
                .Where(settings => settings.TenantId == scope.TenantId && settings.EventId == activityEvent.Id)
                .Select(settings => settings.VersionNo).FirstOrDefault(),
            dbContext.Set<PresentationFeedbackSettings>()
                .Where(settings => settings.TenantId == scope.TenantId && settings.PresentationId == presentation.Id)
                .Select(settings => settings.VersionNo).FirstOrDefault());

    private static Result<FeedbackCsvSnapshot> TooLarge() => Result<FeedbackCsvSnapshot>.Failure(
        new ApplicationErrorDetail("ExportTooLarge", "The export exceeds the supported bounds."));

    private sealed record SettingsVersions(long PresentationVersion, long EventVersion, long PresentationSettingsVersion);
}
