using System.Text.Json;
using System.Text.Json.Serialization;
using Coglatas.Application.Common;
using Coglatas.Application.Forms.PublicSurveys;
using Coglatas.Domain.Entities;

namespace Coglatas.Application.Forms.SurveyManagement;

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record AqFreezeBranchReviewSnapshotRequest(long? ExpectedDraftRevision);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record AqPreviewBranchReviewSnapshotRequest(IReadOnlyList<AqPublicAnswerInput?>? Answers);

public sealed record AqBranchReviewSnapshotSummary(Guid Id, long SourceDraftRevision, string Digest, DateTimeOffset CreatedAtUtc);
public sealed record AqBranchReviewSnapshotPage(
    IReadOnlyList<AqBranchReviewSnapshotSummary> Items, string? NextCursor, bool CanFreeze);

public sealed record AqBranchReviewSnapshotDetail(
    AqBranchReviewSnapshotSummary Snapshot, IReadOnlyList<AqFormField> Fields, IReadOnlyList<SurveySection> Sections);
public sealed record AqBranchReviewSnapshotPreview(
    Guid SnapshotId, string Digest, IReadOnlyList<string> ReachedFields, string? Error, string? FieldKey);

public sealed partial class AqSurveyManagementService
{
    public Task<Result<AqBranchReviewSnapshotSummary>> FreezeBranchReviewSnapshotAsync(
        Guid formId, AqFreezeBranchReviewSnapshotRequest request, CancellationToken cancellationToken) =>
        store.WriteAsync(async token =>
        {
            var owner = await RequireFormAsync(formId, token);
            if (!owner.IsSuccess)
                return Failure<AqBranchReviewSnapshotSummary>(owner.ErrorDetail!);
            var form = owner.Value!;
            var actor = currentUser.UserId!.Value;
            if (!await CanFreezeBranchReviewAsync(form, token))
                return NotFound<AqBranchReviewSnapshotSummary>();
            if (request.ExpectedDraftRevision is not > 0)
                return Invalid<AqBranchReviewSnapshotSummary>("Supply the reviewed positive draft revision.");

            var draft = await FindDraftAsync(formId, false, token);
            if (draft is null || draft.Revision != request.ExpectedDraftRevision)
                return Failure<AqBranchReviewSnapshotSummary>(
                    new("RowVersionConflict", "Reload the draft before saving a branch review snapshot."));

            SurveyBranchReviewSnapshot proposed;
            try
            {
                proposed = SurveyBranchReviewSnapshot.Freeze(form, draft, clock.UtcNow);
            }
            catch (ArgumentException exception)
            {
                return Invalid<AqBranchReviewSnapshotSummary>(exception.Message);
            }
            catch (Exception exception) when (exception is JsonException or InvalidOperationException)
            {
                return Conflict<AqBranchReviewSnapshotSummary>("The saved branch rules could not be reviewed.");
            }

            var existing = await store.FindAsync<SurveyBranchReviewSnapshot>(row => row.FormDefinitionId == formId &&
                row.SourceDraftId == draft.Id && row.SourceDraftRevision == draft.Revision, token);
            if (existing is not null)
                return existing.FormatVersion == proposed.FormatVersion && existing.Digest == proposed.Digest &&
                    existing.SnapshotJson == proposed.SnapshotJson
                    ? Success(ToBranchReviewSummary(existing))
                    : Conflict<AqBranchReviewSnapshotSummary>("The reviewed revision already has a different branch snapshot.");

            store.Add(proposed);
            await AuditAsync(actor, "aq.form.branch-review.freeze", proposed.Id, token,
                new Dictionary<string, object?>
                {
                    ["formDefinitionId"] = formId,
                    ["sourceDraftRevision"] = draft.Revision,
                });
            return Success(ToBranchReviewSummary(proposed));
        }, cancellationToken);

    public async Task<Result<AqBranchReviewSnapshotPage>> ListBranchReviewSnapshotsAsync(
        Guid formId, string? cursor, int pageSize, CancellationToken token)
    {
        var owner = await RequireFormAsync(formId, token);
        if (!owner.IsSuccess)
            return Failure<AqBranchReviewSnapshotPage>(owner.ErrorDetail!);
        if (pageSize is < 1 or > 100 || !TryReadCursor<SurveyBranchReviewSnapshot>(cursor, formId, out var after))
            return Invalid<AqBranchReviewSnapshotPage>("The cursor or page size is invalid.");

        var rows = await store.PageBranchReviewSnapshotsAsync(formId, after, pageSize + 1, token);
        var next = rows.Count > pageSize ? MakeCursor<SurveyBranchReviewSnapshot>(rows[pageSize - 1].Id, formId) : null;
        return Success(new AqBranchReviewSnapshotPage(rows.Take(pageSize).ToArray(), next,
            await CanFreezeBranchReviewAsync(owner.Value!, token)));
    }

    public Task<Result<AqBranchReviewSnapshotDetail>> GetBranchReviewSnapshotAsync(
        Guid formId, Guid snapshotId, CancellationToken token) =>
        ReadBranchReviewSnapshotAsync(formId, snapshotId, (snapshot, fields, sections, _) =>
            Success(new AqBranchReviewSnapshotDetail(ToBranchReviewSummary(snapshot),
                fields.Select(field => new AqFormField(field.FieldKey, field.Label, Wire(field.Type), field.Required,
                    field.Options, field.Constraints)).ToArray(), sections)), token);

    public Task<Result<AqBranchReviewSnapshotPreview>> PreviewBranchReviewSnapshotAsync(
        Guid formId, Guid snapshotId, AqPreviewBranchReviewSnapshotRequest request, CancellationToken token) =>
        ReadBranchReviewSnapshotAsync(formId, snapshotId, (snapshot, _, _, branch) =>
        {
            var parsed = ReadBranchPreviewAnswers(request.Answers);
            if (!parsed.IsSuccess)
                return Failure<AqBranchReviewSnapshotPreview>(parsed.ErrorDetail!);
            var answers = parsed.Value!;
            if (answers.Count == 0)
                return Success(new AqBranchReviewSnapshotPreview(snapshot.Id, snapshot.Digest, [],
                    request.Answers is null ? null : Wire(SurveyBranchAnswerError.Empty), null));
            var preview = branch.ValidateAnswers(answers);
            return Success(new AqBranchReviewSnapshotPreview(snapshot.Id, snapshot.Digest, preview.ReachedFields,
                preview.Error is { } failure ? Wire(failure) : null, preview.FieldKey));
        }, token);

    private async Task<Result<T>> ReadBranchReviewSnapshotAsync<T>(Guid formId, Guid snapshotId,
        Func<SurveyBranchReviewSnapshot, IReadOnlyList<SurveyField>, IReadOnlyList<SurveySection>, SurveyBranchSnapshot, Result<T>> read,
        CancellationToken token)
    {
        var owner = await RequireFormAsync(formId, token);
        if (!owner.IsSuccess)
            return Failure<T>(owner.ErrorDetail!);
        var snapshot = await store.FindAsync<SurveyBranchReviewSnapshot>(
            row => row.Id == snapshotId && row.FormDefinitionId == formId, token);
        if (snapshot is null)
            return NotFound<T>();

        try
        {
            var (fields, sections, branch) = snapshot.Read();
            return read(snapshot, fields, sections, branch);
        }
        catch (Exception exception) when (exception is ArgumentException or JsonException or InvalidOperationException)
        {
            return Conflict<T>("The branch review snapshot could not be verified.");
        }
    }

    private async Task<bool> CanFreezeBranchReviewAsync(FormDefinition form, CancellationToken token)
    {
        var workspaceId = await ResolveFormWorkspaceAsync(form.WorkspaceId, form.GroupId, form.ProjectId, token);
        return workspaceId is { } id && await HasAsync(currentUser.UserId!.Value, id, Manage, token);
    }

    private static AqBranchReviewSnapshotSummary ToBranchReviewSummary(SurveyBranchReviewSnapshot snapshot) =>
        new(snapshot.Id, snapshot.SourceDraftRevision, snapshot.Digest, snapshot.CreatedAtUtc);
}
