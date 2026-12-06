using System.Text.Json;
using System.Text.Json.Serialization;
using Coglatas.Application.Common;
using Coglatas.Domain.Entities;

namespace Coglatas.Application.Forms.SurveyManagement;

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record AqCommonVersionRolloutPreviewRequest(Guid? CommonVersionId, Guid[]? TargetIds);
public sealed record AqCommonVersionRolloutTarget(Guid TargetId, Guid PresentationId, string PresentationTitle,
    long TargetVersionNo, Guid CurrentCommonVersionId, int CurrentCommonVersionNo);
public sealed record AqCommonVersionRolloutPreview(Guid CommonVersionId, int CommonVersionNo,
    IReadOnlyList<AqCommonVersionRolloutTarget> Targets);

public sealed partial class AqSurveyManagementService
{
    public async Task<Result<AqCommonVersionRolloutPreview>> PreviewCommonVersionRolloutAsync(
        Guid campaignId, AqCommonVersionRolloutPreviewRequest request, CancellationToken cancellationToken)
    {
        var scoped = await RequireCampaignAsync(campaignId, Manage, cancellationToken);
        if (!scoped.IsSuccess)
            return Failure<AqCommonVersionRolloutPreview>(scoped.ErrorDetail!);

        if (request.CommonVersionId is not { } versionId || versionId == Guid.Empty ||
            request.TargetIds is not { Length: > 0 and <= AssignmentLimit } targetIds ||
            targetIds.Contains(Guid.Empty) || targetIds.Distinct().Count() != targetIds.Length)
        {
            return Invalid<AqCommonVersionRolloutPreview>("Select a published common version and a bounded, distinct set of survey targets.");
        }

        var (scope, campaign) = scoped.Value;
        var authorizedForm = await RequireFormAsync(campaign.FormDefinitionId, cancellationToken);
        if (!authorizedForm.IsSuccess)
            return Failure<AqCommonVersionRolloutPreview>(authorizedForm.ErrorDetail!);

        var targets = await store.PageAsync<SurveyTarget>(target => target.CampaignId == campaign.Id &&
            target.TenantId == campaign.TenantId && target.EventId == campaign.EventId && targetIds.Contains(target.Id),
            null, targetIds.Length, cancellationToken);
        var next = await store.FindCommonVersionAsync(campaign.FormDefinitionId, versionId, cancellationToken);
        if (targets.Count != targetIds.Length || next is null)
            return NotFound<AqCommonVersionRolloutPreview>();

        if (!await store.AnyAsync<EventFeedbackSettings>(settings => settings.EventId == scope.Event.Id, cancellationToken))
            return Conflict<AqCommonVersionRolloutPreview>("Configure the Event reception first.");

        var presentationIds = targets.Select(target => target.PresentationId).ToArray();
        var presentations = (await store.PageAsync<Presentation>(presentation => presentation.EventId == scope.Event.Id &&
            presentationIds.Contains(presentation.Id), null, targetIds.Length, cancellationToken)).ToDictionary(item => item.Id);
        var schemaIds = targets.Select(target => target.PublishedSchemaId).OfType<Guid>().ToArray();
        var currentSchemas = (await store.PageAsync<PublishedSurveySchema>(schema => schemaIds.Contains(schema.Id),
            null, targetIds.Length, cancellationToken)).ToDictionary(schema => schema.Id);
        var targetsById = targets.ToDictionary(target => target.Id);
        var previousVersions = new Dictionary<Guid, FormVersion?>();
        var items = new List<AqCommonVersionRolloutTarget>(targetIds.Length);
        foreach (var targetId in targetIds)
        {
            var target = targetsById[targetId];
            if (!presentations.TryGetValue(target.PresentationId, out var presentation))
                return NotFound<AqCommonVersionRolloutPreview>();
            if (target.PublishedSchemaId is not { } schemaId || !currentSchemas.TryGetValue(schemaId, out var current) ||
                current.SurveyTargetId != target.Id || current.BranchSnapshotJson is not null)
            {
                return Conflict<AqCommonVersionRolloutPreview>("Preview requires a current linear publication for every selected target.");
            }

            if (!previousVersions.TryGetValue(current.FormVersionId, out var previous))
            {
                previous = await store.FindCommonVersionAsync(campaign.FormDefinitionId, current.FormVersionId, cancellationToken);
                previousVersions.Add(current.FormVersionId, previous);
            }
            if (previous is null || !IsForwardCompatible(previous, next))
                return Conflict<AqCommonVersionRolloutPreview>("Preview requires a later compatible common publication for every selected target.");

            var additional = await store.FindPublishedAdditionalVersionAsync(target.Id, current.TargetQuestionSetVersionId, cancellationToken);
            if (additional is null)
                return Conflict<AqCommonVersionRolloutPreview>("The target's published additional questions could not be read.");
            try
            {
                // The composition is discarded. Use the current reference to avoid creating a new public reference during preview.
                if (BuildRepinComposition(target, current, next, additional, current.VersionRef) is null)
                    return Conflict<AqCommonVersionRolloutPreview>("The current published design could not be preserved.");
            }
            catch (ArgumentException)
            {
                return Conflict<AqCommonVersionRolloutPreview>("The proposed publication could not be composed for every selected target.");
            }

            items.Add(new(target.Id, presentation.Id, presentation.Title, target.VersionNo, previous.Id, previous.Number));
        }

        return Success(new AqCommonVersionRolloutPreview(next.Id, next.Number, items));
    }

    private async Task<Result<AqTargetSummary>> RepinCommonVersionAsync(
        EventScope scope, SurveyTarget target, EventFeedbackSettings settings, Guid versionId,
        AqUpdateTargetRequest request, CancellationToken token)
    {
        if (versionId == Guid.Empty || request.Enabled is not null || request.ResultsStopped is not null || request.ResponseCapacity is not null ||
            request.ReceptionStopped is not null || request.RequiresConfirmation is not null ||
            request.StartAt.ValueKind != JsonValueKind.Undefined || request.EndAt.ValueKind != JsonValueKind.Undefined)
        {
            return Invalid<AqTargetSummary>("Select the common version separately from target reception and result settings.");
        }

        var current = await CurrentPublicationAsync(target, token);
        if (current is null)
            return Conflict<AqTargetSummary>("The target has no current published common version.");
        if (current.FormVersionId == versionId)
            return Success(ToTarget(target, current, settings));

        var next = await store.FindCommonVersionAsync(target.FormDefinitionId, versionId, token);
        if (next is null)
            return NotFound<AqTargetSummary>();
        var previous = await store.FindCommonVersionAsync(target.FormDefinitionId, current.FormVersionId, token);
        var additional = await store.FindPublishedAdditionalVersionAsync(target.Id, current.TargetQuestionSetVersionId, token);
        if (previous is null || additional is null || next.Number <= previous.Number)
            return Conflict<AqTargetSummary>("The replacement must be a later publication of the same common form.");

        var compatible = IsForwardCompatible(previous, next);
        if (!compatible && (!request.AcceptIncompatiblePublication || next.CompatibilityChangeReason is null ||
            next.Fields.Any(field => field.CompatiblePreviousFieldId is not null || field.CompatibilityRootFieldId is not null)))
        {
            return Conflict<AqTargetSummary>("Confirm the reviewed replacement publication without analytical compatibility.");
        }

        var composition = BuildRepinComposition(target, current, next, additional, NewOpaqueToken());
        if (composition is null)
            return Conflict<AqTargetSummary>("The current published design could not be preserved.");
        store.Add(composition);
        await store.FlushAsync(token);
        target.Publish(request.ExpectedVersionNo, composition);
        var action = compatible ? "aq.target.common-version.publish" : "aq.target.common-version.publish-unlinked";
        await AuditAsync(scope.Actor, action, target.Id, token, compatible ? null :
            new Dictionary<string, object?> { ["previousCommonVersionId"] = previous.Id, ["commonVersionId"] = next.Id });
        return Success(ToTarget(target, composition, settings));
    }

    private PublishedSurveySchema? BuildRepinComposition(SurveyTarget target, PublishedSurveySchema previous,
        FormVersion next, TargetQuestionSetVersion additional, string versionRef)
    {
        var composition = PublishedSurveySchema.Compose(target, next, additional, versionRef, clock.UtcNow);
        return TryCarryPublishedDesign(target, previous, composition) ? composition : null;
    }

    private static bool TryCarryPublishedDesign(SurveyTarget target, PublishedSurveySchema previous, PublishedSurveySchema next,
        FormDesignPreset? replacementPreset = null)
    {
        if (previous.BranchSnapshotJson is not null)
            return false;

        try
        {
            PublishedSurveyAppearance.CarryForward(target, previous, next, replacementPreset);
            return true;
        }
        catch (Exception exception) when (exception is ArgumentException or JsonException or InvalidOperationException)
        {
            return false;
        }
    }

    private static bool IsForwardCompatible(FormVersion prior, FormVersion next)
    {
        if (next.Number <= prior.Number || next.Fields.Count != prior.Fields.Count)
            return false;

        var previous = prior.Fields.ToDictionary(field => field.FieldKey, StringComparer.Ordinal);
        return next.Fields.All(field => previous.TryGetValue(field.FieldKey, out var preceding) &&
            field.CompatiblePreviousFieldId is not null &&
            field.CompatibilityRootFieldId == (preceding.CompatibilityRootFieldId ?? preceding.Id) &&
            preceding.IsCompatibleCorrectionOf(field.ToSurveyField()));
    }
}
