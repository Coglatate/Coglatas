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
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record AqCommonVersionRolloutConfirmRequest(Guid? CommonVersionId, AqCommonVersionRolloutSelection?[]? Targets);
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record AqCommonVersionRolloutSelection(Guid TargetId, long TargetVersionNo, Guid CurrentCommonVersionId);
public sealed record AqCommonVersionRolloutConfirmedTarget(Guid TargetId, long TargetVersionNo);
public sealed record AqCommonVersionRolloutResult(Guid CommonVersionId, IReadOnlyList<AqCommonVersionRolloutConfirmedTarget> Targets);

public sealed partial class AqSurveyManagementService
{
    private const string CompatibleCommonRepinAction = "aq.target.common-version.publish";
    private sealed record CommonVersionRolloutItem(SurveyTarget Target, PublishedSurveySchema Composition,
        AqCommonVersionRolloutTarget Review);
    private sealed record CommonVersionRolloutPlan(EventScope Scope, FormVersion Next, IReadOnlyList<CommonVersionRolloutItem> Items);

    public async Task<Result<AqCommonVersionRolloutPreview>> PreviewCommonVersionRolloutAsync(
        Guid campaignId, AqCommonVersionRolloutPreviewRequest request, CancellationToken cancellationToken)
    {
        var prepared = await PrepareCommonVersionRolloutAsync(campaignId, request.CommonVersionId, request.TargetIds, null, cancellationToken);
        if (!prepared.IsSuccess)
            return Failure<AqCommonVersionRolloutPreview>(prepared.ErrorDetail!);

        var plan = prepared.Value!;
        return Success(new AqCommonVersionRolloutPreview(plan.Next.Id, plan.Next.Number,
            plan.Items.Select(item => item.Review).ToArray()));
    }

    public Task<Result<AqCommonVersionRolloutResult>> ConfirmCommonVersionRolloutAsync(
        Guid campaignId, AqCommonVersionRolloutConfirmRequest request, CancellationToken cancellationToken) =>
        store.WriteAsync(async token =>
        {
            var prepared = await PrepareCommonVersionRolloutAsync(campaignId, request.CommonVersionId, null,
                request.Targets ?? [], token);
            if (!prepared.IsSuccess)
                return Failure<AqCommonVersionRolloutResult>(prepared.ErrorDetail!);

            var plan = prepared.Value!;
            var ordered = plan.Items.OrderBy(item => item.Target.Id).ToArray();
            foreach (var item in ordered)
                store.Add(item.Composition);
            await store.FlushAsync(token);
            foreach (var item in ordered)
            {
                item.Target.Publish(item.Review.TargetVersionNo, item.Composition);
                await AuditAsync(plan.Scope.Actor, CompatibleCommonRepinAction, item.Target.Id, token,
                    new Dictionary<string, object?>
                    {
                        ["previousCommonVersionId"] = item.Review.CurrentCommonVersionId,
                        ["commonVersionId"] = plan.Next.Id
                    });
            }

            return Success(new AqCommonVersionRolloutResult(plan.Next.Id, plan.Items.Select(item =>
                new AqCommonVersionRolloutConfirmedTarget(item.Target.Id, item.Target.VersionNo)).ToArray()));
        }, cancellationToken);

    private async Task<Result<CommonVersionRolloutPlan>> PrepareCommonVersionRolloutAsync(Guid campaignId,
        Guid? commonVersionId, Guid[]? targetIds, AqCommonVersionRolloutSelection?[]? confirmation, CancellationToken cancellationToken)
    {
        var scoped = await RequireCampaignAsync(campaignId, Manage, cancellationToken);
        if (!scoped.IsSuccess)
            return Failure<CommonVersionRolloutPlan>(scoped.ErrorDetail!);

        if (confirmation is not null)
        {
            if (confirmation.Any(item => item is null || item.TargetVersionNo <= 0 || item.CurrentCommonVersionId == Guid.Empty))
                return Invalid<CommonVersionRolloutPlan>("Supply the reviewed revision and current version of each target.");
            targetIds = confirmation.Select(item => item!.TargetId).ToArray();
        }

        if (commonVersionId is not { } versionId || versionId == Guid.Empty ||
            targetIds is not { Length: > 0 and <= AssignmentLimit } ||
            targetIds.Contains(Guid.Empty) || targetIds.Distinct().Count() != targetIds.Length)
        {
            return Invalid<CommonVersionRolloutPlan>("Select a published common version and a bounded, distinct set of survey targets.");
        }
        var reviewed = confirmation?.ToDictionary(item => item!.TargetId);

        var (scope, campaign) = scoped.Value;
        var authorizedForm = await RequireFormAsync(campaign.FormDefinitionId, cancellationToken);
        if (!authorizedForm.IsSuccess)
            return Failure<CommonVersionRolloutPlan>(authorizedForm.ErrorDetail!);

        var targets = await store.PageAsync<SurveyTarget>(target => target.CampaignId == campaign.Id &&
            target.TenantId == campaign.TenantId && target.EventId == campaign.EventId && Enumerable.Contains(targetIds, target.Id),
            null, targetIds.Length, cancellationToken);
        var next = await store.FindCommonVersionAsync(campaign.FormDefinitionId, versionId, cancellationToken);
        if (targets.Count != targetIds.Length || next is null)
            return NotFound<CommonVersionRolloutPlan>();

        if (!await store.AnyAsync<EventFeedbackSettings>(settings => settings.EventId == scope.Event.Id, cancellationToken))
            return Conflict<CommonVersionRolloutPlan>("Configure the Event reception first.");

        var presentationIds = targets.Select(target => target.PresentationId).ToArray();
        var presentations = (await store.PageAsync<Presentation>(presentation => presentation.EventId == scope.Event.Id &&
            Enumerable.Contains(presentationIds, presentation.Id), null, targetIds.Length, cancellationToken)).ToDictionary(item => item.Id);
        var schemaIds = targets.Select(target => target.PublishedSchemaId).OfType<Guid>().ToArray();
        var currentSchemas = (await store.PageAsync<PublishedSurveySchema>(schema => Enumerable.Contains(schemaIds, schema.Id),
            null, targetIds.Length, cancellationToken)).ToDictionary(schema => schema.Id);
        var targetsById = targets.ToDictionary(target => target.Id);
        var previousVersions = new Dictionary<Guid, FormVersion?>();
        var items = new List<CommonVersionRolloutItem>(targetIds.Length);
        foreach (var targetId in targetIds)
        {
            var target = targetsById[targetId];
            var expected = reviewed?.GetValueOrDefault(targetId);
            if (expected is not null && CheckVersion<CommonVersionRolloutPlan>(target.VersionNo, expected.TargetVersionNo) is { } stale)
                return stale;
            if (!presentations.TryGetValue(target.PresentationId, out var presentation))
                return NotFound<CommonVersionRolloutPlan>();
            if (target.PublishedSchemaId is not { } schemaId || !currentSchemas.TryGetValue(schemaId, out var current) ||
                current.SurveyTargetId != target.Id || current.BranchSnapshotJson is not null)
            {
                return Conflict<CommonVersionRolloutPlan>("Rollout requires a current linear publication for every selected target.");
            }
            if (expected is not null && expected.CurrentCommonVersionId != current.FormVersionId)
                return Failure<CommonVersionRolloutPlan>(new("RowVersionConflict", "Reload the current record before updating it."));

            if (!previousVersions.TryGetValue(current.FormVersionId, out var previous))
            {
                previous = await store.FindCommonVersionAsync(campaign.FormDefinitionId, current.FormVersionId, cancellationToken);
                previousVersions.Add(current.FormVersionId, previous);
            }
            if (previous is null || !IsForwardCompatible(previous, next))
                return Conflict<CommonVersionRolloutPlan>("Rollout requires a later compatible common publication for every selected target.");

            var additional = await store.FindPublishedAdditionalVersionAsync(target.Id, current.TargetQuestionSetVersionId, cancellationToken);
            if (additional is null)
                return Conflict<CommonVersionRolloutPlan>("The target's published additional questions could not be read.");
            PublishedSurveySchema? composition;
            try
            {
                // Avoid issuing a new public reference for compositions discarded after preview.
                var versionRef = expected is null ? current.VersionRef : NewOpaqueToken();
                composition = BuildRepinComposition(target, current, next, additional, versionRef);
            }
            catch (ArgumentException)
            {
                return Conflict<CommonVersionRolloutPlan>("The proposed publication could not be composed for every selected target.");
            }
            if (composition is null)
                return Conflict<CommonVersionRolloutPlan>("The current published design could not be preserved.");

            items.Add(new(target, composition, new(target.Id, presentation.Id, presentation.Title,
                target.VersionNo, previous.Id, previous.Number)));
        }

        return Success(new CommonVersionRolloutPlan(scope, next, items));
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
        var action = compatible ? CompatibleCommonRepinAction : "aq.target.common-version.publish-unlinked";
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
