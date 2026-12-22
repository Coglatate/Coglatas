using System.Text.Json;
using System.Text.Json.Serialization;
using Coglatas.Application.Common;
using Coglatas.Application.Forms.PublicSurveys;
using Coglatas.Domain.Entities;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed record AqBranchPreviewRequest(
    long? ExpectedDraftRevision, [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] JsonElement Layout,
    IReadOnlyList<AqPublicAnswerInput?>? Answers = null,
    Guid? ExpectedCommonVersionId = null);

public sealed record AqBranchPreview(
    long DraftRevision, Guid? CommonVersionId, IReadOnlyList<string> ReachedFields, string? Error, string? FieldKey);

public sealed partial class AqSurveyManagementService
{
    public Task<Result<AqBranchPreview>> PreviewDraftBranchesAsync(
        Guid ownerId, bool forTarget, AqBranchPreviewRequest request, CancellationToken cancellationToken) =>
        store.WriteAsync(async token =>
        {
            var owner = await RequireDraftOwnerAsync(ownerId, forTarget, token);
            if (!owner.IsSuccess)
                return Failure<AqBranchPreview>(owner.ErrorDetail!);

            var useSavedRules = !forTarget && request.Layout.ValueKind == JsonValueKind.Undefined;
            if (request.ExpectedDraftRevision is not > 0 || (!useSavedRules && request.Layout.ValueKind != JsonValueKind.Object) ||
                (forTarget ? request.ExpectedCommonVersionId is null : request.ExpectedCommonVersionId is not null))
                return Invalid<AqBranchPreview>("Supply the reviewed draft revision, branch layout and applicable common version.");

            var draft = await FindDraftAsync(ownerId, forTarget, token);
            if (draft is null || draft.Revision != request.ExpectedDraftRevision)
                return Failure<AqBranchPreview>(new("RowVersionConflict", "Reload the draft before previewing branches."));

            var questions = draft.ReadQuestions().Select(question => question.Field).ToArray();
            SurveyField[] commonFields = [];
            Guid? commonVersionId = null;
            if (forTarget)
            {
                var target = await store.FindAsync<SurveyTarget>(row => row.Id == ownerId, token);
                var current = target is null ? null : await CurrentPublicationAsync(target, token);
                if (current is null || current.FormVersionId != request.ExpectedCommonVersionId)
                    return Conflict<AqBranchPreview>("The pinned common version changed. Reload it before previewing branches.");

                var common = await store.FindCommonVersionAsync(current.FormDefinitionId, current.FormVersionId, token);
                if (common is null)
                    return Conflict<AqBranchPreview>("The pinned common version could not be read.");

                commonVersionId = common.Id;
                commonFields = common.Fields.OrderBy(field => field.SortOrder).Select(field => field.ToSurveyField()).ToArray();
            }

            var parsedAnswers = ReadBranchPreviewAnswers(request.Answers);
            if (!parsedAnswers.IsSuccess)
                return Failure<AqBranchPreview>(parsedAnswers.ErrorDetail!);
            var answers = parsedAnswers.Value!;

            SurveyBranchSnapshot? branch;
            try
            {
                SurveySections.Validate(draft.ReadSections(), questions, publishing: true);
                SurveySections.ValidateDistinctComposition(commonFields, questions);
                branch = useSavedRules ? draft.CompileSavedBranchRules() :
                    SurveyBranchSnapshot.ReadForReviewedDraft(
                        AqDraftBranchDecimals.ToDomain(request.Layout).GetRawText(), [.. commonFields, .. questions]);
            }
            catch (JsonException)
            {
                return Invalid<AqBranchPreview>("The branch layout is malformed or uses an unsupported rule.");
            }
            catch (ArgumentException exception)
            {
                return Invalid<AqBranchPreview>(exception.Message);
            }

            if (branch is null)
                return Invalid<AqBranchPreview>("Save branch rules or supply a hypothetical layout before previewing.");

            if (request.Answers is null)
                return Success(new AqBranchPreview(draft.Revision, commonVersionId, [], null, null));
            if (answers.Count == 0)
                return Success(new AqBranchPreview(draft.Revision, commonVersionId, [], Wire(SurveyBranchAnswerError.Empty), null));

            var preview = branch.ValidateAnswers(answers);
            return Success(new AqBranchPreview(draft.Revision, commonVersionId, preview.ReachedFields,
                preview.Error is { } failure ? Wire(failure) : null, preview.FieldKey));
        }, cancellationToken);

    private static Result<Dictionary<string, JsonElement>> ReadBranchPreviewAnswers(
        IReadOnlyList<AqPublicAnswerInput?>? previewAnswers)
    {
        var answers = new Dictionary<string, JsonElement>(StringComparer.Ordinal);
        if (previewAnswers is { Count: > 400 })
            return Invalid<Dictionary<string, JsonElement>>("The preview exceeds the supported answer count.");

        foreach (var answer in previewAnswers ?? [])
        {
            if (answer is null || string.IsNullOrWhiteSpace(answer.FieldKey) || answer.FieldKey.Length > 128 ||
                !answers.TryAdd(answer.FieldKey, answer.Value))
                return Invalid<Dictionary<string, JsonElement>>("Supply distinct question keys for the preview answers.");
        }

        return Success(answers);
    }
}
