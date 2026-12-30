using System.Net;
using System.Text.Json;
using Coglatas.Application.Forms.PublicSurveys;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Domain.Enums;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.Aq;

public sealed partial class AqOperatorHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task WorkspaceBranchPublicationPinsThePublicRouteAndValidatesBothPaths() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, _) =>
        {
            await host.LoginAsync();
            await using (var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database))
            {
                var membership = await db.WorkspaceMembers.SingleAsync(row =>
                    row.WorkspaceId == project.WorkspaceId && row.UserId == host.Actor.Id);
                membership.Role = WorkspaceRole.Admin;
                await db.SaveChangesAsync();
            }
            await GrantOperatorAsync(database, host, project);
            const string forms = "/api/v1/core/forms";
            var created = await WriteAsync(host.Client, HttpMethod.Post, forms,
                new AqCreateFormRequest(new("workspace", project.WorkspaceId), "survey", "Workspace branching", null),
                HttpStatusCode.Created);
            var formRoute = $"{forms}/{created.GetProperty("id").GetGuid():D}";
            var publicationRoute = formRoute + "/workspace-publication";
            AqFormField[] fields =
            [
                new("score", "Score", "number", true, null, null),
                new("detail", "Detail", "text", true, null, null),
            ];
            using var rules = JsonDocument.Parse("""
                [{"fieldKey":"score","transitions":[
                   {"condition":{"kind":"comparison","fieldKey":"score","comparison":"atLeast",
                     "operand":{"decimal":"3.0000000000000001"}},"destination":{"kind":"complete"}}
                ]}]
                """);
            var draft = await WriteAsync(host.Client, HttpMethod.Put, formRoute + "/question-draft",
                new AqReplaceQuestionDraftRequest(0, fields, Branch: new(rules.RootElement)));
            var version = await WriteAsync(host.Client, HttpMethod.Post, formRoute + "/versions",
                new AqPublishQuestionVersionRequest(created.GetProperty("versionNo").GetInt64(),
                    "publish", null, null, null, ExpectedDraftRevision: draft.GetProperty("revision").GetInt64()),
                HttpStatusCode.Created);
            var published = await WriteAsync(host.Client, HttpMethod.Put, publicationRoute,
                new AqWorkspaceSurveyPublishRequest(version.GetProperty("id").GetGuid(), 0));
            var issued = await WriteAsync(host.Client, HttpMethod.Post, publicationRoute + "/public-code/rotate",
                new AqChangeCodeRequest(published.GetProperty("versionNo").GetInt64(), null));
            var publicRoute = $"/api/v1/public/surveys/{issued.GetProperty("entryRef").GetString()}";
            using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
            guest.DefaultRequestHeaders.Add("X-Tenant-Slug", host.Tenant.Slug);
            var survey = await GetAsync(guest, publicRoute);
            var branching = survey.GetProperty("branchSnapshot");
            Assert.Equal(1, branching.GetProperty("version").GetInt32());
            Assert.Equal("3.0000000000000001", branching.GetProperty("questions")[0].GetProperty("transitions")[0]
                .GetProperty("condition").GetProperty("operand").GetProperty("decimal").GetString());

            AqPublicSubmissionInput Submission(params AqPublicAnswerInput[] answers) => new(
                survey.GetProperty("versionRef").GetString()!, survey.GetProperty("schemaDigest").GetString()!,
                answers, null, false);

            var route = publicRoute + "/submissions";
            using var shortPath = await SendAsync(guest, HttpMethod.Post, route,
                Submission(Answer("score", 3.0000000000000001m)), "branch-short-route");
            Assert.Equal(HttpStatusCode.Created, shortPath.StatusCode);
            using var missing = await SendAsync(guest, HttpMethod.Post, route,
                Submission(Answer("score", 3m)), "branch-missing-detail");
            Assert.Equal(HttpStatusCode.BadRequest, missing.StatusCode);
            using var longPath = await SendAsync(guest, HttpMethod.Post, route,
                Submission(Answer("score", 3m), Answer("detail", "Reviewed detail")), "branch-long-route");
            Assert.Equal(HttpStatusCode.Created, longPath.StatusCode);
        });
}
