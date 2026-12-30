using Coglatas.Web.Controllers;
using Microsoft.AspNetCore.Mvc.Controllers;
using Microsoft.AspNetCore.OpenApi;
using Microsoft.OpenApi;

namespace Coglatas.Web.OpenApi;

public sealed class AqBranchPreviewOpenApiOperationTransformer : IOpenApiOperationTransformer
{
    public Task TransformAsync(
        OpenApiOperation operation, OpenApiOperationTransformerContext context, CancellationToken cancellationToken)
    {
        if (context.Description.ActionDescriptor is not ControllerActionDescriptor action ||
            action.ControllerTypeInfo.AsType() != typeof(AqSurveyManagementController))
        {
            return Task.CompletedTask;
        }

        var schemaName = action.MethodInfo.Name switch
        {
            nameof(AqSurveyManagementController.PreviewCommonDraftBranches) => "AqCommonBranchPreviewRequest",
            nameof(AqSurveyManagementController.PreviewTargetDraftBranches) => "AqTargetBranchPreviewRequest",
            _ => null
        };
        if (schemaName is null)
        {
            return Task.CompletedTask;
        }

        var content = operation.RequestBody?.Content;
        if (content is null || !content.TryGetValue("application/json", out var json) ||
            json.Schema is not { Properties: { } sourceProperties } source ||
            !sourceProperties.TryGetValue("expectedDraftRevision", out var revision) ||
            !sourceProperties.TryGetValue("expectedCommonVersionId", out var commonVersion))
        {
            throw new InvalidOperationException("The AQ branch preview request is missing its generated JSON shape.");
        }

        var target = action.MethodInfo.Name == nameof(AqSurveyManagementController.PreviewTargetDraftBranches);
        var properties = new Dictionary<string, IOpenApiSchema>(sourceProperties)
        {
            ["expectedDraftRevision"] = NonNull(revision, "Positive revision of the reviewed draft."),
            ["layout"] = new OpenApiSchema
            {
                Type = JsonSchemaType.Object,
                Description = target
                    ? "Hypothetical branch layout for the target and its pinned common version."
                    : "Hypothetical branch layout. Omit this member to preview the saved rules."
            },
            ["expectedCommonVersionId"] = target
                ? NonNull(commonVersion, "Identifier of the pinned common version.")
                : new OpenApiSchema { Type = JsonSchemaType.Null, Description = "Omit this member or send null." }
        };
        var requiredFields = new HashSet<string>(source.Required ?? new HashSet<string>())
        {
            "expectedDraftRevision"
        };
        if (target)
        {
            requiredFields.Add("layout");
            requiredFields.Add("expectedCommonVersionId");
        }
        else
        {
            requiredFields.Remove("layout");
            requiredFields.Remove("expectedCommonVersionId");
        }

        var document = context.Document ??
            throw new InvalidOperationException("OpenAPI branch preview requires its document context.");
        document.AddComponent(schemaName, new OpenApiSchema
        {
            Type = source.Type,
            Properties = properties,
            Required = requiredFields,
            AdditionalPropertiesAllowed = source.AdditionalPropertiesAllowed
        });

        foreach (var media in content.Values.OfType<OpenApiMediaType>())
        {
            media.Schema = new OpenApiSchemaReference(schemaName, document);
        }
        return Task.CompletedTask;
    }

    private static OpenApiSchema NonNull(IOpenApiSchema source, string description) => new()
    {
        Type = source.Type & ~JsonSchemaType.Null,
        Format = source.Format,
        Pattern = source.Pattern,
        Description = description
    };
}
