using System.Text.Json;
using Coglatas.Application.Common;
using Coglatas.Domain.Entities;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed record AqFormHistoryItem(Guid Id, DateTimeOffset RecordedAtUtc, string Kind, Guid? ActorRef,
    long? DraftRevision, Guid? PublicationId);

public sealed partial class AqSurveyManagementService
{
    public async Task<Result<AqManagementPage<AqFormHistoryItem>>> ReadFormHistoryAsync(
        Guid formId, string? category, string? cursor, int pageSize, CancellationToken token)
    {
        var authorized = await RequireFormHistoryAsync(formId, token);
        if (!authorized.IsSuccess)
            return Failure<AqManagementPage<AqFormHistoryItem>>(authorized.ErrorDetail!);

        string[] provenance = ["aq.form.create", "aq.form.duplicate", "aq.form.template.instantiate"];
        string[] draftLifecycle = ["aq.form.draft.archive", "aq.form.draft.restore"];
        string[] drafts = ["aq.form.draft.save", .. draftLifecycle];
        string[] publications = ["aq.form.version.publish", "aq.form.version.publish-unlinked"];
        var formActions = category switch
        {
            null => [.. provenance, .. drafts, "aq.form.archive", "aq.form.restore"],
            "provenance" => provenance,
            "draft" => drafts,
            "draft-lifecycle" => draftLifecycle,
            _ => [],
        };
        var publicationActions = category is null or "publication" ? publications : [];
        if (formActions.Length == 0 && publicationActions.Length == 0)
            return Invalid<AqManagementPage<AqFormHistoryItem>>("The history category is invalid.");

        var page = await PageAsync<AuditLog, AqFormHistoryItem>(
            (after, take, ct) => store.PageFormHistoryAsync(formId, formActions, publicationActions, after, take, ct),
            formId, cursor, pageSize, ToFormHistoryItem, token, $"form-history:{category}");
        if (!page.IsSuccess)
            return page;
        var current = await RequireFormHistoryAsync(formId, token);
        return current.IsSuccess ? page : Failure<AqManagementPage<AqFormHistoryItem>>(current.ErrorDetail!);
    }

    public async Task<Result<AqVersionDetail>> ReadFormHistoryPublicationAsync(
        Guid formId, Guid publicationId, CancellationToken token)
    {
        var authorized = await RequireFormHistoryAsync(formId, token);
        if (!authorized.IsSuccess)
            return Failure<AqVersionDetail>(authorized.ErrorDetail!);

        var publication = await store.FindCommonVersionAsync(formId, publicationId, token);
        if (publication is null)
            return NotFound<AqVersionDetail>();
        var current = await RequireFormHistoryAsync(formId, token);
        return current.IsSuccess
            ? Success(ToVersionDetail(publication.Id, publication.Number, publication.Fields, publication.CompatibilityChangeReason,
                publication.ReadWorkspaceLocalizedContent()))
            : Failure<AqVersionDetail>(current.ErrorDetail!);
    }

    private async Task<Result<FormDefinition>> RequireFormHistoryAsync(Guid formId, CancellationToken token)
    {
        var authorized = await RequireFormAsync(formId, token, includeArchived: true);
        if (!authorized.IsSuccess)
            return authorized;

        var form = authorized.Value!;
        var workspace = await ResolveFormWorkspaceAsync(form.WorkspaceId, form.GroupId, form.ProjectId, token);
        return workspace is { } id && await HasAsync(currentUser.UserId!.Value, id, Manage, token)
            ? authorized
            : NotFound<FormDefinition>();
    }

    private static AqFormHistoryItem ToFormHistoryItem(AuditLog row)
    {
        var kind = row.Action switch
        {
            "aq.form.create" => "created",
            "aq.form.duplicate" => "duplicated",
            "aq.form.template.instantiate" => "template-instantiated",
            "aq.form.draft.save" => "draft-saved",
            "aq.form.draft.archive" => "draft-archived",
            "aq.form.draft.restore" => "draft-restored",
            "aq.form.archive" => "form-archived",
            "aq.form.restore" => "form-restored",
            _ => "published",
        };
        var published = kind == "published";
        return new(row.Id, row.CreatedAt, kind, row.ActorUserId,
            ReadHistoryRevision(row.MetadataJson, published ? "reviewedDraftRevision" : "draftRevision"),
            published ? row.EntityId : null);
    }

    private static long? ReadHistoryRevision(string? metadata, string key)
    {
        if (metadata is null)
            return null;

        try
        {
            using var document = JsonDocument.Parse(metadata);
            return document.RootElement.ValueKind == JsonValueKind.Object &&
                document.RootElement.TryGetProperty(key, out var value) &&
                value.ValueKind == JsonValueKind.Number && value.TryGetInt64(out var revision) && revision > 0
                ? revision
                : null;
        }
        catch (JsonException)
        {
            // Preserve the timestamp and actor for historical entries without usable revision metadata.
            return null;
        }
    }
}
