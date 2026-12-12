using System.Text.Json;
using System.Text.Json.Serialization;
using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Domain.Entities;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed record AqTestPublicationPolicy(bool Enabled)
{
    public const string ConfigurationKey = "AQ:EnableTestPublicationRepin";
}

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record AqRepinTestPublicationRequest(
    AqBranchReviewCompositionBinding? ReviewedLinearBinding, Guid BranchGraphVersionId,
    string? SnapshotDigest, string? CandidateSchemaDigest, long ExpectedTestRevision);

public sealed record AqTestPublicationSummary(
    Guid Id, long Revision, Guid LinearPublicationId, Guid BranchGraphVersionId, string SchemaDigest);

public sealed partial class AqSurveyManagementService
{
    public const string TestPublicationRepinAction = "aq.target.test-publication.repin";

    /// <summary>Stages a reviewed selection in the isolated Test history. There is no public route.</summary>
    public Task<Result<AqTestPublicationSummary>> RepinTestPublicationAsync(
        Guid targetId, AqRepinTestPublicationRequest request, CancellationToken cancellationToken)
    {
        if (!testPublications.Enabled)
            return Task.FromResult(NotFound<AqTestPublicationSummary>());

        return store.WriteAsync(async token =>
        {
            var scoped = await RequireTargetAsync(targetId, Manage, token);
            if (!scoped.IsSuccess)
                return Failure<AqTestPublicationSummary>(scoped.ErrorDetail!);
            var (scope, target) = scoped.Value;
            if (currentUser.SessionId is not { } sessionId || !(await sessions.ValidateSessionAsync(
                    scope.Actor, sessionId, target.TenantId, requireActiveTenantMembership: true, cancellationToken: token)).IsValid)
                return Failure<AqTestPublicationSummary>(new("AuthenticationRequired", "Sign in to continue."));
            var form = await RequireFormAsync(target.FormDefinitionId, token);
            if (!form.IsSuccess)
                return Failure<AqTestPublicationSummary>(form.ErrorDetail!);

            if (request.ReviewedLinearBinding is not { } expected || request.BranchGraphVersionId == Guid.Empty ||
                !IsBranchReviewDigest(request.SnapshotDigest) || !IsBranchReviewDigest(request.CandidateSchemaDigest) ||
                request.ExpectedTestRevision < 0)
                return Invalid<AqTestPublicationSummary>("Supply the reviewed composition and expected Test revision.");

            var linear = await store.FindLinearPublicationWithFieldsAsync(targetId, expected.PublicationId, token);
            var current = await store.FindCurrentTestPublicationAsync(targetId, token);
            if (linear is null || target.PublishedSchemaId != linear.Id || CompositionBinding(target, linear) != expected ||
                request.ExpectedTestRevision != (current?.Revision ?? 0))
                return Failure<AqTestPublicationSummary>(new("RowVersionConflict", "Reload the current bindings before repinning."));

            var graph = await store.FindAsync<SurveyCommonBranchGraphVersion>(row => row.Id == request.BranchGraphVersionId &&
                row.FormDefinitionId == target.FormDefinitionId && row.CommonVersionId == linear.FormVersionId, token);
            if (graph is null)
                return NotFound<AqTestPublicationSummary>();
            var review = await FindBranchReviewSnapshotAsync(target.FormDefinitionId, graph.SnapshotId, token);
            var common = await store.FindCommonVersionAsync(target.FormDefinitionId, linear.FormVersionId, token);
            var additional = await store.FindPublishedAdditionalVersionAsync(targetId, linear.TargetQuestionSetVersionId, token);
            if (review is null || common is null || additional is null ||
                !string.Equals(graph.SnapshotDigest, request.SnapshotDigest, StringComparison.Ordinal))
                return Conflict<AqTestPublicationSummary>("The reviewed publication could not be verified.");

            SurveyTestPublicationBinding binding;
            try
            {
                binding = SurveyTestPublicationBinding.Pin(target, linear, common, additional, graph, review,
                    request.CandidateSchemaDigest!, current, scope.Actor, clock.UtcNow);
            }
            catch (Exception exception) when (exception is ArgumentException or InvalidOperationException or JsonException)
            {
                return Conflict<AqTestPublicationSummary>("The reviewed publication could not be verified.");
            }

            store.Add(binding);
            await audit.LogAsync(new AuditLogEntry(scope.Actor, TestPublicationRepinAction,
                nameof(SurveyTestPublicationBinding), binding.Id, TenantId: binding.TenantId,
                WorkspaceId: scope.Project.WorkspaceId, ProjectId: scope.Project.Id,
                Metadata: new Dictionary<string, object?>
                {
                    ["targetId"] = targetId,
                    ["previousBindingId"] = current?.Id,
                    ["linearPublicationId"] = binding.LinearPublicationId,
                    ["branchGraphVersionId"] = binding.BranchGraphVersionId,
                    ["revision"] = binding.Revision
                }), token);
            return Success(new AqTestPublicationSummary(binding.Id, binding.Revision, binding.LinearPublicationId,
                binding.BranchGraphVersionId, binding.SchemaDigest));
        }, cancellationToken);
    }
}
