using System.Data;
using System.Linq.Expressions;
using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Common;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace Coglatas.Infrastructure.Persistence;

public sealed class AqSurveyManagementRepository(AppDbContext db, ICurrentTenant currentTenant) : IAqSurveyManagementStore
{
    private bool _writing;

    public Task<bool> HasVisibleFormAsync(Guid formId, Expression<Func<FormDefinition, bool>> visibility,
        CancellationToken cancellationToken) =>
        Rows<FormDefinition>().Where(visibility).AnyAsync(row => row.Id == formId, cancellationToken);

    public Task<bool> HasRestrictedSurveyLinkAsync(Guid tenantId, Guid actor, Guid eventId, Guid? presentationId,
        bool teacher, bool administrator, CancellationToken cancellationToken) =>
        RestrictedSurveyLinks(tenantId, actor, eventId, presentationId, teacher, administrator).AnyAsync(cancellationToken);

    private IQueryable<SurveyTarget> RestrictedSurveyLinks(Guid tenantId, Guid actor, Guid eventId,
        Guid? presentationId, bool teacher, bool administrator) =>
        from target in Rows<SurveyTarget>()
        join form in Rows<FormDefinition>() on target.FormDefinitionId equals form.Id
        where target.TenantId == tenantId && form.TenantId == tenantId && target.EventId == eventId &&
            (presentationId == null || target.PresentationId == presentationId) &&
            form.WorkspaceId != null && form.GroupId == null && form.ProjectId == null &&
            form.Purpose == FormPurpose.Survey && form.CreatedByUserId != actor &&
            (form.WorkspaceTeachersExcluded || form.WorkspaceAdministratorsExcluded) &&
            (!teacher || form.WorkspaceTeachersExcluded) &&
            (!administrator || form.WorkspaceAdministratorsExcluded)
        select target;

    public async Task<IReadOnlyList<Guid>> ReadLinkedPresentationIdsAsync(Guid formId, CancellationToken cancellationToken) =>
        await Rows<SurveyTarget>().Where(row => row.FormDefinitionId == formId)
            .Select(row => row.PresentationId).Distinct().ToArrayAsync(cancellationToken);

    public async Task<IReadOnlyList<Guid>> ReadVisibleTargetIdsAsync(Guid eventId, Guid[] targetIds,
        Expression<Func<FormDefinition, bool>> visibility, CancellationToken cancellationToken)
    {
        var forms = Rows<FormDefinition>().Where(visibility);
        return await Rows<SurveyTarget>().Where(row => row.EventId == eventId && Enumerable.Contains(targetIds, row.Id) &&
            forms.Any(form => form.Id == row.FormDefinitionId)).Select(row => row.Id).ToArrayAsync(cancellationToken);
    }

    public Task<IReadOnlyList<SurveyCampaign>> PageVisibleCampaignsAsync(Guid eventId,
        Expression<Func<FormDefinition, bool>> visibility, Guid? after, int take, CancellationToken cancellationToken)
    {
        var forms = Rows<FormDefinition>().Where(visibility);
        return PageRowsAsync(Rows<SurveyCampaign>().Where(row => row.EventId == eventId &&
            forms.Any(form => form.Id == row.FormDefinitionId)), after, take, cancellationToken);
    }

    public Task<T?> FindAsync<T>(Expression<Func<T, bool>> predicate, CancellationToken cancellationToken)
        where T : Entity, ITenantEntity =>
        Rows<T>().SingleOrDefaultAsync(predicate, cancellationToken);

    public Task<IReadOnlyList<T>> PageAsync<T>(
        Expression<Func<T, bool>> predicate, Guid? after, int take, CancellationToken cancellationToken)
        where T : Entity, ITenantEntity =>
        PageRowsAsync(Rows<T>().Where(predicate), after, take, cancellationToken);

    public Task<IReadOnlyList<SurveyTemplate>> PageTemplatesByTitleAsync(
        Expression<Func<SurveyTemplate, bool>> predicate, Guid? after, int take, bool descending,
        CancellationToken cancellationToken) =>
        PageRowsByTitleAsync(Rows<SurveyTemplate>().Where(predicate), nameof(SurveyTemplate.Title), after, take, descending,
            cancellationToken);

    public async Task<IReadOnlyList<Presentation>> PagePresentationsByStartAsync(
        Expression<Func<Presentation, bool>> predicate, Guid? after, int take, CancellationToken cancellationToken)
    {
        var rows = Rows<Presentation>().Where(predicate);
        if (after is { } id)
        {
            var anchor = rows.Where(row => row.Id == id);
            rows = from presentation in rows
                   from position in anchor
                   where presentation.StartsAtUtc > position.StartsAtUtc ||
                       (presentation.StartsAtUtc == position.StartsAtUtc && presentation.Id.CompareTo(position.Id) > 0)
                   select presentation;
        }

        return await rows.OrderBy(row => row.StartsAtUtc).ThenBy(row => row.Id).Take(take).ToListAsync(cancellationToken);
    }

    public async Task<IReadOnlyList<FormDefinition>> PageWorkspaceFormsAsync(
        Expression<Func<FormDefinition, bool>> predicate, Guid? after, int take, string? sort, string? reception,
        DateTimeOffset now, CancellationToken cancellationToken)
    {
        var forms = Rows<FormDefinition>().Where(predicate);
        if (reception is not null)
        {
            var codes = Rows<SurveyPublicCode>().Where(code => code.RevokedAtUtc == null);
            var publications = Rows<WorkspaceSurveyPublication>()
                .Select(publication => new
                {
                    publication.FormDefinitionId,
                    Reception = !codes.Any(code => code.WorkspaceSurveyPublicationId == publication.Id) ? "awaitingLink"
                        : !publication.IsReceptionOpen ? "manualStop"
                        : now < publication.ReceptionOpensAtUtc ? "notStarted"
                        : now >= publication.ReceptionClosesAtUtc ? "windowExpired"
                        : "open"
                });
            forms = forms.Where(form => publications.Any(row => row.FormDefinitionId == form.Id && row.Reception == reception));
        }

        return sort switch
        {
            "title-asc" or "title-desc" => await PageRowsByTitleAsync(forms, nameof(FormDefinition.Title), after, take,
                sort == "title-desc", cancellationToken),
            "recently-edited" => await PageWorkspaceFormsByLastEditAsync(forms, after, take, cancellationToken),
            _ => await PageRowsAsync(forms, after, take, cancellationToken)
        };
    }

    private static async Task<IReadOnlyList<T>> PageRowsByTitleAsync<T>(
        IQueryable<T> source, string titleProperty, Guid? after, int take, bool descending,
        CancellationToken cancellationToken) where T : Entity
    {
        var rows = source.Select(entity => new { Entity = entity, SortTitle = EF.Property<string>(entity, titleProperty).ToUpper() });
        if (after is { } id)
        {
            var anchor = rows.Where(row => row.Entity.Id == id);
            rows = rows.SelectMany(_ => anchor, (row, position) => new { Row = row, Position = position })
                .Where(pair => (descending
                        ? string.Compare(pair.Row.SortTitle, pair.Position.SortTitle) < 0
                        : string.Compare(pair.Row.SortTitle, pair.Position.SortTitle) > 0)
                    || (pair.Row.SortTitle == pair.Position.SortTitle && pair.Row.Entity.Id.CompareTo(pair.Position.Entity.Id) > 0))
                .Select(pair => pair.Row);
        }

        var ordered = descending
            ? rows.OrderByDescending(row => row.SortTitle)
            : rows.OrderBy(row => row.SortTitle);
        return await ordered.ThenBy(row => row.Entity.Id).Take(take).Select(row => row.Entity).ToListAsync(cancellationToken);
    }

    private async Task<IReadOnlyList<FormDefinition>> PageWorkspaceFormsByLastEditAsync(
        IQueryable<FormDefinition> forms, Guid? after, int take, CancellationToken cancellationToken)
    {
        var edits = WorkspaceFormEditAuditRows();
        var rows = forms.Select(form => new
        {
            Form = form,
            LastEdit = edits.Where(edit => edit.EntityId == form.Id)
                .Max(edit => (DateTimeOffset?)edit.CreatedAt) ?? DateTimeOffset.MinValue,
        });
        if (after is { } id)
        {
            var anchor = rows.Where(row => row.Form.Id == id);
            rows = from row in rows
                   from position in anchor
                   where row.LastEdit < position.LastEdit ||
                       (row.LastEdit == position.LastEdit && row.Form.Id.CompareTo(position.Form.Id) > 0)
                   select row;
        }

        return await rows.OrderByDescending(row => row.LastEdit).ThenBy(row => row.Form.Id)
            .Take(take).Select(row => row.Form).ToListAsync(cancellationToken);
    }

    public async Task<IReadOnlyDictionary<Guid, DateTimeOffset>> ReadWorkspaceFormLastEditsAsync(
        Guid[] formIds, CancellationToken cancellationToken) =>
        await WorkspaceFormEditAuditRows()
            .Where(edit => edit.EntityId != null && Enumerable.Contains(formIds, edit.EntityId.Value))
            .GroupBy(edit => edit.EntityId!.Value)
            .Select(group => new { FormId = group.Key, LastEdit = group.Max(edit => edit.CreatedAt) })
            .ToDictionaryAsync(row => row.FormId, row => row.LastEdit, cancellationToken);

    private IQueryable<AuditLog> WorkspaceFormEditAuditRows() =>
        Rows<AuditLog>().Where(edit => edit.EntityType == "AqSurveyManagement" &&
            (edit.Action == "aq.form.draft.save" || edit.Action == "aq.form.draft.restore" ||
             edit.Action == "aq.form.draft.archive" || edit.Action == "aq.form.metadata.update" ||
             edit.Action == "aq.form.archive" || edit.Action == "aq.form.restore"));

    public async Task<IReadOnlyList<AqWorkspaceCataloguePublication>> ReadWorkspacePublicationStatesAsync(
        Guid[] formIds, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var codes = Rows<SurveyPublicCode>().Where(code => code.RevokedAtUtc == null);
        var rows = await Rows<WorkspaceSurveyPublication>().Where(row => Enumerable.Contains(formIds, row.FormDefinitionId))
            .Select(row => new
            {
                Publication = row,
                HasActivePublicCode = codes.Any(code => code.WorkspaceSurveyPublicationId == row.Id),
            })
            .ToArrayAsync(cancellationToken);
        return rows.Select(row => new AqWorkspaceCataloguePublication(row.Publication.FormDefinitionId,
            row.HasActivePublicCode, row.Publication.ReceptionAt(now))).ToArray();
    }

    public async Task<IReadOnlyDictionary<Guid, long>> ReadWorkspaceSubmittedResponseCountsAsync(
        Guid workspaceId, Guid[] formIds, CancellationToken cancellationToken)
    {
        var scopedForms = Rows<FormDefinition>().Where(form => form.WorkspaceId == workspaceId &&
            form.DeletedAt == null && Enumerable.Contains(formIds, form.Id));
        var publications = Rows<WorkspaceSurveyPublication>().Where(publication =>
            scopedForms.Any(form => form.Id == publication.FormDefinitionId));
        var submitted = Rows<FormSubmission>().Where(submission => submission.Status == FormSubmissionStatus.Submitted);
        var counts = from publication in publications
                     join submission in submitted on publication.Id equals submission.WorkspaceSurveyPublicationId
                     group submission by publication.FormDefinitionId into responses
                     select new { FormId = responses.Key, Count = responses.LongCount() };
        return await counts.ToDictionaryAsync(row => row.FormId, row => row.Count, cancellationToken);
    }

    public async Task<IReadOnlyList<AuditLog>> PageFormHistoryAsync(Guid formId, string[] formActions,
        string[] publicationActions, Guid? after, int take, CancellationToken cancellationToken)
    {
        var versions = Rows<FormVersion>().Where(version => version.FormDefinitionId == formId);
        var rows = Rows<AuditLog>().Where(entry => entry.EntityType == "AqSurveyManagement" &&
            ((entry.EntityId == formId && Enumerable.Contains(formActions, entry.Action)) ||
                (Enumerable.Contains(publicationActions, entry.Action) &&
                    versions.Any(version => version.Id == entry.EntityId && version.TenantId == entry.TenantId))));
        return await PageAuditRows(rows, after, take).ToListAsync(cancellationToken);
    }

    public async Task<IReadOnlyList<AqEventHistoryAudit>> PageEventManagementHistoryAsync(Guid eventId, AqEventHistoryActions actions,
        Expression<Func<FormDefinition, bool>> formVisibility, Guid? after, int take, CancellationToken cancellationToken)
    {
        var forms = Rows<FormDefinition>().Where(formVisibility);
        var presentations = Rows<Presentation>().Where(row => row.EventId == eventId);
        var campaigns = Rows<SurveyCampaign>().Where(row => row.EventId == eventId &&
            forms.Any(form => form.Id == row.FormDefinitionId));
        var targets = Rows<SurveyTarget>().Where(row => row.EventId == eventId &&
            forms.Any(form => form.Id == row.FormDefinitionId));
        var feedbackPresentations = presentations.Where(presentation => !Rows<SurveyTarget>().Any(target =>
            target.EventId == eventId && target.PresentationId == presentation.Id &&
            !forms.Any(form => form.Id == target.FormDefinitionId)));
        var invitations = Rows<FeedbackViewerGrant>().Where(row => feedbackPresentations.Any(presentation => presentation.Id == row.PresentationId));
        var reports = Rows<FeedbackReportCase>().Where(row => feedbackPresentations.Any(presentation => presentation.Id == row.PresentationId));
        var submissions = from submission in Rows<FormSubmission>()
                          join target in targets on submission.SurveyTargetId equals target.Id
                          select new { submission.Id, target.PresentationId };
        var visibility = from decision in Rows<AnswerVisibilityDecision>()
                         join answer in Rows<FormSubmissionValue>() on decision.FormSubmissionValueId equals answer.Id
                         join submission in submissions on answer.FormSubmissionId equals submission.Id
                         select new { decision.Id, submission.PresentationId };
        var requests = Rows<SurveyFeedbackExportRequest>().Where(request =>
            ((actions.AggregateExport && request.Mode == "aggregate") || (actions.DetailExport && request.Mode == "detail")) &&
            feedbackPresentations.Any(presentation => presentation.Id == request.PresentationId));
        var audits = Rows<AuditLog>();
        var delivery = audits.Where(row => row.EntityType == "SurveyFeedbackCsv" &&
            (row.Action == "SurveyFeedbackCsvDeliveryAuthorized" || row.Action == "SurveyFeedbackJsonDeliveryAuthorized" ||
             row.Action == "SurveyFeedbackXlsxDeliveryAuthorized" || row.Action == "SurveyFeedbackPdfDeliveryAuthorized"));

        var requestAudits = from row in audits
                            where row.EntityType == "SurveyFeedbackCsv" &&
                                (row.Action == "SurveyFeedbackCsvRequested" || row.Action == IFeedbackExportEnrollment.AuditAction ||
                                 row.Action == IFeedbackExportStoredMutationBoundary.CancellationAuditAction)
                            join request in requests on row.EntityId equals request.Id
                            select new { AuditId = row.Id, request.PresentationId };
        var legacyGrantAudits = from row in delivery.Concat(audits.Where(row => row.EntityType == "SurveyFeedbackCsv" &&
                                    row.Action == "SurveyFeedbackCsvGrantIssued"))
                                join grant in Rows<SurveyFeedbackExportGrant>() on row.EntityId equals grant.Id
                                join request in requests on grant.ExportRequestId equals request.Id
                                select new { AuditId = row.Id, request.PresentationId };
        var storedGrantAudits = from row in delivery.Concat(audits.Where(row => row.EntityType == nameof(SurveyFeedbackExportStoredGrant) &&
                                    row.Action == IFeedbackExportStoredGrantBoundary.IssuanceAuditAction))
                                join grant in Rows<SurveyFeedbackExportStoredGrant>() on row.EntityId equals grant.Id
                                join request in requests on grant.ExportRequestId equals request.Id
                                select new { AuditId = row.Id, request.PresentationId };
        var exportAudits = requestAudits.Concat(legacyGrantAudits).Concat(storedGrantAudits);
        var rows = Rows<AuditLog>().Where(entry =>
            (entry.EntityId == eventId && entry.EntityType == nameof(ActivityEvent) &&
                (Enumerable.Contains(actions.LegacyEvent, entry.Action) || entry.Action == actions.QrGeneration)) ||
            (entry.EntityType == "AqSurveyManagement" &&
                ((entry.EntityId == eventId && Enumerable.Contains(actions.Event, entry.Action)) ||
                 (Enumerable.Contains(actions.Presentation, entry.Action) && presentations.Any(row => row.Id == entry.EntityId)) ||
                 (Enumerable.Contains(actions.Campaign, entry.Action) && campaigns.Any(row => row.Id == entry.EntityId)) ||
                 (Enumerable.Contains(actions.Target, entry.Action) && targets.Any(row => row.Id == entry.EntityId)))) ||
            (entry.EntityType == nameof(SurveyCampaign) && entry.Action == actions.QrGeneration && campaigns.Any(row => row.Id == entry.EntityId)) ||
            (entry.EntityType == nameof(SurveyTarget) && (entry.Action == actions.QrGeneration || entry.Action == actions.LinkCopy) &&
                targets.Any(row => row.Id == entry.EntityId)) ||
            (entry.EntityType == nameof(FeedbackViewerGrant) && Enumerable.Contains(actions.Invitation, entry.Action) &&
                invitations.Any(row => row.Id == entry.EntityId)) ||
            (entry.EntityType == nameof(FeedbackReportCase) && Enumerable.Contains(actions.Report, entry.Action) &&
                reports.Any(row => row.Id == entry.EntityId)) ||
            (actions.Visibility && entry.EntityType == nameof(AnswerVisibilityDecision) && entry.Action == "Feedback.VisibilityChanged" &&
                visibility.Any(row => row.Id == entry.EntityId)) ||
            (actions.VoidSubmission && entry.EntityType == nameof(FormSubmission) && entry.Action == "Feedback.SubmissionVoided" &&
                submissions.Any(row => row.Id == entry.EntityId)) ||
            exportAudits.Any(row => row.AuditId == entry.Id));
        return await PageAuditRows(rows, after, take)
            .Select(row => new AqEventHistoryAudit(row.Id, row.CreatedAt, row.Action,
                row.EntityType == nameof(FeedbackViewerGrant) || row.EntityType == nameof(FeedbackReportCase) ||
                row.EntityType == nameof(AnswerVisibilityDecision) || row.EntityType == nameof(FormSubmission) ||
                row.EntityType == "SurveyFeedbackCsv" || row.EntityType == nameof(SurveyFeedbackExportStoredGrant) ? null : row.ActorUserId,
                row.EntityType == nameof(FeedbackViewerGrant)
                    ? invitations.Where(item => item.Id == row.EntityId).Select(item => (Guid?)item.PresentationId).FirstOrDefault()
                    : row.EntityType == nameof(FeedbackReportCase)
                        ? reports.Where(item => item.Id == row.EntityId).Select(item => (Guid?)item.PresentationId).FirstOrDefault()
                        : row.EntityType == nameof(AnswerVisibilityDecision)
                            ? visibility.Where(item => item.Id == row.EntityId).Select(item => (Guid?)item.PresentationId).FirstOrDefault()
                            : row.EntityType == nameof(FormSubmission)
                                ? submissions.Where(item => item.Id == row.EntityId).Select(item => (Guid?)item.PresentationId).FirstOrDefault()
                                : row.EntityType == "SurveyFeedbackCsv" || row.EntityType == nameof(SurveyFeedbackExportStoredGrant)
                                    ? exportAudits.Where(item => item.AuditId == row.Id).Select(item => item.PresentationId).FirstOrDefault()
                                    : row.EntityId))
            .ToListAsync(cancellationToken);
    }

    private static IQueryable<AuditLog> PageAuditRows(IQueryable<AuditLog> rows, Guid? after, int take)
    {
        if (after is { } id)
        {
            var anchor = rows.Where(entry => entry.Id == id);
            rows = from entry in rows
                   from position in anchor
                   where entry.CreatedAt < position.CreatedAt ||
                       entry.CreatedAt == position.CreatedAt && entry.Id.CompareTo(position.Id) < 0
                   select entry;
        }

        return rows.OrderByDescending(entry => entry.CreatedAt).ThenByDescending(entry => entry.Id).Take(take);
    }

    private static async Task<IReadOnlyList<T>> PageRowsAsync<T>(
        IQueryable<T> rows, Guid? after, int take, CancellationToken cancellationToken) where T : Entity
    {
        if (after is { } id)
            rows = rows.Where(item => item.Id.CompareTo(id) > 0);
        return await rows.OrderBy(item => item.Id).Take(take).ToListAsync(cancellationToken);
    }

    public Task<bool> AnyAsync<T>(Expression<Func<T, bool>> predicate, CancellationToken cancellationToken)
        where T : Entity, ITenantEntity =>
        Rows<T>().AnyAsync(predicate, cancellationToken);

    public async Task<IReadOnlyList<AqEventCapacityCounters>> ReadEventCapacityAsync(
        Guid eventId, CancellationToken cancellationToken)
    {
        var campaigns = Rows<SurveyCampaign>().Where(row => row.EventId == eventId)
            .Select(row => new { IsTarget = false, row.ResponseCapacityHistoryReconciled, row.ResponseLimit, row.AcceptedResponseCount });
        var targets = Rows<SurveyTarget>().Where(row => row.EventId == eventId)
            .Select(row => new { IsTarget = true, row.ResponseCapacityHistoryReconciled, row.ResponseLimit, row.AcceptedResponseCount });

        // Both levels come from the same statement snapshot. Project counts only.
        return await campaigns.Concat(targets).GroupBy(row => row.IsTarget)
            .Select(group => new AqEventCapacityCounters(group.Key, group.LongCount(),
                group.LongCount(row => !row.ResponseCapacityHistoryReconciled),
                group.LongCount(row => row.ResponseCapacityHistoryReconciled && row.ResponseLimit != null &&
                    row.AcceptedResponseCount >= row.ResponseLimit),
                group.Sum(row => (decimal)row.AcceptedResponseCount)))
            .ToArrayAsync(cancellationToken);
    }

    public Task<long> CountEventOpenModerationReportsAsync(Guid eventId, Guid projectId, CancellationToken cancellationToken) =>
        (from report in EfFeedbackLifecycleRepository.ScopedReports(db, currentTenant.TenantId)
         join presentation in Rows<Presentation>() on report.PresentationId equals presentation.Id
         where report.Status == FeedbackReportStatus.Open && presentation.EventId == eventId && presentation.ProjectId == projectId &&
             !Rows<EventFeedbackSettings>().Any(settings => settings.EventId == eventId && settings.ResultsStopped) &&
             !Rows<PresentationFeedbackSettings>().Any(settings => settings.PresentationId == presentation.Id && settings.ResultsStopped)
         select report.Id).LongCountAsync(cancellationToken);

    public async Task<AqEventAssignmentCounts> ReadEventAssignmentCountsAsync(Guid eventId, Guid projectId, Guid workspaceId,
        CancellationToken cancellationToken)
    {
        var participants = Rows<PresentationParticipant>();
        var activeMembers = Rows<WorkspaceMember>().Where(member =>
            member.WorkspaceId == workspaceId && member.Status == MembershipStatus.Active &&
            member.User!.Status == UserStatus.Active && member.User.DeletedAt == null &&
            Rows<TenantUser>().Any(membership => membership.UserId == member.UserId && membership.Status == TenantUserStatus.Active));
        var assigned = participants.Where(participant => activeMembers.Any(member => member.UserId == participant.UserId));

        var presentations = Rows<Presentation>().Where(row => row.EventId == eventId && row.ProjectId == projectId)
            .Select(row => new
            {
                HasPresenter = assigned.Any(participant => participant.PresentationId == row.Id &&
                    participant.Role == PresentationParticipantRole.Presenter),
                HasReviewer = assigned.Any(participant => participant.PresentationId == row.Id &&
                    participant.Role == PresentationParticipantRole.Reviewer),
                HasPendingRoster = participants.Any(participant => participant.PresentationId == row.Id &&
                    participant.UserId == null && participant.PendingRosterRef != null)
            });
        return await presentations.GroupBy(_ => 1).Select(group => new AqEventAssignmentCounts(group.LongCount(),
            group.LongCount(row => !row.HasPresenter), group.LongCount(row => !row.HasReviewer),
            group.LongCount(row => row.HasPendingRoster))).SingleOrDefaultAsync(cancellationToken) ?? new(0, 0, 0, 0);
    }

    public async Task<AqEventFeedbackCountSnapshot> ReadEventFeedbackCountsAsync(Guid eventId, Guid projectId,
        CancellationToken cancellationToken)
    {
        var readable = EfSurveyFeedbackRepository.ReadableTargets(db, currentTenant.TenantId);
        var submissions = Rows<FormSubmission>().Where(row => row.Status == FormSubmissionStatus.Submitted);
        var rows = from target in Rows<SurveyTarget>()
                   join presentation in Rows<Presentation>() on target.PresentationId equals presentation.Id
                   where target.EventId == eventId && presentation.EventId == eventId && presentation.ProjectId == projectId
                   join response in submissions on target.Id equals response.SurveyTargetId into matching
                   from response in matching.DefaultIfEmpty()
                   select new
                   {
                       target.PresentationId,
                       Readable = readable.Any(candidate => candidate.Id == target.Id),
                       HasResponse = response != null
                   };
        return await rows.GroupBy(_ => 1).Select(group => new AqEventFeedbackCountSnapshot(
            group.LongCount(row => row.Readable && row.HasResponse),
            group.Where(row => row.Readable && row.HasResponse).Select(row => row.PresentationId).Distinct().LongCount(),
            group.Any(row => !row.Readable))).SingleOrDefaultAsync(cancellationToken) ?? new(0, 0, false);
    }

    public async Task<long> LatestArchivedDraftRevisionAsync(Guid ownerId, bool forTarget, CancellationToken cancellationToken) =>
        await Rows<SurveyQuestionDraft>().Where(draft => draft.ArchivedAtUtc != null &&
                (forTarget ? draft.SurveyTargetId == ownerId : draft.FormDefinitionId == ownerId))
            .MaxAsync(draft => (long?)draft.Revision, cancellationToken) ?? 0;

    public Task<PublishedSurveySchema?> FindLinearPublicationWithFieldsAsync(
        Guid targetId, Guid publicationId, CancellationToken cancellationToken) =>
        Rows<PublishedSurveySchema>().Include(row => row.Fields).SingleOrDefaultAsync(row => row.Id == publicationId &&
            row.SurveyTargetId == targetId && row.BranchSnapshotJson == null, cancellationToken);

    public Task<SurveyTestPublicationBinding?> FindCurrentTestPublicationAsync(
        Guid targetId, CancellationToken cancellationToken) =>
        Rows<SurveyTestPublicationBinding>().Where(row => row.SurveyTargetId == targetId)
            .OrderByDescending(row => row.Revision).FirstOrDefaultAsync(cancellationToken);

    public Task<FormVersion?> FindCommonVersionAsync(Guid formId, Guid versionId, CancellationToken cancellationToken) =>
        Rows<FormVersion>().Include(x => x.Fields)
            .SingleOrDefaultAsync(x => x.Id == versionId && x.FormDefinitionId == formId, cancellationToken);

    public Task<TargetQuestionSetVersion?> FindPublishedAdditionalVersionAsync(
        Guid targetId, Guid versionId, CancellationToken cancellationToken, bool includePrepared = false) =>
        ReviewableAdditionalVersions(targetId, includePrepared).Include(x => x.Fields)
            .SingleOrDefaultAsync(x => x.Id == versionId, cancellationToken);

    public Task<IReadOnlyList<TargetQuestionSetVersion>> PagePublishedAdditionalVersionsAsync(
        Guid targetId, Guid? after, int take, CancellationToken cancellationToken, bool includePrepared = false) =>
        PageRowsAsync(ReviewableAdditionalVersions(targetId, includePrepared), after, take, cancellationToken);

    public Task<int?> ReadLatestAdditionalVersionNumberAsync(Guid targetId, CancellationToken cancellationToken) =>
        Rows<TargetQuestionSetVersion>().Where(version => version.SurveyTargetId == targetId)
            .MaxAsync(version => (int?)version.Number, cancellationToken);

    private IQueryable<TargetQuestionSetVersion> ReviewableAdditionalVersions(Guid targetId, bool includePrepared)
    {
        var schemas = Rows<PublishedSurveySchema>().Where(schema => schema.SurveyTargetId == targetId);
        // Prepared versions have no schema. A version linked only to dormant branch schemas stays outside this catalogue.
        return Rows<TargetQuestionSetVersion>().Where(version => version.SurveyTargetId == targetId &&
            (schemas.Any(schema => schema.TargetQuestionSetVersionId == version.Id && schema.TenantId == version.TenantId &&
                (schema.BranchSnapshotJson == null || schema.PublicBranchGraphVersionId != null)) ||
             (includePrepared && !schemas.Any(schema => schema.TargetQuestionSetVersionId == version.Id &&
                 schema.TenantId == version.TenantId))));
    }

    public async Task<IReadOnlyList<AqBranchReviewSnapshotSummary>> PageBranchReviewSnapshotsAsync(
        Guid formId, Guid? after, int take, CancellationToken cancellationToken)
    {
        var rows = Rows<SurveyBranchReviewSnapshot>().Where(row =>
            row.FormDefinitionId == formId && row.FormatVersion == SurveyBranchReviewSnapshot.CurrentFormatVersion);
        if (after is { } id)
            rows = rows.Where(row => row.Id.CompareTo(id) > 0);
        return await rows.OrderBy(row => row.Id).Take(take)
            .Select(row => new AqBranchReviewSnapshotSummary(row.Id, row.SourceDraftRevision, row.Digest, row.CreatedAtUtc))
            .ToArrayAsync(cancellationToken);
    }

    public async Task<IReadOnlySet<Guid>> ReadSchemasWithQuestionsAsync(Guid[] schemaIds, CancellationToken cancellationToken)
    {
        var ids = await Rows<PublishedSurveySchemaField>()
            .Where(field => Enumerable.Contains(schemaIds, field.PublishedSurveySchemaId))
            .Select(field => field.PublishedSurveySchemaId)
            .Distinct()
            .ToArrayAsync(cancellationToken);
        return ids.ToHashSet();
    }

    public void Add<T>(T entity) where T : Entity, ITenantEntity
    {
        RequireMutationScope(entity);
        db.Set<T>().Add(entity);
    }

    public void Remove<T>(T entity) where T : Entity, ITenantEntity
    {
        RequireMutationScope(entity);
        db.Set<T>().Remove(entity);
    }

    public Task FlushAsync(CancellationToken cancellationToken)
    {
        if (!_writing)
            throw new InvalidOperationException("Survey management changes require a transaction.");
        return db.SaveChangesAsync(cancellationToken);
    }

    public async Task<Result<T>> WriteAsync<T>(Func<CancellationToken, Task<Result<T>>> command, CancellationToken cancellationToken)
    {
        if (_writing || db.Database.CurrentTransaction is not null)
            throw new InvalidOperationException("Survey management requires an owned transaction.");

        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, cancellationToken);
        _writing = true;
        var committed = false;
        try
        {
            var result = await command(cancellationToken);
            if (result.IsSuccess)
            {
                await db.SaveChangesAsync(cancellationToken);
                await transaction.CommitAsync(cancellationToken);
                committed = true;
            }
            return result;
        }
        catch (DbUpdateConcurrencyException)
        {
            return Result<T>.Failure(new ApplicationErrorDetail("RowVersionConflict", "Reload the current record before updating it."));
        }
        catch (DbUpdateException exception) when (exception.InnerException is PostgresException
            { SqlState: PostgresErrorCodes.SerializationFailure or PostgresErrorCodes.DeadlockDetected
                or PostgresErrorCodes.UniqueViolation })
        {
            return ConcurrentWrite<T>();
        }
        catch (InvalidOperationException exception) when (exception.InnerException is
            PostgresException { SqlState: PostgresErrorCodes.SerializationFailure or PostgresErrorCodes.DeadlockDetected }
            or DbUpdateException
            {
                InnerException: PostgresException
                    { SqlState: PostgresErrorCodes.SerializationFailure or PostgresErrorCodes.DeadlockDetected }
            })
        {
            // The provider's execution strategy wraps conflicts from queries and saves.
            return ConcurrentWrite<T>();
        }
        catch (PostgresException exception) when (exception.SqlState is
            PostgresErrorCodes.SerializationFailure or PostgresErrorCodes.DeadlockDetected)
        {
            return ConcurrentWrite<T>();
        }
        catch (Exception exception) when (exception is ArgumentException or TimeZoneNotFoundException or InvalidTimeZoneException)
        {
            return Result<T>.Failure(new ApplicationErrorDetail("ValidationFailed", "The survey settings do not satisfy the domain rules."));
        }
        finally
        {
            _writing = false;
            if (!committed)
                db.ChangeTracker.Clear();
        }
    }

    public async Task RevokeEventPublicCodesAsync(Guid eventId, DateTimeOffset revokedAt, CancellationToken cancellationToken)
    {
        if (!_writing)
            throw new InvalidOperationException("Event code revocation requires an owned management transaction.");
        var targets = Rows<SurveyTarget>().Where(target => target.EventId == eventId);
        await Rows<SurveyPublicCode>().Where(code => code.RevokedAtUtc == null &&
                (code.EventId == eventId || targets.Any(target => target.Id == code.SurveyTargetId)))
            .ExecuteUpdateAsync(update => update
                .SetProperty(code => code.RevokedAtUtc, revokedAt.ToUniversalTime())
                .SetProperty(code => code.ProtectedReprintValue, (string?)null), cancellationToken);
    }

    public async Task CloseFormCampaignDistributionAsync(Guid formId, DateTimeOffset closedAt, CancellationToken cancellationToken)
    {
        if (!_writing)
            throw new InvalidOperationException("Form distribution closure requires an owned management transaction.");
        var utc = closedAt.ToUniversalTime();
        await Rows<SurveyCampaign>().Where(row => row.FormDefinitionId == formId && (row.IsEnabled || row.IsPublished))
            .ExecuteUpdateAsync(update => update
                .SetProperty(row => row.IsEnabled, false)
                .SetProperty(row => row.IsPublished, false)
                .SetProperty(row => row.VersionNo, row => row.VersionNo + 1)
                .SetProperty(row => row.UpdatedAt, utc), cancellationToken);
        var targets = Rows<SurveyTarget>().Where(row => row.FormDefinitionId == formId);
        await Rows<SurveyPublicCode>().Where(row => row.RevokedAtUtc == null &&
                targets.Any(target => target.Id == row.SurveyTargetId))
            .ExecuteUpdateAsync(update => update
                .SetProperty(row => row.RevokedAtUtc, utc)
                .SetProperty(row => row.ProtectedReprintValue, (string?)null), cancellationToken);
    }

    private IQueryable<T> Rows<T>() where T : Entity, ITenantEntity
    {
        var tenantId = currentTenant.TenantId;
        var tenantAvailable = currentTenant is { IsAvailable: true, IsPlatformScope: false };
        var rows = db.Set<T>().Where(x => tenantAvailable && EF.Property<Guid>(x, nameof(ITenantEntity.TenantId)) == tenantId);
        return _writing ? rows : rows.AsNoTracking();
    }

    private void RequireMutationScope(ITenantEntity entity)
    {
        if (!_writing || !currentTenant.IsAvailable || currentTenant.IsPlatformScope || currentTenant.TenantId != entity.TenantId)
            throw new InvalidOperationException("Survey management requires the current tenant transaction.");
    }

    private static Result<T> ConcurrentWrite<T>() =>
        Result<T>.Failure(new ApplicationErrorDetail("ConcurrentModification", "The survey resource changed. Refresh and retry."));
}
