using System.Text.Json;
using System.Text.Json.Serialization;
using Coglatas.Application.Common;
using Coglatas.Application.Forms.PublicSurveys;
using Coglatas.Domain.Entities;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed record AqBranchReviewCompositionBinding(long TargetVersionNo, Guid PublicationId,
    Guid CommonVersionId, Guid SupplementalVersionId);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record AqPreviewBranchReviewCompositionRequest(AqBranchReviewCompositionBinding? Binding,
    Guid SnapshotId, string? SnapshotDigest, IReadOnlyList<AqPublicAnswerInput?>? Answers);

public sealed record AqBranchReviewCompositionPreview(AqBranchReviewCompositionBinding Binding,
    Guid SnapshotId, string SnapshotDigest, string CandidateSchemaDigest, IReadOnlyList<string> ReachedFields,
    string? Error, string? FieldKey);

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
                request.SnapshotId == Guid.Empty || request.SnapshotDigest is not { Length: 64 } digest ||
                digest.Any(character => !char.IsAsciiHexDigitLower(character)))
                return Invalid<AqBranchReviewCompositionPreview>("Supply the exact target binding and frozen review digest.");

            var binding = CompositionBinding(target, publication);
            if (binding != expected)
                return Failure<AqBranchReviewCompositionPreview>(
                    new("RowVersionConflict", "Reload the current target binding before previewing."));
            var parsed = ReadBranchPreviewAnswers(request.Answers);
            if (!parsed.IsSuccess)
                return Failure<AqBranchReviewCompositionPreview>(parsed.ErrorDetail!);
            var frozen = await store.FindAsync<SurveyBranchReviewSnapshot>(
                row => row.Id == request.SnapshotId && row.FormDefinitionId == target.FormDefinitionId, token);
            if (frozen is null)
                return NotFound<AqBranchReviewCompositionPreview>();
            if (!string.Equals(frozen.Digest, digest, StringComparison.Ordinal))
                return Conflict<AqBranchReviewCompositionPreview>("The frozen review digest did not match.");

            var common = await store.FindCommonVersionAsync(target.FormDefinitionId, binding.CommonVersionId, token);
            var supplemental = await store.FindPublishedAdditionalVersionAsync(target.Id, binding.SupplementalVersionId, token);
            if (common is null || supplemental is null)
                return Conflict<AqBranchReviewCompositionPreview>("The target's pinned versions could not be read.");

            try
            {
                var composition = frozen.VerifyComposition(target, publication, common, supplemental);
                var answers = parsed.Value!;
                if (answers.Count == 0)
                    return Success(new AqBranchReviewCompositionPreview(binding, frozen.Id, digest, composition.Digest, [],
                        request.Answers is null ? null : Wire(SurveyBranchAnswerError.Empty), null));

                var preview = composition.Branch.ValidateAnswers(answers);
                return Success(new AqBranchReviewCompositionPreview(binding, frozen.Id, digest, composition.Digest,
                    preview.ReachedFields, preview.Error is { } error ? Wire(error) : null, preview.FieldKey));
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
        if (publication is null || publication.BranchSnapshotJson is not null ||
            publication.FormDefinitionId != target.FormDefinitionId || publication.TenantId != target.TenantId)
            return Conflict<(SurveyTarget, PublishedSurveySchema)>("The target has no current linear publication.");
        return Success((target, publication));
    }

    private static AqBranchReviewCompositionBinding CompositionBinding(SurveyTarget target, PublishedSurveySchema publication) =>
        new(target.VersionNo, publication.Id, publication.FormVersionId, publication.TargetQuestionSetVersionId);
}
