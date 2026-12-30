using System.Text.Json;
using System.Text.Json.Serialization;
using Coglatas.Application.Common;
using Coglatas.Application.Forms.PublicSurveys;
using Coglatas.Domain.Entities;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed record AqBranchReviewCompositionBinding(long TargetVersionNo, Guid PublicationId,
    Guid CommonVersionId, Guid SupplementalVersionId,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] bool? IsPublicBranch = null);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record AqBranchReviewCandidateVersions(Guid CommonVersionId, Guid SupplementalVersionId);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record AqPreviewBranchReviewCompositionRequest(AqBranchReviewCompositionBinding? Binding,
    Guid SnapshotId, string? SnapshotDigest, IReadOnlyList<AqPublicAnswerInput?>? Answers, Guid? GraphVersionId = null,
    AqBranchReviewCandidateVersions? CandidateVersions = null);

public sealed record AqBranchReviewCompositionPreview(AqBranchReviewCompositionBinding Binding,
    Guid SnapshotId, string SnapshotDigest, string CandidateSchemaDigest, IReadOnlyList<string> ReachedFields,
    string? Error, string? FieldKey,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] Guid? GraphVersionId = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] JsonElement? BranchSnapshot = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<AqFormField>? Fields = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] AqBranchReviewCandidateVersions? CandidateVersions = null);

public sealed partial class AqSurveyManagementService
{
    public Task<Result<AqBranchReviewCompositionBinding>> GetBranchReviewCompositionBindingAsync(
        Guid targetId, CancellationToken cancellationToken) => store.WriteAsync(async token =>
    {
        var result = await RequireBranchReviewCompositionAsync(targetId, token);
        return result.IsSuccess ? Success(CompositionBinding(result.Value.Target, result.Value.Publication))
            : Failure<AqBranchReviewCompositionBinding>(result.ErrorDetail!);
    }, cancellationToken);

    public Task<Result<AqBranchReviewCompositionPreview>> PreviewBranchReviewCompositionAsync(
        Guid targetId, AqPreviewBranchReviewCompositionRequest request, CancellationToken cancellationToken) =>
        store.WriteAsync(async token =>
        {
            var result = await RequireBranchReviewCompositionAsync(targetId, token);
            if (!result.IsSuccess)
                return Failure<AqBranchReviewCompositionPreview>(result.ErrorDetail!);
            var (target, publication) = result.Value;
            if (request.Binding is not { TargetVersionNo: > 0 } expected || expected.PublicationId == Guid.Empty ||
                expected.CommonVersionId == Guid.Empty || expected.SupplementalVersionId == Guid.Empty ||
                !IsBranchReviewDigest(request.SnapshotDigest) || request.GraphVersionId == Guid.Empty ||
                (request.SnapshotId == Guid.Empty) == (request.GraphVersionId is null) ||
                (request.CandidateVersions is not null && request.GraphVersionId is null))
                return Invalid<AqBranchReviewCompositionPreview>("Supply the target binding and select exactly one frozen or bound graph.");
            var digest = request.SnapshotDigest!;

            var binding = CompositionBinding(target, publication);
            if (!MatchesCompositionBinding(binding, expected))
                return Failure<AqBranchReviewCompositionPreview>(
                    new("RowVersionConflict", "Reload the current target binding before previewing."));
            var versions = await ReadBranchReviewVersionsAsync(target, binding, request.CandidateVersions, token);
            if (!versions.IsSuccess)
                return Failure<AqBranchReviewCompositionPreview>(versions.ErrorDetail!);
            var (common, supplemental, previousCommon, previousSupplemental) = versions.Value!;
            var parsed = ReadBranchPreviewAnswers(request.Answers);
            if (!parsed.IsSuccess)
                return Failure<AqBranchReviewCompositionPreview>(parsed.ErrorDetail!);
            var snapshotId = request.SnapshotId;
            if (request.GraphVersionId is { } graphVersionId)
            {
                var graph = await store.FindAsync<SurveyCommonBranchGraphVersion>(row => row.Id == graphVersionId &&
                    row.FormDefinitionId == target.FormDefinitionId && row.CommonVersionId == common.Id, token);
                if (graph is null)
                    return NotFound<AqBranchReviewCompositionPreview>();
                if (!string.Equals(graph.SnapshotDigest, digest, StringComparison.Ordinal))
                    return Conflict<AqBranchReviewCompositionPreview>("The bound graph digest did not match.");
                snapshotId = graph.SnapshotId;
            }
            var frozen = await FindBranchReviewSnapshotAsync(target.FormDefinitionId, snapshotId, token);
            if (frozen is null)
                return NotFound<AqBranchReviewCompositionPreview>();
            if (!string.Equals(frozen.Digest, digest, StringComparison.Ordinal))
                return Conflict<AqBranchReviewCompositionPreview>("The frozen review digest did not match.");

            try
            {
                var composition = frozen.VerifyComposition(target, publication, common, supplemental, allowPublicBranch: true,
                    previousCommon, previousSupplemental);
                JsonElement? branchSnapshot = request.GraphVersionId is null ? null :
                    AqDraftBranchDecimals.ToWire(JsonSerializer.Deserialize<JsonElement>(composition.Branch.Json));
                var fields = request.GraphVersionId is null ? null :
                    PublishedSurveySchema.ReadFields(common.SnapshotJson, supplemental.SnapshotJson).Select(field =>
                        new AqFormField(field.FieldKey, field.Label, Wire(field.Type), field.Required, field.Options,
                            field.Constraints)).ToArray();
                var answers = parsed.Value!;
                if (answers.Count == 0)
                    return Success(new AqBranchReviewCompositionPreview(binding, frozen.Id, digest, composition.Digest, [],
                        request.Answers is null ? null : Wire(SurveyBranchAnswerError.Empty), null, request.GraphVersionId,
                        branchSnapshot, fields, request.CandidateVersions));

                var preview = composition.Branch.ValidateAnswers(answers);
                return Success(new AqBranchReviewCompositionPreview(binding, frozen.Id, digest, composition.Digest,
                    preview.ReachedFields, preview.Error is { } error ? Wire(error) : null, preview.FieldKey, request.GraphVersionId,
                    branchSnapshot, fields, request.CandidateVersions));
            }
            catch (ArgumentException exception)
            {
                return Conflict<AqBranchReviewCompositionPreview>(exception.Message);
            }
            catch (Exception exception) when (exception is JsonException or InvalidOperationException)
            {
                return Conflict<AqBranchReviewCompositionPreview>("The pinned branch composition could not be verified.");
            }
        }, cancellationToken);

    private async Task<Result<(SurveyTarget Target, PublishedSurveySchema Publication)>> RequireBranchReviewCompositionAsync(
        Guid targetId, CancellationToken token)
    {
        var scoped = await RequireTargetAsync(targetId, EditQuestions, token);
        if (!scoped.IsSuccess)
            return Failure<(SurveyTarget, PublishedSurveySchema)>(scoped.ErrorDetail!);
        var target = scoped.Value.Target;
        var form = await RequireFormAsync(target.FormDefinitionId, token);
        if (!form.IsSuccess)
            return Failure<(SurveyTarget, PublishedSurveySchema)>(form.ErrorDetail!);
        var publication = await CurrentPublicationAsync(target, token);
        if (publication is null ||
            (publication.BranchSnapshotJson is null) != (publication.PublicBranchGraphVersionId is null) ||
            publication.FormDefinitionId != target.FormDefinitionId || publication.TenantId != target.TenantId)
            return Conflict<(SurveyTarget, PublishedSurveySchema)>("The target has no current reviewable publication.");
        return Success((target, publication));
    }

    private static AqBranchReviewCompositionBinding CompositionBinding(SurveyTarget target, PublishedSurveySchema publication) =>
        new(target.VersionNo, publication.Id, publication.FormVersionId, publication.TargetQuestionSetVersionId,
            publication.PublicBranchGraphVersionId is null ? null : true);

    private static bool MatchesCompositionBinding(AqBranchReviewCompositionBinding actual, AqBranchReviewCompositionBinding expected) =>
        actual with { IsPublicBranch = null } == expected with { IsPublicBranch = null };

    private sealed record BranchReviewVersions(FormVersion Common, TargetQuestionSetVersion Supplemental,
        FormVersion PreviousCommon, TargetQuestionSetVersion PreviousSupplemental);

    private async Task<Result<BranchReviewVersions>> ReadBranchReviewVersionsAsync(SurveyTarget target,
        AqBranchReviewCompositionBinding binding, AqBranchReviewCandidateVersions? selection, CancellationToken token)
    {
        if (selection is not null && (binding.IsPublicBranch != true ||
            selection.CommonVersionId == Guid.Empty || selection.SupplementalVersionId == Guid.Empty))
            return Invalid<BranchReviewVersions>("Select the immutable replacement components for a public branched publication.");

        var previousCommon = await store.FindCommonVersionAsync(target.FormDefinitionId, binding.CommonVersionId, token);
        var previousSupplemental = await store.FindPublishedAdditionalVersionAsync(target.Id, binding.SupplementalVersionId, token);
        if (previousCommon is null || previousSupplemental is null)
            return Conflict<BranchReviewVersions>("The target's pinned versions could not be read.");

        var common = selection is not null && selection.CommonVersionId != previousCommon.Id
            ? await store.FindCommonVersionAsync(target.FormDefinitionId, selection.CommonVersionId, token)
            : previousCommon;
        var supplemental = selection is not null && selection.SupplementalVersionId != previousSupplemental.Id
            ? await store.FindPublishedAdditionalVersionAsync(target.Id, selection.SupplementalVersionId, token, includePrepared: true)
            : previousSupplemental;
        if (common is null || supplemental is null)
            return NotFound<BranchReviewVersions>();
        if (common.Number < previousCommon.Number || supplemental.Number < previousSupplemental.Number)
            return Conflict<BranchReviewVersions>("Replacement components must keep or advance the currently published versions.");

        return Success(new BranchReviewVersions(common, supplemental, previousCommon, previousSupplemental));
    }
}
