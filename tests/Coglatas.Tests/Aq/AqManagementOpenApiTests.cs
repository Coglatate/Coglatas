using System.Reflection;
using System.Text.Json;
using Coglatas.Web.Controllers;
using Coglatas.Web.OpenApi;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.ApplicationParts;
using Microsoft.Extensions.DependencyInjection;

namespace Coglatas.Tests.Aq;

[Trait("Feature", "AQ")]
public sealed class AqManagementOpenApiTests
{
    private static readonly HttpClient Http = new();

    [Fact]
    public async Task PublishesOperatorResponsesWithWireStatusesEnvelopesAndQrMedia()
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Services.AddControllers().ConfigureApplicationPartManager(manager =>
        {
            manager.ApplicationParts.Clear();
            manager.ApplicationParts.Add(new OperatorControllers());
        });
        builder.Services.AddOpenApi(options =>
        {
            options.AddOperationTransformer<SecurityOpenApiOperationTransformer>();
            options.AddOperationTransformer<AqBranchPreviewOpenApiOperationTransformer>();
            options.AddSchemaTransformer<SecurityOpenApiSchemaTransformer>();
        });
        await using var host = builder.Build();
        host.MapControllers();
        host.MapOpenApi();
        await host.StartAsync();

        var documentUri = new Uri(new Uri(host.Urls.Single()), "/openapi/v1.json");
        using var document = JsonDocument.Parse(await Http.GetStringAsync(documentUri));
        var root = document.RootElement;
        var paths = root.GetProperty("paths");
        var operations = paths.EnumerateObject().SelectMany(path => path.Value.EnumerateObject()).ToArray();
        Assert.Equal(113, operations.Length);
        foreach (var operation in operations)
        {
            var responses = operation.Value.GetProperty("responses");
            Assert.NotEqual(responses.TryGetProperty("200", out _), responses.TryGetProperty("201", out _));
            Assert.True(JsonSchema(root, responses.GetProperty("400")).TryGetProperty("error", out _));
        }
        var sharing = paths.GetProperty("/api/v1/core/forms/{formId}/workspace-sharing");
        var sharingGet = EnvelopeData(root, sharing.GetProperty("get").GetProperty("responses"), "200");
        Assert.True(sharingGet.TryGetProperty("formId", out _));
        Assert.True(sharingGet.TryGetProperty("shareWithTeachers", out _));
        Assert.True(sharingGet.TryGetProperty("shareWithAdministrators", out _));
        Assert.True(sharingGet.TryGetProperty("revision", out _));
        var sharingPut = sharing.GetProperty("put");
        Assert.True(sharingPut.GetProperty("responses").TryGetProperty("409", out _));
        var sharingRequest = JsonSchema(root, sharingPut.GetProperty("requestBody"));
        Assert.True(sharingRequest.TryGetProperty("shareWithTeachers", out _));
        Assert.True(sharingRequest.TryGetProperty("shareWithAdministrators", out _));
        Assert.True(sharingRequest.TryGetProperty("expectedRevision", out _));
        var publishEvent = paths.GetProperty("/api/v1/core/events/{eventId}/publish")
            .GetProperty("post").GetProperty("responses");
        var publication = EnvelopeData(root, publishEvent, "200");
        Assert.True(publication.TryGetProperty("id", out _));
        Assert.True(publication.TryGetProperty("projectId", out _));
        Assert.True(publication.TryGetProperty("status", out _));
        Assert.True(JsonSchema(root, publishEvent.GetProperty("409")).TryGetProperty("error", out _));

        var presence = paths.GetProperty("/api/v1/core/workspaces/{workspaceId}/survey-forms/{formId}/editor-presence")
            .GetProperty("put");
        Assert.Equal(["connectionId", "questionKey", "saveState", "sequence"],
            JsonSchema(root, presence.GetProperty("requestBody")).EnumerateObject().Select(item => item.Name).Order());
        var presenceResponses = presence.GetProperty("responses");
        var presenceData = Resolve(root, JsonSchema(root, presenceResponses.GetProperty("200")).GetProperty("data"));
        var collaborator = Resolve(root, presenceData.GetProperty("items")).GetProperty("properties");
        Assert.Equal(["displayName", "questionKey", "saveState", "userId"],
            collaborator.EnumerateObject().Select(item => item.Name).Order());
        Assert.True(JsonSchema(root, presenceResponses.GetProperty("404")).TryGetProperty("error", out _));
        Assert.True(JsonSchema(root, presenceResponses.GetProperty("503")).TryGetProperty("error", out _));

        var targetPresence = paths.GetProperty("/api/v1/core/workspaces/{workspaceId}/survey-targets/{targetId}/editor-presence")
            .GetProperty("put").GetProperty("responses");
        Assert.True(JsonSchema(root, targetPresence.GetProperty("404")).TryGetProperty("error", out _));

        var workspacePublication = paths.GetProperty("/api/v1/core/forms/{formId}/workspace-publication");
        var workspacePublicationData = EnvelopeData(root, workspacePublication.GetProperty("get").GetProperty("responses"), "200");
        Assert.True(workspacePublicationData.TryGetProperty("formVersionId", out _));
        Assert.True(workspacePublicationData.TryGetProperty("versionNo", out _));
        Assert.True(workspacePublicationData.TryGetProperty("receptionOpen", out _));
        Assert.True(workspacePublicationData.TryGetProperty("hasActivePublicCode", out _));
        var publishWorkspace = workspacePublication.GetProperty("put");
        Assert.True(publishWorkspace.GetProperty("responses").TryGetProperty("409", out _));
        var publishWorkspaceRequest = JsonSchema(root, publishWorkspace.GetProperty("requestBody"));
        Assert.True(publishWorkspaceRequest.TryGetProperty("formVersionId", out _));
        Assert.True(publishWorkspaceRequest.TryGetProperty("expectedVersionNo", out _));
        Assert.True(publishWorkspaceRequest.TryGetProperty("headerReviewDigest", out _));
        Assert.True(workspacePublicationData.TryGetProperty("headerImageRef", out _));
        var headerReviewPath = paths.GetProperty("/api/v1/core/forms/{formId}/workspace-publication/header-review");
        var headerReview = EnvelopeData(root, headerReviewPath.GetProperty("get").GetProperty("responses"), "200");
        Assert.True(headerReview.TryGetProperty("reviewDigest", out _));
        Assert.True(headerReview.TryGetProperty("imageBase64", out _));
        var reception = paths.GetProperty("/api/v1/core/forms/{formId}/workspace-publication/reception").GetProperty("patch");
        Assert.True(reception.GetProperty("responses").TryGetProperty("409", out _));
        Assert.True(JsonSchema(root, reception.GetProperty("requestBody")).TryGetProperty("receptionOpen", out _));
        var workspaceHistory = paths.GetProperty("/api/v1/core/forms/{formId}/workspace-publication/history").GetProperty("get");
        var workspaceHistoryData = EnvelopeData(root, workspaceHistory.GetProperty("responses"), "200");
        Assert.True(workspaceHistoryData.TryGetProperty("items", out _));
        Assert.True(workspaceHistoryData.TryGetProperty("nextCursor", out _));

        var cataloguePath = paths.GetProperty("/api/v1/core/forms/{formId}/workspace-publication/response-catalogue");
        var catalogue = Resolve(root, JsonSchema(root, cataloguePath.GetProperty("get")
            .GetProperty("responses").GetProperty("200")).GetProperty("data"));
        Assert.Equal(["items", "matchingTotal", "total"],
            catalogue.GetProperty("required").EnumerateArray().Select(field => field.GetString()).Order());
        var cursor = catalogue.GetProperty("properties").GetProperty("nextCursor");
        Assert.Equal(["null", "string"], cursor.GetProperty("type").EnumerateArray().Select(type => type.GetString()).Order());
        var detailPath = paths.GetProperty("/api/v1/core/forms/{formId}/workspace-publication/responses/{responseId}");
        var detail = EnvelopeData(root, detailPath.GetProperty("get").GetProperty("responses"), "200");
        Assert.True(detail.TryGetProperty("versionId", out _));
        Assert.True(detail.TryGetProperty("versionNo", out _));
        Assert.True(detail.TryGetProperty("answers", out _));

        var receptionNotice = paths.GetProperty("/api/v1/core/events/{eventId}/reception-notice-subscription");
        var noticePreference = EnvelopeData(root, receptionNotice.GetProperty("get").GetProperty("responses"), "200");
        Assert.True(noticePreference.TryGetProperty("enabled", out _));
        Assert.True(noticePreference.TryGetProperty("available", out _));
        Assert.True(noticePreference.TryGetProperty("versionNo", out _));
        var noticeUpdate = receptionNotice.GetProperty("put");
        Assert.True(noticeUpdate.GetProperty("responses").TryGetProperty("409", out _));
        var noticeRequest = JsonSchema(root, noticeUpdate.GetProperty("requestBody"));
        Assert.True(noticeRequest.TryGetProperty("expectedVersionNo", out _));
        Assert.False(noticeRequest.TryGetProperty("userId", out _));

        var rollout = paths.GetProperty("/api/v1/core/survey-campaigns/{campaignId}/common-version-rollout/preview")
            .GetProperty("post");
        var rolloutRequest = JsonSchema(root, rollout.GetProperty("requestBody"));
        Assert.True(rolloutRequest.TryGetProperty("commonVersionId", out _));
        Assert.True(rolloutRequest.TryGetProperty("targetIds", out _));
        var rolloutResponses = rollout.GetProperty("responses");
        var rolloutPreview = EnvelopeData(root, rolloutResponses, "200");
        Assert.True(rolloutPreview.TryGetProperty("commonVersionNo", out _));
        Assert.True(rolloutPreview.TryGetProperty("targets", out _));
        Assert.True(JsonSchema(root, rolloutResponses.GetProperty("409")).TryGetProperty("error", out _));
        var confirmRollout = paths.GetProperty("/api/v1/core/survey-campaigns/{campaignId}/common-version-rollout/confirm")
            .GetProperty("post");
        var confirmRequest = JsonSchema(root, confirmRollout.GetProperty("requestBody"));
        Assert.True(confirmRequest.TryGetProperty("commonVersionId", out _));
        Assert.True(confirmRequest.TryGetProperty("targets", out _));
        var confirmed = EnvelopeData(root, confirmRollout.GetProperty("responses"), "200");
        Assert.True(confirmed.TryGetProperty("targets", out _));

        var forms = paths.GetProperty("/api/v1/core/forms");
        var create = forms.GetProperty("post").GetProperty("responses");
        Assert.False(create.TryGetProperty("200", out _));
        Assert.True(EnvelopeData(root, create, "201").TryGetProperty("versionNo", out _));
        Assert.True(JsonSchema(root, create.GetProperty("409")).TryGetProperty("error", out _));
        Assert.True(JsonSchema(root, create.GetProperty("413")).TryGetProperty("code", out _));
        Assert.True(create.GetProperty("415").GetProperty("content").TryGetProperty("application/problem+json", out _));
        var eventCatalogue = EnvelopeData(root, forms.GetProperty("get").GetProperty("responses"), "200");
        Assert.True(eventCatalogue.TryGetProperty("items", out _));
        Assert.True(eventCatalogue.TryGetProperty("createOwners", out _));
        var workspaceAccess = paths.GetProperty("/api/v1/core/forms/workspace-access")
            .GetProperty("get").GetProperty("responses");
        var accessProperties = EnvelopeData(root, workspaceAccess, "200").EnumerateObject().ToArray();
        Assert.Equal(["canManageTenantTemplates", "canManageWorkspaceTemplates", "canOpenCatalogue",
                "canSkipDefaultTemplate", "defaultTemplateAvailable", "defaultTemplateMode", "onlyOwnAuthoring"],
            accessProperties.Select(property => property.Name).Order(StringComparer.Ordinal));
        foreach (var property in accessProperties)
        {
            var expectedType = property.Name == "defaultTemplateMode" ? "string" : "boolean";
            var type = property.Value.GetProperty("type");
            if (type.ValueKind == JsonValueKind.Array)
                Assert.Contains(type.EnumerateArray(), value => value.GetString() == expectedType);
            else
                Assert.Equal(expectedType, type.GetString());
        }
        var eventCreationAccess = paths.GetProperty("/api/v1/core/projects/aq-event-creation-access")
            .GetProperty("get").GetProperty("responses");
        var eventAccessProperty = Assert.Single(EnvelopeData(root, eventCreationAccess, "200").EnumerateObject());
        Assert.Equal("canCreateEvent", eventAccessProperty.Name);
        Assert.Equal("boolean", eventAccessProperty.Value.GetProperty("type").GetString());
        var scopedCatalogue = paths.GetProperty("/api/v1/core/workspaces/{workspaceId}/scoped-survey-forms").GetProperty("get");
        foreach (var name in new[] { "ownerType", "ownerId" })
        {
            var ownerParameter = Assert.Single(scopedCatalogue.GetProperty("parameters").EnumerateArray(),
                parameter => parameter.GetProperty("name").GetString() == name);
            Assert.Equal("query", ownerParameter.GetProperty("in").GetString());
            Assert.True(ownerParameter.GetProperty("required").GetBoolean());
        }
        var scopedLifecycle = paths.GetProperty("/api/v1/core/workspaces/{workspaceId}/scoped-survey-forms/{formId}/lifecycle")
            .GetProperty("patch");
        Assert.Equal(["expectedRevision", "state"],
            JsonSchema(root, scopedLifecycle.GetProperty("requestBody")).EnumerateObject().Select(property => property.Name).Order());
        Assert.True(JsonSchema(root, scopedLifecycle.GetProperty("responses").GetProperty("409")).TryGetProperty("error", out _));
        var workspaceCatalogue = paths.GetProperty("/api/v1/core/workspaces/{workspaceId}/survey-forms").GetProperty("get");
        var sort = Assert.Single(workspaceCatalogue.GetProperty("parameters").EnumerateArray(),
            parameter => parameter.GetProperty("name").GetString() == "sort");
        Assert.Equal("query", sort.GetProperty("in").GetString());
        Assert.False(sort.TryGetProperty("required", out var requiredSort) && requiredSort.GetBoolean());
        var createdByMe = Assert.Single(workspaceCatalogue.GetProperty("parameters").EnumerateArray(),
            parameter => parameter.GetProperty("name").GetString() == "createdByMe");
        Assert.Equal("query", createdByMe.GetProperty("in").GetString());
        var creatorFilterType = createdByMe.GetProperty("schema").GetProperty("type");
        if (creatorFilterType.ValueKind == JsonValueKind.Array)
            Assert.Contains(creatorFilterType.EnumerateArray(), item => item.GetString() == "boolean");
        else
            Assert.Equal("boolean", creatorFilterType.GetString());
        var workspaceForms = workspaceCatalogue.GetProperty("responses");
        var workspaceForm = Resolve(root, EnvelopeData(root, workspaceForms, "200").GetProperty("items").GetProperty("items"));
        Assert.True(workspaceForm.GetProperty("properties").TryGetProperty("canPublishFirstVersion", out _));
        Assert.True(workspaceForm.GetProperty("properties").TryGetProperty("canReadHistory", out _));
        Assert.Equal("boolean", workspaceForm.GetProperty("properties").GetProperty("canManageOwnPublication").GetProperty("type").GetString());
        Assert.True(workspaceForm.GetProperty("properties").TryGetProperty("createdByCurrentActor", out _));
        Assert.True(workspaceForm.GetProperty("properties").TryGetProperty("createdAtUtc", out _));
        Assert.False(workspaceForm.GetProperty("properties").TryGetProperty("createdByUserId", out _));
        Assert.True(workspaceForm.GetProperty("properties").TryGetProperty("canEditPublishedMetadata", out _));
        var workspaceFormDetail = paths.GetProperty("/api/v1/core/workspaces/{workspaceId}/survey-forms/{formId}")
            .GetProperty("get").GetProperty("responses");
        var detailProperties = EnvelopeData(root, workspaceFormDetail, "200");
        Assert.True(detailProperties.TryGetProperty("id", out _));
        Assert.True(detailProperties.TryGetProperty("canPublishFirstVersion", out _));
        Assert.True(detailProperties.TryGetProperty("lifecycleRevision", out _));
        var lifecycle = paths.GetProperty("/api/v1/core/workspaces/{workspaceId}/survey-forms/{formId}/lifecycle").GetProperty("patch");
        var lifecycleBody = JsonSchema(root, lifecycle.GetProperty("requestBody"));
        Assert.Equal(["expectedRevision", "state"], lifecycleBody.EnumerateObject().Select(property => property.Name).Order());
        Assert.True(JsonSchema(root, lifecycle.GetProperty("responses").GetProperty("409")).TryGetProperty("requestId", out _));
        var metadata = paths.GetProperty("/api/v1/core/forms/{formId}/metadata").GetProperty("patch");
        var metadataBody = JsonSchema(root, metadata.GetProperty("requestBody"));
        Assert.True(metadataBody.TryGetProperty("expectedTitle", out _));
        Assert.True(metadataBody.TryGetProperty("expectedDescription", out _));
        Assert.True(metadataBody.TryGetProperty("expectedVersionNo", out _));
        var metadataResponses = metadata.GetProperty("responses");
        Assert.True(EnvelopeData(root, metadataResponses, "200").TryGetProperty("title", out _));
        Assert.True(metadataResponses.TryGetProperty("409", out _));
        const string formHistory = "/api/v1/core/forms/{formId}/history";
        var formHistoryPage = EnvelopeData(root, paths.GetProperty(formHistory).GetProperty("get").GetProperty("responses"), "200");
        var historyEntry = Resolve(root, formHistoryPage.GetProperty("items").GetProperty("items")).GetProperty("properties");
        Assert.True(historyEntry.TryGetProperty("actorRef", out _));
        Assert.True(historyEntry.TryGetProperty("publicationId", out _));
        Assert.False(historyEntry.TryGetProperty("metadataJson", out _));
        var historicalPublication = paths.GetProperty(formHistory + "/publications/{publicationId}")
            .GetProperty("get").GetProperty("responses");
        Assert.True(EnvelopeData(root, historicalPublication, "200").TryGetProperty("fields", out _));
        var templates = paths.GetProperty("/api/v1/core/survey-templates");
        Assert.True(EnvelopeData(root, templates.GetProperty("get").GetProperty("responses"), "200").TryGetProperty("items", out _));
        var publishTemplate = templates.GetProperty("post");
        Assert.True(EnvelopeData(root, publishTemplate.GetProperty("responses"), "201").TryGetProperty("versionId", out _));
        if (publishTemplate.TryGetProperty("parameters", out var publishParameters))
            Assert.DoesNotContain(publishParameters.EnumerateArray(), parameter => parameter.GetProperty("in").GetString() == "path");
        var publishVersion = paths.GetProperty("/api/v1/core/survey-templates/{templateId}/versions").GetProperty("post");
        var templateIdParameter = Assert.Single(publishVersion.GetProperty("parameters").EnumerateArray(),
            parameter => parameter.GetProperty("in").GetString() == "path");
        Assert.Equal("templateId", templateIdParameter.GetProperty("name").GetString());
        Assert.True(templateIdParameter.GetProperty("required").GetBoolean());
        var defaultTemplates = paths.GetProperty("/api/v1/core/forms/survey-template-defaults/{scopeType}/{scopeId}");
        var settings = EnvelopeData(root, defaultTemplates.GetProperty("get").GetProperty("responses"), "200");
        Assert.True(settings.TryGetProperty("effective", out _));
        Assert.True(settings.TryGetProperty("templateVersionId", out _));
        var updatePolicy = defaultTemplates.GetProperty("put");
        Assert.True(updatePolicy.GetProperty("responses").TryGetProperty("409", out _));
        Assert.True(JsonSchema(root, updatePolicy.GetProperty("requestBody")).TryGetProperty("expectedRevision", out _));

        foreach (var owner in new[] { "/api/v1/core/forms/{formId}", "/api/v1/core/survey-targets/{targetId}" })
        {
            var draft = paths.GetProperty(owner + "/question-draft");
            var readDraft = EnvelopeData(root, draft.GetProperty("get").GetProperty("responses"), "200");
            Assert.True(readDraft.TryGetProperty("revision", out _));
            Assert.True(readDraft.TryGetProperty("questions", out _));
            Assert.True(readDraft.TryGetProperty("archiveEnabled", out _));
            var updateDraft = draft.GetProperty("put");
            Assert.True(updateDraft.GetProperty("responses").TryGetProperty("409", out _));
            var draftRequest = JsonSchema(root, updateDraft.GetProperty("requestBody"));
            Assert.True(draftRequest.TryGetProperty("restoreFromVersionId", out _));
            Assert.True(draftRequest.TryGetProperty("archive", out _));
            var patchQuestion = paths.GetProperty(owner + "/question-draft/questions").GetProperty("patch");
            Assert.True(patchQuestion.GetProperty("responses").TryGetProperty("409", out _));
            var branchPreview = paths.GetProperty(owner + "/question-draft/branch-preview").GetProperty("post");
            var branchResponses = branchPreview.GetProperty("responses");
            Assert.True(branchResponses.TryGetProperty("409", out _));
            Assert.True(EnvelopeData(root, branchResponses, "200").TryGetProperty("reachedFields", out _));
            var target = owner == "/api/v1/core/survey-targets/{targetId}";
            var previewBody = branchPreview.GetProperty("requestBody");
            var previewContent = previewBody.GetProperty("content");
            var schemaName = target ? "AqTargetBranchPreviewRequest" : "AqCommonBranchPreviewRequest";
            Assert.True(previewBody.GetProperty("required").GetBoolean());
            foreach (var mediaType in new[] { "application/json", "application/*+json" })
            {
                var schemaRef = previewContent.GetProperty(mediaType).GetProperty("schema").GetProperty("$ref");
                Assert.Equal("#/components/schemas/" + schemaName, schemaRef.GetString());
            }
            var branchPreviewSchema = root.GetProperty("components").GetProperty("schemas").GetProperty(schemaName);
            string[] required = target ? ["expectedCommonVersionId", "expectedDraftRevision", "layout"] : ["expectedDraftRevision"];
            Assert.Equal(required, branchPreviewSchema.GetProperty("required").EnumerateArray().Select(property => property.GetString()).Order());
            var previewProperties = branchPreviewSchema.GetProperty("properties");
            Assert.Equal("object", previewProperties.GetProperty("layout").GetProperty("type").GetString());
            var revision = Resolve(root, previewProperties.GetProperty("expectedDraftRevision"));
            Assert.Equal("int64", revision.GetProperty("format").GetString());
            Assert.Equal(["integer", "string"], revision.GetProperty("type").EnumerateArray().Select(type => type.GetString()).Order());
            var commonVersion = Resolve(root, previewProperties.GetProperty("expectedCommonVersionId"));
            Assert.Equal(target ? "string" : "null", commonVersion.GetProperty("type").GetString());
            if (target)
            {
                Assert.Equal("uuid", commonVersion.GetProperty("format").GetString());
            }
            var answers = Resolve(root, previewProperties.GetProperty("answers"));
            Assert.Equal(["array", "null"], answers.GetProperty("type").EnumerateArray().Select(type => type.GetString()).Order());
            Assert.True(Resolve(root, answers.GetProperty("items")).GetProperty("properties").TryGetProperty("fieldKey", out _));
        }
        const string branchReviews = "/api/v1/core/forms/{formId}/branch-review-snapshots";
        var branchCollection = paths.GetProperty(branchReviews);
        var branchFreeze = branchCollection.GetProperty("post");
        Assert.True(JsonSchema(root, branchFreeze.GetProperty("requestBody")).TryGetProperty("expectedDraftRevision", out _));
        Assert.True(branchFreeze.GetProperty("responses").TryGetProperty("409", out _));
        Assert.True(EnvelopeData(root, branchCollection.GetProperty("get").GetProperty("responses"), "200")
            .TryGetProperty("items", out _));
        var snapshot = paths.GetProperty(branchReviews + "/{snapshotId}").GetProperty("get");
        Assert.True(EnvelopeData(root, snapshot.GetProperty("responses"), "200").TryGetProperty("fields", out _));
        var snapshotPreview = paths.GetProperty(branchReviews + "/{snapshotId}/preview").GetProperty("post");
        Assert.True(EnvelopeData(root, snapshotPreview.GetProperty("responses"), "200").TryGetProperty("reachedFields", out _));

        foreach (var ownerPath in new[] { "/api/v1/core/survey-targets/{targetId}", "/api/v1/core/forms/{formId}" })
        {
            var designCandidate = paths.GetProperty(ownerPath + "/design-image-candidates/{fileObjectId}/versions/{versionId}")
                .GetProperty("get").GetProperty("responses");
            var candidateMedia = designCandidate.GetProperty("200").GetProperty("content");
            Assert.True(candidateMedia.TryGetProperty("image/png", out _));
            Assert.True(candidateMedia.TryGetProperty("image/jpeg", out _));
            Assert.True(JsonSchema(root, designCandidate.GetProperty("404")).TryGetProperty("error", out _));
        }

        var workspaceAppearance = paths.GetProperty("/api/v1/core/workspaces/{workspaceId}/survey-appearance");
        var workspaceAppearanceData = EnvelopeData(root, workspaceAppearance.GetProperty("get").GetProperty("responses"), "200");
        Assert.True(workspaceAppearanceData.TryGetProperty("revision", out _));
        Assert.True(workspaceAppearanceData.TryGetProperty("sources", out _));
        Assert.True(workspaceAppearance.GetProperty("put").GetProperty("responses").TryGetProperty("409", out _));

        var eventAppearance = paths.GetProperty("/api/v1/core/events/{eventId}/survey-appearance");
        Assert.True(EnvelopeData(root, eventAppearance.GetProperty("get").GetProperty("responses"), "200")
            .TryGetProperty("revision", out _));
        var appearanceWrite = eventAppearance.GetProperty("put");
        Assert.True(JsonSchema(root, appearanceWrite.GetProperty("requestBody")).TryGetProperty("overrides", out _));
        Assert.True(appearanceWrite.GetProperty("responses").TryGetProperty("409", out _));
        var inheritedAppearance = paths.GetProperty("/api/v1/core/survey-targets/{targetId}/inherited-appearance")
            .GetProperty("get").GetProperty("responses");
        Assert.True(EnvelopeData(root, inheritedAppearance, "200").TryGetProperty("sources", out _));
        Assert.True(inheritedAppearance.TryGetProperty("409", out _));

        var pinnedAppearance = paths.GetProperty("/api/v1/core/survey-targets/{targetId}/pinned-appearance").GetProperty("get");
        var appearanceParameter = pinnedAppearance.GetProperty("parameters").EnumerateArray()
            .Single(parameter => parameter.GetProperty("name").GetString() == "expectedVersionNo");
        Assert.True(appearanceParameter.GetProperty("required").GetBoolean());
        var appearanceResponses = pinnedAppearance.GetProperty("responses");
        Assert.True(appearanceResponses.TryGetProperty("409", out _));
        var pinnedAppearanceProperties = EnvelopeData(root, appearanceResponses, "200");
        Assert.Equal(["headerImageRef", "targetVersionNo", "theme"],
            pinnedAppearanceProperties.EnumerateObject().Select(item => item.Name).Order());
        var eventHeaderReview = paths.GetProperty("/api/v1/core/survey-targets/{targetId}/header-review").GetProperty("get");
        Assert.True(EnvelopeData(root, eventHeaderReview.GetProperty("responses"), "200").TryGetProperty("reviewDigest", out _));
        var eventHeader = paths.GetProperty("/api/v1/core/survey-targets/{targetId}/header");
        Assert.True(JsonSchema(root, eventHeader.GetProperty("put").GetProperty("requestBody")).TryGetProperty("headerReviewDigest", out _));
        foreach (var method in new[] { "put", "delete" })
        {
            var publicationResponse = eventHeader.GetProperty(method).GetProperty("responses").GetProperty("200");
            var header = Resolve(root, JsonSchema(root, publicationResponse).GetProperty("data"));
            Assert.Equal("targetVersionNo", Assert.Single(header.GetProperty("required").EnumerateArray()).GetString());
            var image = header.GetProperty("properties").GetProperty("headerImageRef");
            Assert.Equal("uuid", image.GetProperty("format").GetString());
            Assert.Equal(["null", "string"], image.GetProperty("type").EnumerateArray().Select(type => type.GetString()).Order());
        }

        var graphVersions = paths.GetProperty("/api/v1/core/forms/{formId}/versions/{versionId}/branch-graphs");
        Assert.True(EnvelopeData(root, graphVersions.GetProperty("get").GetProperty("responses"), "200")
            .TryGetProperty("items", out _));
        var graphBind = graphVersions.GetProperty("post");
        Assert.True(JsonSchema(root, graphBind.GetProperty("requestBody")).TryGetProperty("expectedDraftRevision", out _));
        Assert.True(EnvelopeData(root, graphBind.GetProperty("responses"), "200").TryGetProperty("snapshotDigest", out _));

        var composition = paths.GetProperty("/api/v1/core/survey-targets/{targetId}/branch-review-composition");
        var compositionBinding = EnvelopeData(root, composition.GetProperty("get").GetProperty("responses"), "200");
        Assert.True(compositionBinding.TryGetProperty("supplementalVersionId", out _));
        Assert.True(compositionBinding.TryGetProperty("isPublicBranch", out _));
        var compositionPreview = composition.GetProperty("post");
        Assert.True(JsonSchema(root, compositionPreview.GetProperty("requestBody")).TryGetProperty("snapshotDigest", out _));
        var compositionResult = EnvelopeData(root, compositionPreview.GetProperty("responses"), "200");
        Assert.True(compositionResult.TryGetProperty("candidateSchemaDigest", out _));
        Assert.True(compositionResult.TryGetProperty("candidateVersions", out _));

        var branchPublication = paths.GetProperty("/api/v1/core/survey-targets/{targetId}/branch-publication")
            .GetProperty("post");
        var branchRequest = JsonSchema(root, branchPublication.GetProperty("requestBody"));
        Assert.Equal(["binding", "branchGraphVersionId", "candidateSchemaDigest", "candidateVersions", "confirmPublicPublication", "snapshotDigest"],
            branchRequest.EnumerateObject().Select(item => item.Name).Order());
        Assert.Equal(["commonVersionId", "supplementalVersionId"],
            Resolve(root, branchRequest.GetProperty("candidateVersions")).GetProperty("properties")
                .EnumerateObject().Select(item => item.Name).Order());
        var publicationResponses = branchPublication.GetProperty("responses");
        Assert.Equal(["branchGraphVersionId", "id", "schemaDigest", "targetVersionNo"],
            EnvelopeData(root, publicationResponses, "201").EnumerateObject().Select(item => item.Name).Order());
        Assert.True(publicationResponses.TryGetProperty("409", out _));

        var readiness = paths.GetProperty("/api/v1/core/events/{eventId}/program-readiness")
            .GetProperty("get").GetProperty("responses");
        var readinessData = EnvelopeData(root, readiness, "200");
        Assert.True(readinessData.TryGetProperty("expectedVersionNo", out _));
        Assert.True(readinessData.TryGetProperty("ready", out _));
        Assert.True(readinessData.TryGetProperty("issues", out _));
        Assert.True(JsonSchema(root, readiness.GetProperty("404")).TryGetProperty("requestId", out _));

        var health = paths.GetProperty("/api/v1/core/events/{eventId}/survey-capacity-health")
            .GetProperty("get").GetProperty("responses");
        Assert.Equal(["archived", "assignments", "campaigns", "capacityTotalsAgree", "cumulativeAcceptedCount", "feedback", "openModerationReports", "reception", "targets"],
            EnvelopeData(root, health, "200").EnumerateObject().Select(property => property.Name).Order());
        Assert.True(JsonSchema(root, health.GetProperty("404")).TryGetProperty("requestId", out _));

        const string presentations = "/api/v1/core/events/{eventId}/presentations";
        var preview = paths.GetProperty(presentations + "/import-preview").GetProperty("post");
        var multipart = preview.GetProperty("requestBody").GetProperty("content").GetProperty("multipart/form-data");
        var previewSchema = Resolve(root, multipart.GetProperty("schema"));
        Assert.False(previewSchema.GetProperty("additionalProperties").GetBoolean());
        var fileProperty = Assert.Single(previewSchema.GetProperty("properties").EnumerateObject());
        Assert.Equal("file", fileProperty.Name, StringComparer.OrdinalIgnoreCase);
        Assert.Contains(fileProperty.Name, previewSchema.GetProperty("required").EnumerateArray().Select(value => value.GetString()));
        Assert.True(EnvelopeData(root, preview.GetProperty("responses"), "200").TryGetProperty("proposedAssignments", out _));
        var commit = paths.GetProperty(presentations + "/import-commit").GetProperty("post").GetProperty("responses");
        Assert.True(EnvelopeData(root, commit, "200").TryGetProperty("assignmentsApplied", out _));
        Assert.True(JsonSchema(root, commit.GetProperty("409")).TryGetProperty("error", out _));

        foreach (var operatorPath in new[] { "/api/v1/core/survey-campaigns/{campaignId}", "/api/v1/core/survey-targets/{targetId}" })
        {
            var read = paths.GetProperty(operatorPath).GetProperty("get").GetProperty("responses");
            var capacity = Resolve(root, EnvelopeData(root, read, "200").GetProperty("responseCapacity"));
            const string name = "cumulativeAcceptedCount";
            var schema = capacity.GetProperty("properties").GetProperty(name);
            var type = schema.GetProperty("type");
            if (type.ValueKind == JsonValueKind.Array)
                Assert.Contains(type.EnumerateArray(), item => item.GetString() == "string");
            else
                Assert.Equal("string", type.GetString());
            if (capacity.TryGetProperty("required", out var required))
                Assert.DoesNotContain(required.EnumerateArray(), item => item.GetString() == name);
        }

        var rotate = paths.GetProperty("/api/v1/core/events/{eventId}/program-code/rotate")
            .GetProperty("post").GetProperty("responses");
        Assert.True(EnvelopeData(root, rotate, "200").TryGetProperty("entryRef", out _));
        var programQrOperation = paths.GetProperty("/api/v1/core/events/{eventId}/program-code/qr-export").GetProperty("get");
        Assert.Contains(programQrOperation.GetProperty("parameters").EnumerateArray(), item =>
            item.GetProperty("name").GetString() == "layout" && item.GetProperty("in").GetString() == "query");
        var programQr = programQrOperation.GetProperty("responses").GetProperty("200").GetProperty("content");
        Assert.Equal(["application/pdf", "image/png", "image/svg+xml"],
            programQr.EnumerateObject().Select(item => item.Name).Order(StringComparer.Ordinal));
        foreach (var programImage in programQr.EnumerateObject())
            Assert.Equal("binary", Resolve(root, programImage.Value.GetProperty("schema")).GetProperty("format").GetString());
        foreach (var path in new[] { "/api/v1/core/events/{eventId}/program-code/qr-history", "/api/v1/core/survey-campaigns/{campaignId}/qr-history" })
        {
            var history = paths.GetProperty(path).GetProperty("get").GetProperty("responses");
            var historyData = EnvelopeData(root, history, "200");
            var historyRow = Resolve(root, historyData.GetProperty("items").GetProperty("items")).GetProperty("properties");
            Assert.True(historyRow.TryGetProperty("actorRef", out _));
            Assert.True(historyRow.TryGetProperty("codeGenerationRefs", out _));
            Assert.True(historyData.TryGetProperty("nextCursor", out _));
        }
        var programShare = paths.GetProperty("/api/v1/core/events/{eventId}/program-code/qr-share")
            .GetProperty("get").GetProperty("responses");
        Assert.True(EnvelopeData(root, programShare, "200").TryGetProperty("programUrl", out _));
        var share = paths.GetProperty("/api/v1/core/survey-campaigns/{campaignId}/qr-share")
            .GetProperty("get").GetProperty("responses");
        var shareData = EnvelopeData(root, share, "200");
        Assert.True(shareData.TryGetProperty("title", out _));
        Assert.True(shareData.TryGetProperty("surveyUrl", out _));
        Assert.True(shareData.TryGetProperty("pngBase64", out _));
        Assert.Equal("uuid", shareData.GetProperty("codeGenerationRef").GetProperty("format").GetString());
        var copy = paths.GetProperty("/api/v1/core/survey-campaigns/{campaignId}/targets/{targetId}/link-copy")
            .GetProperty("post");
        var copyRequest = JsonSchema(root, copy.GetProperty("requestBody"));
        Assert.Equal("codeGenerationRef", Assert.Single(copyRequest.EnumerateObject()).Name);
        Assert.Equal("uuid", copyRequest.GetProperty("codeGenerationRef").GetProperty("format").GetString());
        var copyResponses = copy.GetProperty("responses");
        var copyEnvelope = JsonSchema(root, copyResponses.GetProperty("200"));
        Assert.Equal("boolean", Resolve(root, copyEnvelope.GetProperty("data")).GetProperty("type").GetString());
        Assert.True(JsonSchema(root, copyResponses.GetProperty("404")).TryGetProperty("error", out _));
        var qr = paths.GetProperty("/api/v1/core/survey-campaigns/{campaignId}/qr-export")
            .GetProperty("get").GetProperty("responses");
        var media = qr.GetProperty("200").GetProperty("content");
        Assert.Equal(["application/pdf", "image/png", "image/svg+xml"],
            media.EnumerateObject().Select(item => item.Name).Order(StringComparer.Ordinal));
        foreach (var item in media.EnumerateObject())
        {
            var schema = Resolve(root, item.Value.GetProperty("schema"));
            Assert.Equal("string", schema.GetProperty("type").GetString());
            Assert.Equal("binary", schema.GetProperty("format").GetString());
        }
        Assert.True(JsonSchema(root, qr.GetProperty("413")).TryGetProperty("error", out _));
        var selectedQr = paths.GetProperty("/api/v1/core/survey-campaigns/{campaignId}/qr-export/selected").GetProperty("get");
        var targets = Assert.Single(selectedQr.GetProperty("parameters").EnumerateArray(),
            parameter => parameter.GetProperty("name").GetString() == "targetIds");
        Assert.Equal("query", targets.GetProperty("in").GetString());
        Assert.True(targets.GetProperty("required").GetBoolean());
        Assert.Equal("uuid", targets.GetProperty("schema").GetProperty("items").GetProperty("format").GetString());
        var selectedResponses = selectedQr.GetProperty("responses");
        Assert.Equal("application/pdf", Assert.Single(selectedResponses.GetProperty("200").GetProperty("content").EnumerateObject()).Name);
        Assert.True(JsonSchema(root, selectedResponses.GetProperty("404")).TryGetProperty("error", out _));
        Assert.True(JsonSchema(root, selectedResponses.GetProperty("413")).TryGetProperty("error", out _));
    }

    private static JsonElement EnvelopeData(JsonElement root, JsonElement responses, string status)
    {
        var envelope = JsonSchema(root, responses.GetProperty(status));
        Assert.True(envelope.TryGetProperty("requestId", out _));
        Assert.True(envelope.TryGetProperty("warnings", out _));
        return Resolve(root, envelope.GetProperty("data")).GetProperty("properties");
    }

    private static JsonElement JsonSchema(JsonElement root, JsonElement response) =>
        Resolve(root, response.GetProperty("content").GetProperty("application/json").GetProperty("schema"))
            .GetProperty("properties");

    private static JsonElement Resolve(JsonElement root, JsonElement schema)
    {
        if (schema.TryGetProperty("$ref", out var reference))
        {
            var component = root.GetProperty("components").GetProperty("schemas")
                .GetProperty(reference.GetString()!.Split('/')[^1]);
            return Resolve(root, component);
        }
        if (schema.TryGetProperty("oneOf", out var variants))
        {
            var dto = Assert.Single(variants.EnumerateArray(), item => item.TryGetProperty("$ref", out _));
            Assert.Contains(variants.EnumerateArray(), item =>
                item.TryGetProperty("type", out var type) && type.GetString() == "null");
            return Resolve(root, dto);
        }
        return schema;
    }

    private sealed class OperatorControllers : ApplicationPart, IApplicationPartTypeProvider
    {
        public override string Name => "AQ operator controllers";

        public IEnumerable<TypeInfo> Types =>
        [
            typeof(AqSurveyManagementController).GetTypeInfo(),
            typeof(AqWorkspaceEditorPresenceController).GetTypeInfo(),
            typeof(AqRosterImportController).GetTypeInfo(),
            typeof(AqSurveyEntryCodesController).GetTypeInfo()
        ];
    }
}
