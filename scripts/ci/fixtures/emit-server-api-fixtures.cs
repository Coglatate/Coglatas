#:property PublishAot=false
#:project ../../../src/Coglatas.Web/Coglatas.Web.csproj

using System.Net.Http.Json;
using Coglatas.Application.Auth;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Domain.Enums;
using Coglatas.Web.Models;

if (args is not [var directory] || Directory.Exists(directory) || File.Exists(directory))
    throw new ArgumentException("Specify a new output directory for contract fixtures.");

Directory.CreateDirectory(directory);
await WriteAsync("current-user-200.json", new CurrentUserResponse(
    Guid.Parse("1ef33e4b-ec67-4cae-8f6c-c72aac71bc94"), "Synthetic User", "user@example.invalid",
    default, UserStatus.Active, ["fixture:read"], null,
    [new(Guid.Parse("5f3e657a-2aee-4ec0-acb2-1c4d9ea403ab"), "Synthetic Workspace", null, default)]));
await WriteAsync("survey-templates-200-first.json", Page("First template", "opaque+/="));
await WriteAsync("survey-templates-200-last.json", Page("Final template", null));
await WriteAsync("survey-templates-400.json", Error(400, "validation_failed"));
await WriteAsync("survey-templates-403.json", Error(403, "forbidden"));

static ApiSuccessEnvelope<AqManagementPage<AqTemplateSummary>> Page(string title, string? cursor) =>
    new("fixture", new([new(Guid.Empty, "Workspace", title, 1, Guid.Empty)], cursor), []);

static ApiErrorEnvelope Error(int status, string code) =>
    new("fixture", new(code, "Synthetic response", null, [], false), "fixture", status);

async Task WriteAsync<T>(string name, T payload)
{
    using var content = JsonContent.Create(payload);
    await using var output = File.Open(Path.Combine(directory, name), FileMode.CreateNew);
    await content.CopyToAsync(output);
}
