using Coglatas.Domain.Entities;
using Coglatas.Tests.PostgreSql;

namespace Coglatas.Tests.SecurityArchitecture;

public sealed class SecurityArchitectureRlsSurveyFixtureTests
{
    [PostgreSqlFact]
    public Task SeedBuildsSeparateValidSurveyAndOrdinaryFormGraphs() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                var alpha = await SecurityArchitectureRlsRowFixtures.SeedAsync(database, Guid.NewGuid());
                var beta = await SecurityArchitectureRlsRowFixtures.SeedAsync(database, Guid.NewGuid());
                foreach (var fixture in new[] { alpha, beta })
                {
                    var sharedLink = (SharedRegistrationLink)fixture.Entities["shared_registration_links"];
                    Assert.Equal(fixture.Tenant, sharedLink.TenantId);
                    Assert.Equal(((Workspace)fixture.Entities["workspaces"]).Id, sharedLink.WorkspaceId);
                    Assert.Equal(((User)fixture.Entities["users"]).Id, sharedLink.IssuedByUserId);
                    Assert.Equal(10, sharedLink.RegistrationLimit);
                    Assert.Equal(0, sharedLink.RegistrationCount);
                    Assert.Equal(1L, sharedLink.VersionNo);
                    Assert.Equal(64, sharedLink.TokenHash.Length);
                    Assert.Equal(1L, await PostgreSqlMigrationTestDatabase.ScalarAsync<long>(database, """
                        SELECT count(*) FROM shared_registration_links link
                        JOIN workspaces workspace ON workspace."Id" = link."WorkspaceId"
                            AND workspace."TenantId" = link."TenantId"
                        WHERE link."Id" = @link AND link."TenantId" = @tenant
                        """, ("link", sharedLink.Id), ("tenant", fixture.Tenant)));

                    var surveyValue = (FormSubmissionValue)fixture.Entities["form_submission_values"];
                    var surveyCount = await PostgreSqlMigrationTestDatabase.ScalarAsync<long>(database, """
                        SELECT count(*)
                        FROM form_submission_values AS answer
                        JOIN form_submissions AS submission
                          ON submission."Id" = answer."FormSubmissionId"
                          AND submission."TenantId" = answer."TenantId"
                        JOIN survey_targets AS target
                          ON target."Id" = submission."SurveyTargetId"
                          AND target."TenantId" = submission."TenantId"
                          AND target."PublishedSchemaId" = submission."PublishedSurveySchemaId"
                        JOIN published_survey_schema_fields AS field
                          ON field."PublishedSurveySchemaId" = target."PublishedSchemaId"
                          AND field."FormFieldDefinitionId" = answer."FormFieldDefinitionId"
                          AND field."TenantId" = answer."TenantId"
                        JOIN survey_respondent_identities AS identity
                          ON identity."FormSubmissionId" = submission."Id"
                          AND identity."TenantId" = submission."TenantId"
                        JOIN submission_idempotency AS receipt
                          ON receipt."FormSubmissionId" = submission."Id"
                          AND receipt."TenantId" = submission."TenantId"
                          AND receipt."SurveyTargetId" = target."Id"
                        WHERE answer."Id" = @answer AND answer."TenantId" = @tenant
                          AND identity."EnteredName" IS NOT NULL AND identity."AccountUserId" IS NULL
                          AND submission."RespondentUserId" IS NULL AND receipt."StatusCode" = 201
                        """, ("answer", surveyValue.Id), ("tenant", fixture.Tenant));
                    Assert.Equal(1, surveyCount);

                    var ordinary = (FormAnswer)fixture.Entities["form_answers"];
                    var ordinaryCount = await PostgreSqlMigrationTestDatabase.ScalarAsync<long>(database, """
                        SELECT count(*)
                        FROM form_answers AS answer
                        JOIN form_submission_values AS canonical
                          ON canonical."Id" = answer."Id" AND canonical."TenantId" = answer."TenantId"
                        JOIN form_submissions AS submission
                          ON submission."Id" = canonical."FormSubmissionId"
                          AND submission."TenantId" = canonical."TenantId"
                        WHERE answer."Id" = @answer AND answer."TenantId" = @tenant
                          AND canonical."LegacyQuestionId" = answer."FormQuestionId"
                          AND canonical."HasUninterpretedLegacyValue" = false
                          AND submission."SurveyTargetId" IS NULL
                        """, ("answer", ordinary.Id), ("tenant", fixture.Tenant));
                    Assert.Equal(1, ordinaryCount);

                    var workspacePublication = (WorkspaceSurveyPublication)fixture.Entities["workspace_survey_publications"];
                    var workspaceCount = await PostgreSqlMigrationTestDatabase.ScalarAsync<long>(database, """
                        SELECT count(*)
                        FROM workspace_survey_publications AS publication
                        JOIN form_versions AS version
                          ON (version."Id", version."TenantId", version."FormDefinitionId") =
                             (publication."FormVersionId", publication."TenantId", publication."FormDefinitionId")
                        JOIN form_definitions AS definition
                          ON definition."Id" = version."FormDefinitionId" AND definition."TenantId" = version."TenantId"
                        WHERE publication."Id" = @publication AND publication."TenantId" = @tenant
                          AND definition."WorkspaceId" = @workspace AND definition."ProjectId" IS NULL
                        """, ("publication", workspacePublication.Id), ("tenant", fixture.Tenant),
                        ("workspace", ((Workspace)fixture.Entities["workspaces"]).Id));
                    Assert.Equal(1, workspaceCount);

                    var feedbackCount = await PostgreSqlMigrationTestDatabase.ScalarAsync<long>(database, """
                        SELECT count(*)
                        FROM feedback_viewer_grants AS invitation
                        JOIN feedback_invitation_policies AS policy
                          ON policy."Id" = invitation."InvitationPolicyId"
                          AND policy."TenantId" = invitation."TenantId"
                        JOIN presentations AS presentation
                          ON presentation."Id" = invitation."PresentationId"
                          AND presentation."TenantId" = invitation."TenantId"
                          AND presentation."EventId" = policy."EventId"
                        JOIN feedback_report_cases AS report
                          ON report."PresentationId" = presentation."Id"
                          AND report."TenantId" = presentation."TenantId"
                        JOIN answer_visibility_decisions AS visibility
                          ON visibility."FormSubmissionValueId" = report."FormSubmissionValueId"
                          AND visibility."TenantId" = report."TenantId"
                        JOIN survey_feedback_export_requests AS request
                          ON request."PresentationId" = presentation."Id"
                          AND request."TenantId" = presentation."TenantId"
                        JOIN survey_feedback_export_grants AS grant_row
                          ON grant_row."ExportRequestId" = request."Id"
                          AND grant_row."TenantId" = request."TenantId"
                          AND grant_row."RecipientUserId" = request."RequesterId"
                        WHERE invitation."TenantId" = @tenant AND report."FormSubmissionValueId" = @answer
                          AND invitation."InviterUserId" <> invitation."RecipientUserId"
                          AND policy."Enabled" AND visibility."IsHidden"
                        """, ("tenant", fixture.Tenant), ("answer", surveyValue.Id));
                    Assert.Equal(1, feedbackCount);

                    var artifact = (SurveyFeedbackExportArtifactReservation)fixture.Entities["survey_feedback_export_artifact_reservations"];
                    var export = (SurveyFeedbackExportRequest)fixture.Entities["survey_feedback_export_requests"];
                    Assert.Equal(export.Id, artifact.ExportRequestId);
                    Assert.Equal(export.RequesterId, artifact.RequesterId);
                    Assert.Equal(export.TenantId, artifact.TenantId);
                    Assert.Equal(export.SourceDigest, artifact.SourceDigest);
                    var reservationCount = await PostgreSqlMigrationTestDatabase.ScalarAsync<long>(database, """
                        SELECT count(*)
                        FROM survey_feedback_export_artifact_reservations AS artifact
                        JOIN survey_feedback_export_requests AS request
                          ON request."Id" = artifact."ExportRequestId"
                          AND request."TenantId" = artifact."TenantId"
                          AND request."RequesterId" = artifact."RequesterId"
                          AND request."SourceDigest" = artifact."SourceDigest"
                        WHERE artifact."Id" = @artifact AND artifact."TenantId" = @tenant
                        """, ("artifact", artifact.Id), ("tenant", fixture.Tenant));
                    Assert.Equal(1, reservationCount);
                    var foreign = fixture.Tenant == alpha.Tenant ? beta : alpha;
                    Assert.Equal(0L, await PostgreSqlMigrationTestDatabase.ScalarAsync<long>(database, """
                        SELECT count(*)
                        FROM survey_feedback_export_artifact_reservations AS artifact
                        JOIN survey_feedback_export_requests AS request
                          ON request."Id" = artifact."ExportRequestId"
                          AND request."TenantId" = artifact."TenantId"
                          AND request."RequesterId" = artifact."RequesterId"
                        WHERE artifact."Id" = @artifact AND request."TenantId" = @tenant
                        """, ("artifact", artifact.Id), ("tenant", foreign.Tenant)));
                }
            });
}
