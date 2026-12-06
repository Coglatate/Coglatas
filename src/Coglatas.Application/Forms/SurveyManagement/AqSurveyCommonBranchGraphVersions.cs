using System.Text.Json;
using System.Text.Json.Serialization;
using Coglatas.Application.Common;
using Coglatas.Domain.Entities;

namespace Coglatas.Application.Forms.SurveyManagement;

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record AqBindCommonBranchGraphRequest(long ExpectedFormVersionNo, long ExpectedDraftRevision,
    Guid SnapshotId, string? SnapshotDigest);

public sealed record AqCommonBranchGraphVersion(Guid Id, Guid CommonVersionId, Guid SnapshotId,
    string SnapshotDigest, DateTimeOffset CreatedAtUtc);

public sealed partial class AqSurveyManagementService
{
    public Task<Result<AqCommonBranchGraphVersion>> BindCommonBranchGraphAsync(Guid formId, Guid commonVersionId,
        AqBindCommonBranchGraphRequest request, CancellationToken cancellationToken) => store.WriteAsync(async token =>
    {
        var owner = await RequireFormAsync(formId, token);
        if (!owner.IsSuccess)
            return Failure<AqCommonBranchGraphVersion>(owner.ErrorDetail!);
        var form = owner.Value!;
        if (!await CanFreezeBranchReviewAsync(form, token))
            return NotFound<AqCommonBranchGraphVersion>();
        if (request.ExpectedFormVersionNo <= 0 || request.ExpectedDraftRevision <= 0 ||
            request.SnapshotId == Guid.Empty || !IsBranchReviewDigest(request.SnapshotDigest))
            return Invalid<AqCommonBranchGraphVersion>("Supply the exact form and draft revisions and frozen review identity.");

        var staleForm = CheckVersion<AqCommonBranchGraphVersion>(form.VersionNo, request.ExpectedFormVersionNo);
        if (staleForm is not null)
            return staleForm;
        var draft = await FindDraftAsync(formId, false, token);
        var snapshot = await FindBranchReviewSnapshotAsync(formId, request.SnapshotId, token);
        var common = await store.FindCommonVersionAsync(formId, commonVersionId, token);
        if (snapshot is null || common is null)
            return NotFound<AqCommonBranchGraphVersion>();
        if (draft is null || draft.Revision != request.ExpectedDraftRevision || draft.Id != snapshot.SourceDraftId ||
            draft.Revision != snapshot.SourceDraftRevision)
            return Failure<AqCommonBranchGraphVersion>(
                new("RowVersionConflict", "Reload the current draft and freeze its reviewed revision."));
        if (!string.Equals(snapshot.Digest, request.SnapshotDigest, StringComparison.Ordinal))
            return Conflict<AqCommonBranchGraphVersion>("The frozen review digest did not match.");

        SurveyCommonBranchGraphVersion graph;
        try
        {
            graph = SurveyCommonBranchGraphVersion.Bind(common, snapshot, clock.UtcNow);
        }
        catch (Exception exception) when (exception is ArgumentException or InvalidOperationException or JsonException)
        {
            return Conflict<AqCommonBranchGraphVersion>("The frozen review does not match this immutable common version.");
        }

        var existing = await store.FindAsync<SurveyCommonBranchGraphVersion>(row => row.FormDefinitionId == formId &&
            row.CommonVersionId == commonVersionId && row.SnapshotId == snapshot.Id, token);
        if (existing is not null)
            return string.Equals(existing.SnapshotDigest, graph.SnapshotDigest, StringComparison.Ordinal)
                ? Success(ToCommonBranchGraphVersion(existing))
                : Conflict<AqCommonBranchGraphVersion>("The existing graph binding could not be verified.");

        store.Add(graph);
        await AuditAsync(currentUser.UserId!.Value, "aq.form.branch-graph.bind", graph.Id, token,
            new Dictionary<string, object?>
            {
                ["formDefinitionId"] = formId,
                ["commonVersionId"] = commonVersionId,
                ["snapshotId"] = snapshot.Id,
                ["sourceDraftRevision"] = snapshot.SourceDraftRevision
            });
        return Success(ToCommonBranchGraphVersion(graph));
    }, cancellationToken);

    public async Task<Result<AqManagementPage<AqCommonBranchGraphVersion>>> ListCommonBranchGraphsAsync(
        Guid formId, Guid commonVersionId, string? cursor, int pageSize, CancellationToken token)
    {
        var owner = await RequireFormAsync(formId, token);
        if (!owner.IsSuccess)
            return Failure<AqManagementPage<AqCommonBranchGraphVersion>>(owner.ErrorDetail!);
        if (!await store.AnyAsync<FormVersion>(row => row.Id == commonVersionId && row.FormDefinitionId == formId, token))
            return NotFound<AqManagementPage<AqCommonBranchGraphVersion>>();
        return await PageAsync<SurveyCommonBranchGraphVersion, AqCommonBranchGraphVersion>(
            row => row.FormDefinitionId == formId && row.CommonVersionId == commonVersionId,
            commonVersionId, cursor, pageSize, ToCommonBranchGraphVersion, token);
    }

    private Task<SurveyBranchReviewSnapshot?> FindBranchReviewSnapshotAsync(Guid formId, Guid snapshotId, CancellationToken token) =>
        store.FindAsync<SurveyBranchReviewSnapshot>(row => row.FormDefinitionId == formId && row.Id == snapshotId, token);

    private static bool IsBranchReviewDigest(string? digest) =>
        digest is { Length: 64 } && digest.All(char.IsAsciiHexDigitLower);

    private static AqCommonBranchGraphVersion ToCommonBranchGraphVersion(SurveyCommonBranchGraphVersion graph) =>
        new(graph.Id, graph.CommonVersionId, graph.SnapshotId, graph.SnapshotDigest, graph.CreatedAtUtc);
}
