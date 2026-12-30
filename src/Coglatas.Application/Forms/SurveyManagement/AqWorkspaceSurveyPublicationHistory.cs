using System.Text.Json;
using Coglatas.Application.Common;
using Coglatas.Domain.Entities;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed record AqWorkspaceSurveyPublicationHistoryItem(
    Guid Id, DateTimeOffset RecordedAtUtc, string Kind, long? PublicationRevision,
    Guid? QuestionVersionId, long? QuestionVersionNo);

public sealed partial class AqSurveyManagementService
{
    private const string WorkspacePublicationAction = "aq.workspace-survey.publish";
    private const string WorkspaceReceptionAction = "aq.workspace-survey.reception";
    private const string WorkspaceReceptionWindowAction = "aq.workspace-survey.reception-window";
    private const string WorkspaceSubmissionReviewAction = "aq.workspace-survey.submission-review";
    private const string WorkspaceCodeAction = "aq.workspace-survey.code.rotate";

    public async Task<Result<AqManagementPage<AqWorkspaceSurveyPublicationHistoryItem>>> ReadWorkspacePublicationHistoryAsync(
        Guid formId, string? cursor, int pageSize, CancellationToken token)
    {
        var owner = await RequireWorkspacePublicationAuthorityAsync(formId, token);
        if (!owner.IsSuccess)
            return Failure<AqManagementPage<AqWorkspaceSurveyPublicationHistoryItem>>(owner.ErrorDetail!);

        string[] actions = [WorkspacePublicationAction, WorkspaceReceptionAction, WorkspaceReceptionWindowAction,
            WorkspaceSubmissionReviewAction, WorkspaceCodeAction];
        var page = await PageAsync<AuditLog, AqWorkspaceSurveyPublicationHistoryItem>(
            (after, take, ct) => store.PageFormHistoryAsync(formId, actions, [], after, take, ct),
            formId, cursor, pageSize, ToWorkspacePublicationHistoryItem, token, "workspace-publication-history");
        if (!page.IsSuccess)
            return page;

        owner = await RequireWorkspacePublicationAuthorityAsync(formId, token);
        return owner.IsSuccess ? page : Failure<AqManagementPage<AqWorkspaceSurveyPublicationHistoryItem>>(owner.ErrorDetail!);
    }

    private static AqWorkspaceSurveyPublicationHistoryItem ToWorkspacePublicationHistoryItem(AuditLog row)
    {
        JsonElement metadata = default;
        if (row.MetadataJson is { } json)
        {
            try
            {
                using var document = JsonDocument.Parse(json);
                metadata = document.RootElement.Clone();
            }
            catch (JsonException)
            {
                // Older audit entries can still be displayed without their optional details.
            }
        }

        var kind = row.Action switch
        {
            WorkspacePublicationAction => "version-activated",
            WorkspaceReceptionWindowAction => "reception-window-changed",
            WorkspaceSubmissionReviewAction => "submission-review-changed",
            WorkspaceReceptionAction => Property("receptionOpen").ValueKind switch
            {
                JsonValueKind.True => "reception-opened",
                JsonValueKind.False => "reception-closed",
                _ => "reception-changed",
            },
            _ => Property("replaced").ValueKind switch
            {
                JsonValueKind.True => "link-replaced",
                JsonValueKind.False => "link-issued",
                _ => "link-issued-or-replaced",
            },
        };

        var versionId = Property("formVersionId");
        return new(row.Id, row.CreatedAt, kind, Number(Property("versionNo")),
            versionId.ValueKind == JsonValueKind.String && versionId.TryGetGuid(out var id) ? id : null,
            Number(Property("questionVersionNo")));

        JsonElement Property(string key) =>
            metadata.ValueKind == JsonValueKind.Object && metadata.TryGetProperty(key, out var value) ? value : default;
    }

    private static long? Number(JsonElement value) =>
        value.ValueKind == JsonValueKind.Number && value.TryGetInt64(out var number) && number > 0 ? number : null;
}
