using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Tests.PostgreSql;
using Coglatas.Tests.SecurityArchitecture;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace Coglatas.Tests.Aq;

[Trait("Feature", "AQ")]
[Trait("Category", "PostgreSQLIntegration")]
public sealed class AqPopulatedMainMigrationPostgreSqlTests
{
    private const string MainMigration = "20261213083701_ScopeDurableExportToWorkspaceSurvey";
    private const string BeforeEventHeaders = "20261213180000_PinWorkspaceSurveyConfirmation";

    [PostgreSqlFact]
    public Task PopulatedMainPreservesSurveyPublicationsResponsesAndExportsThroughUpgradeAndRollback() =>
        PostgreSqlMigrationTestDatabase.WithTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await PostgreSqlMigrationTestDatabase.MigrateAsync(database, MainMigration);
                await SecurityArchitectureRlsRowFixtures.SeedAsync(database, Guid.NewGuid(), mainSurveyBaseline: true);
                await SecurityArchitectureRlsRowFixtures.SeedAsync(database, Guid.NewGuid(), mainSurveyBaseline: true);

                var before = await ReadHistoricalRowsAsync(database);
                Assert.Equal(2, await PostgreSqlMigrationTestDatabase.ScalarAsync<long>(database,
                    """SELECT count(*) FROM form_submissions WHERE "WorkspaceSurveyPublicationId" IS NOT NULL"""));
                Assert.Equal(2, await PostgreSqlMigrationTestDatabase.ScalarAsync<long>(database,
                    """SELECT count(*) FROM form_submissions WHERE "PublishedSurveySchemaId" IS NOT NULL"""));
                Assert.Equal(2, await PostgreSqlMigrationTestDatabase.ScalarAsync<long>(database,
                    """
                    SELECT count(*) FROM form_submissions
                    WHERE "WorkspaceSurveyPublicationId" IS NULL AND "PublishedSurveySchemaId" IS NULL
                    """));
                Assert.Equal(2, await PostgreSqlMigrationTestDatabase.ScalarAsync<long>(database,
                    """SELECT count(*) FROM survey_feedback_export_requests WHERE "WorkspaceSurveyPublicationId" IS NOT NULL"""));
                Assert.Equal(2, await PostgreSqlMigrationTestDatabase.ScalarAsync<long>(database,
                    "SELECT count(*) FROM survey_template_versions"));
                Assert.Equal(2, await PostgreSqlMigrationTestDatabase.ScalarAsync<long>(database,
                    "SELECT count(*) FROM survey_common_branch_graph_versions"));

                await PostgreSqlMigrationTestDatabase.MigrateAsync(database);
                Assert.Equal(before, await ReadHistoricalRowsAsync(database));
                Assert.Equal(0, await PostgreSqlMigrationTestDatabase.ScalarAsync<long>(database,
                    """SELECT count(*) FROM survey_feedback_export_requests WHERE "PublicationVersionRef" IS NOT NULL"""));
                Assert.Equal(0, await PostgreSqlMigrationTestDatabase.ScalarAsync<long>(database,
                    "SELECT count(*) FROM survey_published_headers"));
                Assert.Equal(0, await PostgreSqlMigrationTestDatabase.ScalarAsync<long>(database, """
                    SELECT count(*) FROM workspace_survey_publications
                    WHERE "ReceptionOpensAtUtc" IS NOT NULL OR "ReceptionClosesAtUtc" IS NOT NULL OR "RequiresConfirmation"
                    """));
                Assert.Equal(0, await PostgreSqlMigrationTestDatabase.ScalarAsync<long>(database, """
                    SELECT count(*) FROM form_versions
                    WHERE "WorkspaceAppearanceSnapshotJson" IS NOT NULL OR "WorkspaceBranchSnapshotJson" IS NOT NULL
                        OR "WorkspaceConfirmationMessage" IS NOT NULL OR "WorkspaceLocalizedContentSnapshotJson" IS NOT NULL
                    """));
                Assert.Equal(0, await PostgreSqlMigrationTestDatabase.ScalarAsync<long>(database, """
                    SELECT count(*) FROM form_definitions WHERE "WorkspaceContentSettingsJson" IS NOT NULL
                    """));
                await AssertHistoricalWorkspaceSharingDefaultsAsync(database);
                Assert.Equal(0, await PostgreSqlMigrationTestDatabase.ScalarAsync<long>(database, """
                    SELECT count(*) FROM published_survey_schemas WHERE "PublicBranchGraphVersionId" IS NOT NULL
                    """));
                await using (var context = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database))
                {
                    Assert.Equal(context.Database.GetMigrations(), await context.Database.GetAppliedMigrationsAsync());
                    Assert.Empty(await context.Database.GetPendingMigrationsAsync());
                    Assert.False(context.Database.HasPendingModelChanges());
                }

                await PostgreSqlMigrationTestDatabase.MigrateAsync(database, MainMigration);
                Assert.Equal(before, await ReadHistoricalRowsAsync(database));
                await PostgreSqlMigrationTestDatabase.MigrateAsync(database);
                Assert.Equal(before, await ReadHistoricalRowsAsync(database));
                await AssertHistoricalWorkspaceSharingDefaultsAsync(database);
            });

    private static async Task AssertHistoricalWorkspaceSharingDefaultsAsync(string database) =>
        Assert.Equal(0, await PostgreSqlMigrationTestDatabase.ScalarAsync<long>(database, """
            SELECT count(*) FROM form_definitions
            WHERE "WorkspaceAdministratorsExcluded" IS DISTINCT FROM FALSE
               OR "WorkspaceTeachersExcluded" IS DISTINCT FROM FALSE
               OR "WorkspaceSharingRevision" IS DISTINCT FROM 1
            """));

    [PostgreSqlFact]
    public Task RevokedWorkspaceHeaderSurvivesEventHeaderUpgradeAndStoredEventHeaderFencesDowngrade() =>
        PostgreSqlMigrationTestDatabase.WithTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await PostgreSqlMigrationTestDatabase.MigrateAsync(database, BeforeEventHeaders);
                var workspaceTenant = Guid.NewGuid();
                var fixture = await SecurityArchitectureRlsRowFixtures.SeedAsync(database, workspaceTenant);
                var workspace = (Workspace)fixture.Entities["workspaces"];
                var actor = (User)fixture.Entities["users"];
                var publishedAt = new DateTimeOffset(2026, 12, 13, 9, 0, 0, TimeSpan.Zero);
                var definition = FormDefinition.Create(workspaceTenant, actor.Id, workspace.Id, null, null,
                    FormPurpose.Survey, "Synthetic scheduled and styled Workspace survey");
                var appearance = FormDesignSnapshot.Publish(null, null, null, FormDesignSnapshot.Preset(FormDesignPreset.School));
                var version = FormVersion.Publish(definition, 1,
                    [new SurveyField("feedback", "Feedback", SurveyFieldType.Text, false, [])], publishedAt,
                    workspaceAppearance: new WorkspaceFormAppearance(appearance.Theme, FormDesignPreset.School, Custom: false));
                var publication = WorkspaceSurveyPublication.Publish(workspace, definition, version);
                publication.SetReceptionWindow(publication.VersionNo, publishedAt.AddHours(1), publishedAt.AddHours(2));
                definition.CreatedAt = version.CreatedAt = version.Fields.Single().CreatedAt = publication.CreatedAt = publishedAt;
                await PostgreSqlMigrationTestDatabase.MigrateAsync(database);
                await using (var writer = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database))
                {
                    writer.AddRange(definition, version, publication);
                    await writer.SaveChangesAsync();
                }
                await PostgreSqlMigrationTestDatabase.MigrateAsync(database, BeforeEventHeaders);
                await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                    UPDATE survey_published_headers SET "RevokedAtUtc" = "AuthorizedAtUtc" + interval '1 minute'
                    WHERE "TenantId" = @tenant
                    """, ("tenant", workspaceTenant));
                var before = await ReadWorkspaceHeaderHistoryAsync(database, workspaceTenant);
                Assert.Single(before);
                var workspaceDowngrade = await Assert.ThrowsAsync<PostgresException>(() =>
                    PostgreSqlMigrationTestDatabase.MigrateAsync(database, SecurityArchitectureRlsRelationCatalogue.PublicBranchBindingMigration));
                Assert.Contains("Workspace Survey image approval history must be preserved", workspaceDowngrade.MessageText,
                    StringComparison.Ordinal);
                Assert.Equal(before, await ReadWorkspaceHeaderHistoryAsync(database, workspaceTenant));

                await PostgreSqlMigrationTestDatabase.MigrateAsync(database);
                Assert.Equal(before, await ReadWorkspaceHeaderHistoryAsync(database, workspaceTenant));
                await using (var reader = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database))
                {
                    var persistedVersion = await reader.Set<FormVersion>().SingleAsync(row => row.Id == version.Id);
                    Assert.Equal(version.WorkspaceAppearanceSnapshotJson, persistedVersion.WorkspaceAppearanceSnapshotJson);
                    var persistedPublication = await reader.Set<WorkspaceSurveyPublication>().SingleAsync(row => row.Id == publication.Id);
                    Assert.Equal(version.Id, persistedPublication.FormVersionId);
                    Assert.Equal(publication.ReceptionOpensAtUtc, persistedPublication.ReceptionOpensAtUtc);
                    Assert.Equal(publication.ReceptionClosesAtUtc, persistedPublication.ReceptionClosesAtUtc);
                }
                Assert.True(await PostgreSqlMigrationTestDatabase.ScalarAsync<bool>(database, """
                    SELECT "RevokedAtUtc" IS NOT NULL AND "SurveyTargetId" IS NULL AND "PublishedSurveySchemaId" IS NULL
                    FROM survey_published_headers WHERE "TenantId" = @tenant
                    """, ("tenant", workspaceTenant)));

                var eventTenant = Guid.NewGuid();
                // This test targets the older Event-header retention guard, not the
                // independently tested shared-registration rollback guard.
                await SecurityArchitectureRlsRowFixtures.SeedAsync(database, eventTenant,
                    seedSharedRegistration: false);
                Assert.Equal(0L, await PostgreSqlMigrationTestDatabase.ScalarAsync<long>(database,
                    "SELECT count(*) FROM shared_registration_links"));
                var eventId = await PostgreSqlMigrationTestDatabase.ScalarAsync<Guid>(database, """
                    UPDATE survey_published_headers SET "RevokedAtUtc" = "AuthorizedAtUtc" + interval '1 minute'
                    WHERE "TenantId" = @tenant AND "SurveyTargetId" IS NOT NULL RETURNING "Id"
                    """, ("tenant", eventTenant));
                Assert.NotEqual(Guid.Empty, eventId);
                var rejected = await Assert.ThrowsAsync<PostgresException>(() =>
                    PostgreSqlMigrationTestDatabase.MigrateAsync(database, BeforeEventHeaders));
                Assert.Contains("Event Survey image approval history must be preserved", rejected.MessageText,
                    StringComparison.Ordinal);
                Assert.Equal(before, await ReadWorkspaceHeaderHistoryAsync(database, workspaceTenant));
                Assert.True(await PostgreSqlMigrationTestDatabase.ScalarAsync<bool>(database, """
                    SELECT "RevokedAtUtc" IS NOT NULL AND "PublishedSurveySchemaId" IS NOT NULL
                    FROM survey_published_headers WHERE "Id" = @header
                    """, ("header", eventId)));
            });

    private static Task<List<string>> ReadWorkspaceHeaderHistoryAsync(string database, Guid tenant) =>
        PostgreSqlMigrationTestDatabase.QueryAsync(database, """
            SELECT (to_jsonb(header) - ARRAY['SurveyTargetId', 'PublishedSurveySchemaId'])::text
            FROM survey_published_headers header WHERE "TenantId" = @tenant ORDER BY "Id"
            """, reader => reader.GetString(0), ("tenant", tenant));

    private static Task<List<(string Relation, string Row)>> ReadHistoricalRowsAsync(string database) =>
        PostgreSqlMigrationTestDatabase.QueryAsync(database, """
            SELECT relation, row_data::text
            FROM (
                SELECT 'form_definitions' AS relation, "Id", to_jsonb(item) -
                    ARRAY['WorkspaceConfirmationMessage', 'WorkspaceContentSettingsJson', 'WorkspaceAdministratorsExcluded',
                          'WorkspaceTeachersExcluded', 'WorkspaceSharingRevision'] AS row_data
                    FROM form_definitions item
                UNION ALL
                SELECT 'form_versions', "Id", to_jsonb(item) -
                    ARRAY['WorkspaceConfirmationMessage', 'WorkspaceAppearanceSnapshotJson', 'WorkspaceBranchSnapshotJson',
                          'WorkspaceLocalizedContentSnapshotJson']
                    FROM form_versions item
                UNION ALL SELECT 'form_submissions', "Id", to_jsonb(item) FROM form_submissions item
                UNION ALL SELECT 'form_submission_values', "Id", to_jsonb(item) FROM form_submission_values item
                UNION ALL SELECT 'form_questions', "Id", to_jsonb(item) FROM form_questions item
                UNION ALL SELECT 'form_field_definitions', "Id", to_jsonb(item) FROM form_field_definitions item
                UNION ALL SELECT 'submission_idempotency', "Id", to_jsonb(item) FROM submission_idempotency item
                UNION ALL SELECT 'survey_public_codes', "Id", to_jsonb(item) FROM survey_public_codes item
                UNION ALL SELECT 'survey_targets', "Id", to_jsonb(item) FROM survey_targets item
                UNION ALL SELECT 'survey_question_drafts', "Id", to_jsonb(item) FROM survey_question_drafts item
                UNION ALL SELECT 'target_question_set_versions', "Id", to_jsonb(item) FROM target_question_set_versions item
                UNION ALL SELECT 'published_survey_schemas', "Id", to_jsonb(item) - 'PublicBranchGraphVersionId'
                    FROM published_survey_schemas item
                UNION ALL SELECT 'published_survey_schema_fields', "Id", to_jsonb(item) FROM published_survey_schema_fields item
                UNION ALL SELECT 'survey_feedback_export_requests', "Id", to_jsonb(item) - 'PublicationVersionRef'
                    FROM survey_feedback_export_requests item
                UNION ALL SELECT 'survey_feedback_export_artifact_reservations', "Id", to_jsonb(item)
                    FROM survey_feedback_export_artifact_reservations item
                UNION ALL SELECT 'survey_feedback_export_stored_grants', "Id", to_jsonb(item)
                    FROM survey_feedback_export_stored_grants item
                UNION ALL SELECT 'survey_templates', "Id", to_jsonb(item) FROM survey_templates item
                UNION ALL SELECT 'survey_template_versions', "Id", to_jsonb(item) FROM survey_template_versions item
                UNION ALL SELECT 'survey_branch_review_snapshots', "Id", to_jsonb(item) FROM survey_branch_review_snapshots item
                UNION ALL SELECT 'survey_common_branch_graph_versions', "Id", to_jsonb(item) FROM survey_common_branch_graph_versions item
                UNION ALL SELECT 'survey_workspace_appearances', "Id", to_jsonb(item) FROM survey_workspace_appearances item
                UNION ALL SELECT 'workspace_survey_publications', "Id", to_jsonb(item) -
                    ARRAY['ReceptionOpensAtUtc', 'ReceptionClosesAtUtc', 'RequiresConfirmation']
                    FROM workspace_survey_publications item
            ) history
            ORDER BY relation COLLATE "C", "Id"
            """, reader => (reader.GetString(0), reader.GetString(1)));
}
