using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json;
using System.Xml.Linq;
using Coglatas.Application.SurveyFeedback;
using Coglatas.Application.Realtime;
using Coglatas.Web.Controllers;

namespace Coglatas.Tests.SecurityArchitecture;

public sealed class SecurityArchitectureApiInventoryTests
{
    private const int PreAqProtectedHttpEndpointCount = 387;
    private const int SharedRegistrationProtectedEndpointCount = 5;

    private static readonly (Type Controller, int EndpointCount)[] AqProtectedControllers =
    [
        (typeof(AqRosterImportController), 2),
        (typeof(AqSurveyEntryCodesController), 14),
        (typeof(AqSurveyManagementController), 95),
        (typeof(AqWorkspaceEditorPresenceController), 2),
        (typeof(FeedbackCsvController), 12),
        (typeof(FeedbackInvitationsController), 8),
        (typeof(FeedbackModerationController), 9),
        (typeof(FeedbackNotesController), 4),
        (typeof(PresentationFeedbackController), 6)
    ];

    internal static int ExpectedProtectedHttpEndpointCount =>
        PreAqProtectedHttpEndpointCount + SharedRegistrationProtectedEndpointCount +
        AqProtectedControllers.Sum(controller => controller.EndpointCount);

    [Fact]
    public async Task ActualComposedHostInventoryPreservesAnonymousAndProtectedMetadataWithoutAcceptance() =>
        await ObserveAsync();

    internal static async Task<JsonElement> ObserveAsync(bool savePrivateOutput = true)
    {
        var directory = Path.Combine(Path.GetTempPath(), "coglatas-sec-arch-inventory-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(directory);
        try
        {
            var root = FindRepositoryRoot();
            var frameworkDirectory = new DirectoryInfo(AppContext.BaseDirectory);
            var webAssembly = Path.Combine(root, "src/Coglatas.Web/bin", frameworkDirectory.Parent!.Name,
                frameworkDirectory.Name, "Coglatas.Web.dll");
            var binding = await SecurityArchitectureInventoryAssemblyBinding.CaptureAsync(typeof(AuthController).Assembly, webAssembly);
            var start = new ProcessStartInfo("dotnet")
            {
                WorkingDirectory = directory, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardOutput = true, RedirectStandardError = true
            };
            start.ArgumentList.Add(webAssembly);
            foreach (var argument in new[] { "--AvMigContractVerify", "true", "--AvMigContractPolicy",
                         Path.Combine(root, "docs/migration/avalonia/p0-api-boundary.json"),
                         "--AvMigContractInventoryDirectory", directory })
                start.ArgumentList.Add(argument);
            var inherited = new Dictionary<string, string?>();
            foreach (var key in new[] { "PATH", "SystemRoot", "WINDIR", "TEMP", "TMP", "DOTNET_ROOT", "HOME" })
                inherited[key] = Environment.GetEnvironmentVariable(key);
            start.Environment.Clear();
            foreach (var (key, value) in inherited)
                if (value is not null) start.Environment[key] = value;
            foreach (var (key, value) in new Dictionary<string, string>
            {
                ["DOTNET_CLI_TELEMETRY_OPTOUT"] = "1", ["DOTNET_NOLOGO"] = "1",
                ["ASPNETCORE_ENVIRONMENT"] = "Test", ["DOTNET_ENVIRONMENT"] = "Test",
                ["ConnectionStrings__DefaultConnection"] = "Host=127.0.0.1;Port=1;Database=synthetic_inventory;Username=unused;Password=unused;Timeout=1",
                ["Tenancy__AppMode"] = "SaaS", ["Tenancy__SeedOnStartup"] = "false",
                ["UiShell__SeedOnStartup"] = "false", ["Security__EvaluationMode"] = "Disabled"
            }) start.Environment[key] = value;
            start.Environment["ASPNETCORE_CONTENTROOT"] = Path.Combine(root, "src/Coglatas.Web");
            var openApiPath = await GenerateOpenApiAsync(start, root, directory, webAssembly, binding.ProducerDigest);
            start.ArgumentList.Add("--AvMigContractOpenApi");
            start.ArgumentList.Add(openApiPath);
            using var process = new Process();
            process.StartInfo = start;
            Assert.True(process.Start());
            // Drain without exposing inherited configuration, user paths or diagnostic bodies.
            var output = process.StandardOutput.ReadToEndAsync();
            var error = process.StandardError.ReadToEndAsync();
            try { await process.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(45)); }
            finally
            {
                if (!process.HasExited) process.Kill(entireProcessTree: true);
                await process.WaitForExitAsync();
            }
            await Task.WhenAll(output, error);
            Assert.Equal(0, process.ExitCode);
            var path = Path.Combine(directory, "composed-host-inventory.json");
            using var document = JsonDocument.Parse(await File.ReadAllTextAsync(path));
            var report = document.RootElement;
            Assert.Equal(binding.ProducerDigest, report.GetProperty("webAssemblyDigest").GetString());
            Assert.Equal("DRAFT", report.GetProperty("approval").GetString());
            Assert.Equal("UNVERIFIED", report.GetProperty("completion").GetString());
            Assert.Equal("Cookies", report.GetProperty("defaultAuthenticateScheme").GetString());
            Assert.Equal(JsonValueKind.Null, report.GetProperty("fallbackPolicy").ValueKind);
            Assert.Empty(report.GetProperty("duplicateSurfaceKeys").EnumerateArray());
            var endpoints = report.GetProperty("endpoints").EnumerateArray().ToArray();
            Assert.Equal(report.GetProperty("endpointCount").GetInt32(), endpoints.Length);
            Assert.True(endpoints.Length > 393);
            var login = Assert.Single(endpoints, row => row.GetProperty("normalizedPath").GetString() == "/api/auth/login" &&
                row.GetProperty("method").GetString() == "POST");
            // Login is implicit anonymous access through a null fallback, without AllowAnonymous metadata.
            Assert.False(login.GetProperty("allowAnonymous").GetBoolean());
            Assert.Equal("NONE", login.GetProperty("policySource").GetString());
            Assert.Equal(JsonValueKind.Null, login.GetProperty("effectivePolicy").ValueKind);
            Assert.False(login.GetProperty("authenticatedUserRequired").GetBoolean());
            // Invitation bootstrap routes are intentionally public: authentication is
            // established only after application-owned current-token validation.
            foreach (var (route, method) in new[]
            {
                ("/api/invites/validate", "GET"),
                ("/api/invites/validate", "POST"),
                ("/api/invites/accept", "POST"),
                ("/api/auth/register-by-shared-link", "POST"),
                ("/api/auth/preview-shared-link", "POST")
            })
            {
                var invite = Assert.Single(endpoints, row =>
                    row.GetProperty("normalizedPath").GetString() == route &&
                    row.GetProperty("method").GetString() == method);
                Assert.True(invite.GetProperty("allowAnonymous").GetBoolean());
                Assert.False(invite.GetProperty("authorizationRequired").GetBoolean());
                Assert.False(invite.GetProperty("authenticatedUserRequired").GetBoolean());
                Assert.Equal(JsonValueKind.Null, invite.GetProperty("effectivePolicy").ValueKind);
            }
            var join = Assert.Single(endpoints, row => row.GetProperty("normalizedPath").GetString() ==
                "/api/auth/join-by-shared-link" && row.GetProperty("method").GetString() == "POST");
            Assert.True(join.GetProperty("authenticatedUserRequired").GetBoolean());
            var logout = Assert.Single(endpoints, row => row.GetProperty("normalizedPath").GetString() == "/api/auth/logout" &&
                row.GetProperty("method").GetString() == "POST");
            Assert.True(logout.GetProperty("authenticatedUserRequired").GetBoolean());
            var hub = Assert.Single(endpoints, row => row.GetProperty("normalizedPath").GetString() == "/hubs/app/negotiate");
            Assert.True(hub.GetProperty("authenticatedUserRequired").GetBoolean());
            var live = Assert.Single(endpoints, row => row.GetProperty("normalizedPath").GetString() == "/health/live");
            Assert.Equal("MINIMAL_OR_FALLBACK", live.GetProperty("kind").GetString());
            Assert.False(live.GetProperty("authenticatedUserRequired").GetBoolean());
            Assert.All(endpoints, row => Assert.Equal("UNVERIFIED", row.GetProperty("runtimeAuthorizationOutcome").GetString()));
            foreach (var suffix in new[] { "options", "candidates" })
            {
                var memberRead = Assert.Single(endpoints, row =>
                    row.GetProperty("normalizedPath").GetString() ==
                    $"/api/workspaces/{{workspaceId}}/members/management/{suffix}" &&
                    row.GetProperty("method").GetString() == "GET");
                Assert.False(memberRead.GetProperty("allowAnonymous").GetBoolean());
                Assert.True(memberRead.GetProperty("authorizationRequired").GetBoolean());
                Assert.True(memberRead.GetProperty("authenticatedUserRequired").GetBoolean());
                Assert.Equal("UNVERIFIED", memberRead.GetProperty("runtimeAuthorizationOutcome").GetString());
            }
            foreach (var (routePath, method) in new[]
            {
                ("/api/workspaces/{workspaceId}/chat-channels", "GET"),
                ("/api/workspaces/{workspaceId}/chat-channels", "POST"),
                ("/api/workspaces/{workspaceId}/chat-channels/{conversationId}/join", "POST"),
                ("/api/workspaces/{workspaceId}/chat-channels/{conversationId}/members", "POST")
            })
            {
                var channelOperation = Assert.Single(endpoints, row =>
                    row.GetProperty("normalizedPath").GetString() == routePath && row.GetProperty("method").GetString() == method);
                Assert.True(channelOperation.GetProperty("authorizationRequired").GetBoolean());
                Assert.True(channelOperation.GetProperty("authenticatedUserRequired").GetBoolean());
                Assert.False(channelOperation.GetProperty("allowAnonymous").GetBoolean());
            }
            var protectedHttp = endpoints.Where(row => row.GetProperty("authorizationRequired").GetBoolean() &&
                row.GetProperty("kind").GetString() != "HUB").ToArray();
            var aqControllers = AqProtectedControllers.Select(controller => controller.Controller.FullName!).ToHashSet(StringComparer.Ordinal);
            var sharedRegistrationControllers = new[]
            {
                typeof(SharedRegistrationController).FullName!,
                typeof(SharedRegistrationLinksController).FullName!
            }.ToHashSet(StringComparer.Ordinal);
            var sharedRegistrationEndpoints = protectedHttp.Where(row =>
                sharedRegistrationControllers.Contains(row.GetProperty("controller").GetString()!)).ToArray();
            Assert.Equal(SharedRegistrationProtectedEndpointCount, sharedRegistrationEndpoints.Length);
            foreach (var (routePath, method) in new[]
            {
                ("/api/auth/join-by-shared-link", "POST"),
                ("/api/workspaces/{workspaceId}/registration-links", "GET"),
                ("/api/workspaces/{workspaceId}/registration-links", "POST"),
                ("/api/workspaces/{workspaceId}/registration-links/{linkId}", "PATCH"),
                ("/api/workspaces/{workspaceId}/registration-links/{linkId}/revoke", "POST")
            })
            {
                var operation = Assert.Single(sharedRegistrationEndpoints, row =>
                    row.GetProperty("normalizedPath").GetString() == routePath &&
                    row.GetProperty("method").GetString() == method);
                Assert.False(operation.GetProperty("allowAnonymous").GetBoolean());
                Assert.True(operation.GetProperty("authenticatedUserRequired").GetBoolean());
                Assert.Equal("ENDPOINT", operation.GetProperty("policySource").GetString());
            }
            Assert.Equal(PreAqProtectedHttpEndpointCount,
                protectedHttp.Count(row => !aqControllers.Contains(row.GetProperty("controller").GetString()!) &&
                    !sharedRegistrationControllers.Contains(row.GetProperty("controller").GetString()!)));
            foreach (var (controller, count) in AqProtectedControllers)
            {
                var operations = endpoints.Where(row => row.GetProperty("controller").GetString() == controller.FullName).ToArray();
                Assert.Equal(count, operations.Length);
                Assert.All(operations, row =>
                {
                    Assert.StartsWith("/api/v1/core/", row.GetProperty("normalizedPath").GetString());
                    Assert.False(row.GetProperty("allowAnonymous").GetBoolean());
                    Assert.True(row.GetProperty("authorizationRequired").GetBoolean());
                    Assert.True(row.GetProperty("authenticatedUserRequired").GetBoolean());
                });
            }
            foreach (var method in new[] { "GET", "PUT" })
            {
                var policy = Assert.Single(protectedHttp, row =>
                    row.GetProperty("normalizedPath").GetString() ==
                        "/api/v1/core/forms/survey-template-defaults/{scopeType}/{scopeId}" &&
                    row.GetProperty("method").GetString() == method);
                Assert.Equal(typeof(AqSurveyManagementController).FullName, policy.GetProperty("controller").GetString());
                Assert.False(policy.GetProperty("allowAnonymous").GetBoolean());
                Assert.True(policy.GetProperty("authenticatedUserRequired").GetBoolean());
                Assert.Equal("ENDPOINT", policy.GetProperty("policySource").GetString());
            }
            foreach (var suffix in new[] { "qr-share", "qr-export/selected" })
            {
                var qrOperation = Assert.Single(protectedHttp, row =>
                    row.GetProperty("normalizedPath").GetString() == $"/api/v1/core/survey-campaigns/{{campaignId}}/{suffix}" &&
                    row.GetProperty("method").GetString() == "GET");
                Assert.Equal(typeof(AqSurveyEntryCodesController).FullName, qrOperation.GetProperty("controller").GetString());
                Assert.False(qrOperation.GetProperty("allowAnonymous").GetBoolean());
                Assert.True(qrOperation.GetProperty("authenticatedUserRequired").GetBoolean());
                Assert.Equal("ENDPOINT", qrOperation.GetProperty("policySource").GetString());
            }
            foreach (var action in new[] { "preview", "confirm" })
            {
                var rollout = Assert.Single(protectedHttp, row =>
                    row.GetProperty("normalizedPath").GetString() ==
                        $"/api/v1/core/survey-campaigns/{{campaignId}}/common-version-rollout/{action}" &&
                    row.GetProperty("method").GetString() == "POST");
                Assert.Equal(typeof(AqSurveyManagementController).FullName, rollout.GetProperty("controller").GetString());
                Assert.False(rollout.GetProperty("allowAnonymous").GetBoolean());
                Assert.True(rollout.GetProperty("authenticatedUserRequired").GetBoolean());
                Assert.Equal("ENDPOINT", rollout.GetProperty("policySource").GetString());
            }
            foreach (var suffix in new[] { "history", "history/publications/{publicationId}", "workspace-publication/history" })
            {
                var history = Assert.Single(protectedHttp, row =>
                    row.GetProperty("normalizedPath").GetString() == $"/api/v1/core/forms/{{formId}}/{suffix}" &&
                    row.GetProperty("method").GetString() == "GET");
                Assert.Equal(typeof(AqSurveyManagementController).FullName, history.GetProperty("controller").GetString());
                Assert.False(history.GetProperty("allowAnonymous").GetBoolean());
                Assert.True(history.GetProperty("authenticatedUserRequired").GetBoolean());
                Assert.Equal("ENDPOINT", history.GetProperty("policySource").GetString());
            }
            var branchPublication = Assert.Single(protectedHttp, row =>
                row.GetProperty("normalizedPath").GetString() == "/api/v1/core/survey-targets/{targetId}/branch-publication" &&
                row.GetProperty("method").GetString() == "POST");
            Assert.Equal(typeof(AqSurveyManagementController).FullName, branchPublication.GetProperty("controller").GetString());
            Assert.False(branchPublication.GetProperty("allowAnonymous").GetBoolean());
            Assert.True(branchPublication.GetProperty("authenticatedUserRequired").GetBoolean());
            Assert.Equal("ENDPOINT", branchPublication.GetProperty("policySource").GetString());

            foreach (var (segment, method) in new[] { ("header-review", "GET"), ("header", "DELETE") })
            {
                var headerManagement = Assert.Single(protectedHttp, row =>
                    row.GetProperty("normalizedPath").GetString() == $"/api/v1/core/forms/{{formId}}/workspace-publication/{segment}" &&
                    row.GetProperty("method").GetString() == method);
                Assert.Equal(typeof(AqSurveyManagementController).FullName, headerManagement.GetProperty("controller").GetString());
                Assert.False(headerManagement.GetProperty("allowAnonymous").GetBoolean());
                Assert.True(headerManagement.GetProperty("authenticatedUserRequired").GetBoolean());
                Assert.Equal("ENDPOINT", headerManagement.GetProperty("policySource").GetString());
            }
            var workspaceHeaderCandidate = Assert.Single(protectedHttp, row =>
                row.GetProperty("normalizedPath").GetString() ==
                    "/api/v1/core/forms/{formId}/design-image-candidates/{fileObjectId}/versions/{versionId}" &&
                row.GetProperty("method").GetString() == "GET");
            Assert.Equal(typeof(AqSurveyManagementController).FullName,
                workspaceHeaderCandidate.GetProperty("controller").GetString());
            Assert.False(workspaceHeaderCandidate.GetProperty("allowAnonymous").GetBoolean());
            Assert.True(workspaceHeaderCandidate.GetProperty("authenticatedUserRequired").GetBoolean());
            Assert.Equal("ENDPOINT", workspaceHeaderCandidate.GetProperty("policySource").GetString());
            var workspaceForm = Assert.Single(protectedHttp, row =>
                row.GetProperty("normalizedPath").GetString() == "/api/v1/core/workspaces/{workspaceId}/survey-forms/{formId}" &&
                row.GetProperty("method").GetString() == "GET");
            Assert.Equal(typeof(AqSurveyManagementController).FullName, workspaceForm.GetProperty("controller").GetString());
            Assert.False(workspaceForm.GetProperty("allowAnonymous").GetBoolean());
            Assert.True(workspaceForm.GetProperty("authenticatedUserRequired").GetBoolean());
            Assert.Equal("ENDPOINT", workspaceForm.GetProperty("policySource").GetString());

            var scopedSurveyForms = Assert.Single(protectedHttp, row =>
                row.GetProperty("normalizedPath").GetString() == "/api/v1/core/workspaces/{workspaceId}/scoped-survey-forms" &&
                row.GetProperty("method").GetString() == "GET");
            Assert.Equal(typeof(AqSurveyManagementController).FullName, scopedSurveyForms.GetProperty("controller").GetString());
            Assert.False(scopedSurveyForms.GetProperty("allowAnonymous").GetBoolean());
            Assert.True(scopedSurveyForms.GetProperty("authenticatedUserRequired").GetBoolean());
            Assert.Equal("ENDPOINT", scopedSurveyForms.GetProperty("policySource").GetString());

            var scopedSurveyLifecycle = Assert.Single(protectedHttp, row =>
                row.GetProperty("normalizedPath").GetString() ==
                    "/api/v1/core/workspaces/{workspaceId}/scoped-survey-forms/{formId}/lifecycle" &&
                row.GetProperty("method").GetString() == "PATCH");
            Assert.Equal(typeof(AqSurveyManagementController).FullName, scopedSurveyLifecycle.GetProperty("controller").GetString());
            Assert.False(scopedSurveyLifecycle.GetProperty("allowAnonymous").GetBoolean());
            Assert.True(scopedSurveyLifecycle.GetProperty("authenticatedUserRequired").GetBoolean());
            Assert.Equal("ENDPOINT", scopedSurveyLifecycle.GetProperty("policySource").GetString());

            var lifecycle = Assert.Single(protectedHttp, row =>
                row.GetProperty("normalizedPath").GetString() ==
                    "/api/v1/core/workspaces/{workspaceId}/survey-forms/{formId}/lifecycle" &&
                row.GetProperty("method").GetString() == "PATCH");
            Assert.Equal(typeof(AqSurveyManagementController).FullName, lifecycle.GetProperty("controller").GetString());
            Assert.False(lifecycle.GetProperty("allowAnonymous").GetBoolean());
            Assert.True(lifecycle.GetProperty("authenticatedUserRequired").GetBoolean());
            Assert.Equal("ENDPOINT", lifecycle.GetProperty("policySource").GetString());

            var editorPresence = Assert.Single(protectedHttp, row =>
                row.GetProperty("normalizedPath").GetString() ==
                    "/api/v1/core/workspaces/{workspaceId}/survey-forms/{formId}/editor-presence" &&
                row.GetProperty("method").GetString() == "PUT");
            Assert.Equal(typeof(AqWorkspaceEditorPresenceController).FullName, editorPresence.GetProperty("controller").GetString());
            Assert.Equal("ENDPOINT", editorPresence.GetProperty("policySource").GetString());
            Assert.Equal("UNVERIFIED", editorPresence.GetProperty("runtimeAuthorizationOutcome").GetString());

            var targetEditorPresence = Assert.Single(protectedHttp, row =>
                row.GetProperty("normalizedPath").GetString() ==
                    "/api/v1/core/workspaces/{workspaceId}/survey-targets/{targetId}/editor-presence" &&
                row.GetProperty("method").GetString() == "PUT");
            Assert.Equal(typeof(AqWorkspaceEditorPresenceController).FullName, targetEditorPresence.GetProperty("controller").GetString());
            Assert.False(targetEditorPresence.GetProperty("allowAnonymous").GetBoolean());
            Assert.True(targetEditorPresence.GetProperty("authenticatedUserRequired").GetBoolean());
            Assert.Equal("ENDPOINT", targetEditorPresence.GetProperty("policySource").GetString());

            var surveyMetadata = Assert.Single(protectedHttp, row =>
                row.GetProperty("normalizedPath").GetString() == "/api/v1/core/forms/{formId}/metadata" &&
                row.GetProperty("method").GetString() == "PATCH");
            Assert.Equal(typeof(AqSurveyManagementController).FullName, surveyMetadata.GetProperty("controller").GetString());
            Assert.False(surveyMetadata.GetProperty("allowAnonymous").GetBoolean());
            Assert.True(surveyMetadata.GetProperty("authenticatedUserRequired").GetBoolean());
            Assert.Equal("ENDPOINT", surveyMetadata.GetProperty("policySource").GetString());

            foreach (var method in new[] { "GET", "PUT" })
            {
                var sharing = Assert.Single(protectedHttp, row =>
                    row.GetProperty("normalizedPath").GetString() == "/api/v1/core/forms/{formId}/workspace-sharing" &&
                    row.GetProperty("method").GetString() == method);
                Assert.Equal(typeof(AqSurveyManagementController).FullName, sharing.GetProperty("controller").GetString());
                Assert.False(sharing.GetProperty("allowAnonymous").GetBoolean());
                Assert.True(sharing.GetProperty("authenticatedUserRequired").GetBoolean());
                Assert.Equal("ENDPOINT", sharing.GetProperty("policySource").GetString());
            }

            var eventPublication = Assert.Single(protectedHttp, row =>
                row.GetProperty("normalizedPath").GetString() == "/api/v1/core/events/{eventId}/publish" &&
                row.GetProperty("method").GetString() == "POST");
            Assert.Equal(typeof(AqSurveyManagementController).FullName, eventPublication.GetProperty("controller").GetString());
            Assert.False(eventPublication.GetProperty("allowAnonymous").GetBoolean());
            Assert.True(eventPublication.GetProperty("authenticatedUserRequired").GetBoolean());
            Assert.Equal("ENDPOINT", eventPublication.GetProperty("policySource").GetString());

            var capacityHealth = Assert.Single(protectedHttp, row =>
                row.GetProperty("normalizedPath").GetString() == "/api/v1/core/events/{eventId}/survey-capacity-health" &&
                row.GetProperty("method").GetString() == "GET");
            Assert.Equal(typeof(AqSurveyManagementController).FullName, capacityHealth.GetProperty("controller").GetString());
            Assert.False(capacityHealth.GetProperty("allowAnonymous").GetBoolean());
            Assert.True(capacityHealth.GetProperty("authenticatedUserRequired").GetBoolean());
            Assert.Equal("ENDPOINT", capacityHealth.GetProperty("policySource").GetString());
            var targetReportCount = Assert.Single(protectedHttp, row =>
                row.GetProperty("normalizedPath").GetString() ==
                    "/api/v1/core/presentations/{presentationId}/survey-targets/{targetId}/feedback-report-count" &&
                row.GetProperty("method").GetString() == "GET");
            Assert.Equal(typeof(PresentationFeedbackController).FullName, targetReportCount.GetProperty("controller").GetString());
            Assert.Equal(ExpectedProtectedHttpEndpointCount, protectedHttp.Length);
            Assert.Equal(28, endpoints.Count(row => row.GetProperty("authorizationRequired").GetBoolean() &&
                !row.GetProperty("authenticatedUserRequired").GetBoolean()));
            var openApi = report.GetProperty("openApi");
            Assert.Equal("METADATA_OBSERVED", openApi.GetProperty("outcome").GetString());
            Assert.Equal("SUPPLIED_OPENAPI_3_DOCUMENT", openApi.GetProperty("source").GetString());
            Assert.Empty(openApi.GetProperty("documentationOnly").EnumerateArray());
            var runtimeOnly = openApi.GetProperty("runtimeOnly").EnumerateArray().ToArray();
            Assert.Equal(5, runtimeOnly.Length);
            Assert.All(runtimeOnly, row =>
            {
                Assert.NotEqual("UNKNOWN_REQUIRES_REVIEW", row.GetProperty("observedPurpose").GetString());
                Assert.Equal("UNVERIFIED", row.GetProperty("normativeClassification").GetString());
                Assert.Equal("DRAFT", row.GetProperty("approval").GetString());
            });
            Assert.Equal(endpoints.Length, openApi.GetProperty("operationCount").GetInt32() + runtimeOnly.Length);
            var runtimeOnlyKeys = runtimeOnly.Select(row => (row.GetProperty("path").GetString(), row.GetProperty("method").GetString())).ToHashSet();
            var noPolicyOperations = endpoints.Where(row => !row.GetProperty("authorizationRequired").GetBoolean() &&
                !runtimeOnlyKeys.Contains((row.GetProperty("normalizedPath").GetString(), row.GetProperty("method").GetString()))).ToArray();
            var aqPublicOperations = new[]
            {
                ("/api/v1/public/events/{code}/presentations", "GET", "PUBLIC_SURVEY_PUBLISHED_PROJECTION", "SURVEY_STORE_TYPED_CODE_CURRENT_PUBLICATION"),
                ("/api/v1/public/surveys/{code}", "GET", "PUBLIC_SURVEY_PUBLISHED_PROJECTION", "SURVEY_STORE_TYPED_CODE_CURRENT_PUBLICATION"),
                ("/api/v1/public/surveys/{code}/header/{headerId}", "GET", "PUBLIC_SURVEY_PUBLISHED_HEADER", "SURVEY_STORE_TYPED_CODE_CURRENT_HEADER_AUTHORITY"),
                ("/api/v1/public/surveys/{code}/submissions", "POST", "PUBLIC_SURVEY_GUEST_SUBMISSION", "SURVEY_STORE_TYPED_CODE_CURRENT_ADMISSION_AND_ANTIFORGERY")
            };
            var aqPublic = noPolicyOperations.Where(row =>
                row.GetProperty("controller").GetString() == typeof(AqPublicSurveyController).FullName).ToArray();
            Assert.Equal(aqPublicOperations.Length, aqPublic.Length);
            // Explicitly classified legacy and shared-registration public operations.
            Assert.Equal(20, noPolicyOperations.Length - aqPublic.Length);
            foreach (var (route, method, accessPath, authority) in aqPublicOperations)
            {
                var operation = Assert.Single(aqPublic, row => row.GetProperty("normalizedPath").GetString() == route &&
                    row.GetProperty("method").GetString() == method);
                Assert.True(operation.GetProperty("allowAnonymous").GetBoolean());
                Assert.False(operation.GetProperty("authenticatedUserRequired").GetBoolean());
                Assert.Equal("ANONYMOUS_BYPASS", operation.GetProperty("policySource").GetString());
                Assert.Equal(JsonValueKind.Null, operation.GetProperty("effectivePolicy").ValueKind);
                var access = operation.GetProperty("accessPathObservation");
                Assert.Equal(accessPath, access.GetProperty("observedAccessPath").GetString());
                Assert.Equal(authority, access.GetProperty("authenticationAuthority").GetString());
            }
            var sharedRegistration = Assert.Single(noPolicyOperations, row =>
                row.GetProperty("normalizedPath").GetString() == "/api/auth/register-by-shared-link" &&
                row.GetProperty("method").GetString() == "POST");
            Assert.Equal("PUBLIC_SHARED_REGISTRATION_CREDENTIAL_EXCHANGE",
                sharedRegistration.GetProperty("accessPathObservation").GetProperty("observedAccessPath").GetString());
            var preview = Assert.Single(noPolicyOperations, row =>
                row.GetProperty("normalizedPath").GetString() == "/api/auth/preview-shared-link" &&
                row.GetProperty("method").GetString() == "POST");
            Assert.Equal("PUBLIC_SHARED_REGISTRATION_LINK_PREVIEW",
                preview.GetProperty("accessPathObservation").GetProperty("observedAccessPath").GetString());
            Assert.Equal(6, noPolicyOperations.Count(row => row.GetProperty("accessPathObservation")
                .GetProperty("observedAccessPath").GetString() == "APPLICATION_OWNED_AUTHENTICATION_AND_RESOURCE_AUTHORIZATION"));
            Assert.All(noPolicyOperations, row =>
            {
                var observation = row.GetProperty("accessPathObservation");
                Assert.NotEqual("UNKNOWN_REQUIRES_REVIEW", observation.GetProperty("observedAccessPath").GetString());
                Assert.Equal("UNVERIFIED", observation.GetProperty("normativeClassification").GetString());
                Assert.Equal("DRAFT", observation.GetProperty("approval").GetString());
            });
            var realtime = report.GetProperty("realtime");
            Assert.Equal(8, realtime.GetProperty("methods").GetArrayLength());
            Assert.Equal(5, realtime.GetProperty("subscriptionTypes").GetArrayLength());
            Assert.Equal("DurableEvent", Assert.Single(realtime.GetProperty("serverEvents").EnumerateArray()).GetString());
            Assert.All(realtime.GetProperty("methods").EnumerateArray(), row =>
            {
                Assert.NotEqual("UNKNOWN_REQUIRES_REVIEW", row.GetProperty("observedBoundary").GetString());
                Assert.Empty(row.GetProperty("specIds").EnumerateArray());
            });
            Assert.Equal("AQ_ADDITIVE_V4", realtime.GetProperty("eventCatalogueGeneration").GetString());
            var realtimeEvents = realtime.GetProperty("events").EnumerateArray().ToArray();
            var aqInvalidation = Assert.Single(realtimeEvents,
                row => row.GetProperty("eventType").GetString() == SurveyFeedbackInvalidation.EventName);
            var draftInvalidation = Assert.Single(realtimeEvents,
                row => row.GetProperty("eventType").GetString() == RealtimeEventCatalog.WorkspaceDraftInvalidated);
            var catalogueInvalidation = Assert.Single(realtimeEvents,
                row => row.GetProperty("eventType").GetString() == RealtimeEventCatalog.SurveyCatalogueInvalidated);
            Assert.Equal("CURRENT_SESSION_WORKSPACE_ROUTE_AND_CURRENT_SURVEY_MANAGEMENT_AUTHORITY_METADATA_ONLY",
                catalogueInvalidation.GetProperty("observedDeliveryBoundary").GetString());
            Assert.Equal(15, realtimeEvents.Length - 3);
            Assert.Equal(1, draftInvalidation.GetProperty("payloadSchemaVersion").GetInt32());
            Assert.Equal("CURRENT_SESSION_WORKSPACE_ROUTE_AND_CURRENT_SURVEY_DRAFT_EDIT_AUTHORITY_METADATA_ONLY",
                draftInvalidation.GetProperty("observedDeliveryBoundary").GetString());
            Assert.Equal(1, aqInvalidation.GetProperty("payloadSchemaVersion").GetInt32());
            Assert.Equal("CURRENT_SESSION_USER_ROUTE_AND_CURRENT_PRESENTATION_FEEDBACK_AUTHORITY_METADATA_ONLY",
                aqInvalidation.GetProperty("observedDeliveryBoundary").GetString());
            Assert.All(realtimeEvents, row =>
            {
                Assert.NotEqual("UNKNOWN_REQUIRES_REVIEW", row.GetProperty("observedDeliveryBoundary").GetString());
                Assert.Equal("UNVERIFIED", row.GetProperty("runtimeOutcome").GetString());
            });
            var topology = report.GetProperty("serviceTopology");
            var workers = topology.GetProperty("hostedServices").EnumerateArray()
                .Select(row => row.GetProperty("type").GetString()).ToArray();
            Assert.Contains("Coglatas.Web.Realtime.OutboxDispatcher", workers);
            Assert.Contains("Coglatas.Web.Notifications.TaskDeadlineDigestWorker", workers);
            Assert.Contains("Coglatas.Web.Notifications.AnnouncementPublisherWorker", workers);
            Assert.Empty(topology.GetProperty("kafkaServiceTypes").EnumerateArray());
            var database = topology.GetProperty("database");
            Assert.Equal("Npgsql.EntityFrameworkCore.PostgreSQL", database.GetProperty("provider").GetString());
            Assert.Equal("Scoped", Assert.Single(database.GetProperty("lifetimes").EnumerateArray()).GetString());
            Assert.Equal("UNVERIFIED", database.GetProperty("applicationRoleOutcome").GetString());
            Assert.Equal("UNVERIFIED", database.GetProperty("workerRoleOutcome").GetString());
            var privateOutput = Environment.GetEnvironmentVariable("COGLATAS_SEC_ARCH_PRIVATE_INVENTORY_DIRECTORY");
            if (savePrivateOutput && !string.IsNullOrWhiteSpace(privateOutput))
            {
                Directory.CreateDirectory(privateOutput);
                File.Copy(path, Path.Combine(privateOutput, "composed-host-inventory.json"));
                await SecurityArchitectureInventoryTests.WritePrivateInventoryAsync(
                    "inventory-assembly-binding-" + Guid.NewGuid().ToString("N") + ".json", new
                    {
                        schemaVersion = 1, binding, ownerApproval = (string?)null,
                        limits = new[] { "The inspector and OpenAPI generator execute the canonical producer Web module.",
                            "Collector original-byte equality does not attest the instrumented transformation or test execution.",
                            "This inventory-only observation cannot replace six-assembly runtime reconciliation." }
                    });
            }
            return report.Clone();
        }
        finally { Directory.Delete(directory, recursive: true); }
    }

    private static async Task<string> GenerateOpenApiAsync(ProcessStartInfo inspection, string root, string directory,
        string webAssembly, string producerDigest)
    {
        var webProject = Path.Combine(root, "src/Coglatas.Web/Coglatas.Web.csproj");
        var version = XDocument.Load(webProject).Descendants("PackageReference")
            .Single(element => (string?)element.Attribute("Include") == "Microsoft.Extensions.ApiDescription.Server")
            .Attribute("Version")!.Value;
        var assetsPath = Path.Combine(root, "src/Coglatas.Web/obj/project.assets.json");
        using var assets = JsonDocument.Parse(await File.ReadAllTextAsync(assetsPath));
        var tool = assets.RootElement.GetProperty("packageFolders").EnumerateObject()
            .Select(folder => Path.Combine(folder.Name, "microsoft.extensions.apidescription.server", version,
                "tools/dotnet-getdocument.dll")).Single(File.Exists);
        var start = new ProcessStartInfo("dotnet")
        {
            WorkingDirectory = directory, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardOutput = true, RedirectStandardError = true
        };
        start.Environment.Clear();
        foreach (var pair in inspection.Environment) start.Environment[pair.Key] = pair.Value;
        // The official prebuilt generator initializes minimal API exploration.
        // The inspection's pre-start provider alone omits those operations.
        Assert.Equal(producerDigest, Convert.ToHexStringLower(SHA256.HashData(await File.ReadAllBytesAsync(webAssembly))));
        foreach (var argument in new[] { tool, "--assembly", webAssembly,
            "--file-list", Path.Combine(directory, "openapi-files.cache"), "--framework", ".NETCoreApp,Version=v11.0",
            "--output", directory, "--project", "Coglatas.Web", "--assets-file", assetsPath,
            "--platform", "AnyCPU", "--file-name", "composed-host-openapi", "--openapi-version", "OpenApi3_1" })
            start.ArgumentList.Add(argument);
        using var process = new Process();
        process.StartInfo = start;
        Assert.True(process.Start());
        var output = process.StandardOutput.ReadToEndAsync();
        var error = process.StandardError.ReadToEndAsync();
        try { await process.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(45)); }
        finally
        {
            if (!process.HasExited) process.Kill(entireProcessTree: true);
            await process.WaitForExitAsync();
        }
        await Task.WhenAll(output, error);
        Assert.Equal(0, process.ExitCode);
        var path = Path.Combine(directory, "composed-host-openapi.json");
        Assert.True(File.Exists(path));
        return path;
    }

    private static string FindRepositoryRoot()
    {
        for (var directory = new DirectoryInfo(AppContext.BaseDirectory); directory is not null; directory = directory.Parent)
            if (File.Exists(Path.Combine(directory.FullName, "docs/migration/avalonia/p0-api-boundary.json")))
                return directory.FullName;
        throw new InvalidOperationException("Repository contract policy unavailable.");
    }
}
