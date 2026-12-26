using System.Text.Json;
using System.Text.Json.Serialization;
using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Forms.SurveyManagement;

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record AqPublishEventSurveyBranchRequest(
    AqBranchReviewCompositionBinding? Binding, Guid BranchGraphVersionId,
    string? SnapshotDigest, string? CandidateSchemaDigest, bool ConfirmPublicPublication,
    AqBranchReviewCandidateVersions? CandidateVersions = null);

public sealed record AqEventSurveyBranchPublication(
    Guid Id, long TargetVersionNo, Guid BranchGraphVersionId, string SchemaDigest);

public sealed partial class AqSurveyManagementService
{
    public const string PublicBranchPublicationAction = "aq.target.branch-publication.publish";

    public Task<Result<AqEventSurveyBranchPublication>> PublishEventSurveyBranchAsync(
        Guid targetId, AqPublishEventSurveyBranchRequest request, CancellationToken cancellationToken) =>
        store.WriteAsync(async token =>
        {
            var scoped = await RequireTargetAsync(targetId, Manage, token);
            if (!scoped.IsSuccess)
                return Failure<AqEventSurveyBranchPublication>(scoped.ErrorDetail!);

            var (scope, target) = scoped.Value;
            if (currentUser.SessionId is not { } sessionId || !(await sessions.ValidateSessionAsync(
                    scope.Actor, sessionId, target.TenantId, requireActiveTenantMembership: true, cancellationToken: token)).IsValid)
                return Failure<AqEventSurveyBranchPublication>(new("AuthenticationRequired", "Sign in to continue."));

            var form = await RequireFormAsync(target.FormDefinitionId, token);
            if (!form.IsSuccess)
                return Failure<AqEventSurveyBranchPublication>(form.ErrorDetail!);
            if (form.Value!.Status == FormStatus.Archived || !await CanFreezeBranchReviewAsync(form.Value, token) ||
                !await HasAsync(scope.Actor, scope.Project.WorkspaceId, EditQuestions, token) ||
                !await store.AnyAsync<Presentation>(row => row.Id == target.PresentationId &&
                    row.EventId == target.EventId && row.ProjectId == scope.Project.Id, token) ||
                !await store.AnyAsync<SurveyCampaign>(row => row.Id == target.CampaignId &&
                    row.EventId == target.EventId && row.FormDefinitionId == target.FormDefinitionId, token))
                return NotFound<AqEventSurveyBranchPublication>();

            if (!request.ConfirmPublicPublication || request.Binding is not { TargetVersionNo: > 0 } expected ||
                request.BranchGraphVersionId == Guid.Empty || !IsBranchReviewDigest(request.SnapshotDigest) ||
                !IsBranchReviewDigest(request.CandidateSchemaDigest))
                return Invalid<AqEventSurveyBranchPublication>("Confirm public publication of the reviewed branch composition.");

            var previous = await CurrentPublicationAsync(target, token);
            if (previous is null || !MatchesCompositionBinding(CompositionBinding(target, previous), expected))
                return Failure<AqEventSurveyBranchPublication>(
                    new("RowVersionConflict", "Reload the current target binding before publishing."));

            var versions = await ReadBranchReviewVersionsAsync(target, CompositionBinding(target, previous), request.CandidateVersions, token);
            if (!versions.IsSuccess)
                return Failure<AqEventSurveyBranchPublication>(versions.ErrorDetail!);
            var (common, supplemental, previousCommon, previousSupplemental) = versions.Value!;
            var graph = await store.FindAsync<SurveyCommonBranchGraphVersion>(row => row.Id == request.BranchGraphVersionId &&
                row.FormDefinitionId == target.FormDefinitionId && row.CommonVersionId == common.Id, token);
            if (graph is null)
                return NotFound<AqEventSurveyBranchPublication>();
            var review = await FindBranchReviewSnapshotAsync(target.FormDefinitionId, graph.SnapshotId, token);
            if (review is null ||
                !string.Equals(graph.SnapshotDigest, request.SnapshotDigest, StringComparison.Ordinal))
                return Conflict<AqEventSurveyBranchPublication>("The reviewed branch composition could not be verified.");

            PublishedSurveySchema publication;
            try
            {
                publication = PublishedSurveySchema.ComposeReviewedBranch(target, previous, common, supplemental, graph, review,
                    request.CandidateSchemaDigest!, NewOpaqueToken(), clock.UtcNow, previousCommon, previousSupplemental);
            }
            catch (Exception exception) when (exception is ArgumentException or InvalidOperationException or JsonException)
            {
                return Conflict<AqEventSurveyBranchPublication>("The reviewed branch composition could not be verified.");
            }

            store.Add(publication);
            await store.FlushAsync(token);
            target.PublishReviewedBranch(expected.TargetVersionNo, previous.Id, publication);
            await audit.LogAsync(new AuditLogEntry(scope.Actor, PublicBranchPublicationAction,
                nameof(PublishedSurveySchema), publication.Id, TenantId: target.TenantId,
                WorkspaceId: scope.Project.WorkspaceId, ProjectId: scope.Project.Id,
                Metadata: new Dictionary<string, object?>
                {
                    ["eventId"] = target.EventId,
                    ["presentationId"] = target.PresentationId,
                    ["targetId"] = target.Id,
                    ["targetVersionNo"] = target.VersionNo,
                    ["previousPublicationId"] = previous.Id,
                    ["commonVersionId"] = common.Id,
                    ["supplementalVersionId"] = supplemental.Id,
                    ["branchGraphVersionId"] = graph.Id,
                    ["snapshotDigest"] = review.Digest,
                    ["schemaDigest"] = publication.SchemaDigest
                }), token);
            return Success(new AqEventSurveyBranchPublication(publication.Id, target.VersionNo, graph.Id, publication.SchemaDigest));
        }, cancellationToken);
}
