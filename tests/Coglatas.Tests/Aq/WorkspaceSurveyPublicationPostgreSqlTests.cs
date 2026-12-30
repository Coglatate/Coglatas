using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

public sealed class WorkspaceSurveyPublicationPostgreSqlTests
{
    [PostgreSqlFact]
    public Task PersistsOneWorkspacePublicationAndRejectsConcurrentReceptionChanges() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database);
                var definition = FormDefinition.Create(host.Tenant.Id, host.Actor.Id, host.Workspace.Id, null, null,
                    FormPurpose.Survey, "Synthetic Workspace Survey");
                var fields = new[] { new SurveyField("feedback", "Feedback", SurveyFieldType.Text, true, []) };
                var first = FormVersion.Publish(definition, 1, fields, DateTimeOffset.UtcNow);
                var second = FormVersion.Publish(definition, 2, fields, DateTimeOffset.UtcNow);
                var publication = WorkspaceSurveyPublication.Publish(host.Workspace, definition, first);
                await using (var writer = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database))
                {
                    writer.AddRange(definition, first, second, publication);
                    await writer.SaveChangesAsync();
                }

                await PostgreSqlMigrationTestDatabase.MigrateAsync(database, "20261213104300_PinWorkspaceSurveyAppearance");
                await PostgreSqlMigrationTestDatabase.MigrateAsync(database, "20261213112422_ScheduleWorkspaceSurveyReception");
                var scheduled = Assert.Single(await PostgreSqlMigrationTestDatabase.QueryAsync(database,
                    """
                    SELECT "Id", "FormVersionId", "IsReceptionOpen", "ReceptionOpensAtUtc", "ReceptionClosesAtUtc"
                    FROM workspace_survey_publications
                    """,
                    row => (Id: row.GetGuid(0), VersionId: row.GetGuid(1), Open: row.GetBoolean(2),
                        Unbounded: row.IsDBNull(3) && row.IsDBNull(4))));
                Assert.Equal(publication.Id, scheduled.Id);
                Assert.Equal(first.Id, scheduled.VersionId);
                Assert.True(scheduled.Open);
                Assert.True(scheduled.Unbounded);

                await PostgreSqlMigrationTestDatabase.MigrateAsync(database);
                await using (var migrated = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database))
                {
                    var atLatest = await migrated.WorkspaceSurveyPublications.SingleAsync();
                    Assert.Equal(publication.Id, atLatest.Id);
                    Assert.False(atLatest.RequiresConfirmation);
                }

                await using (var duplicate = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database))
                {
                    duplicate.Add(WorkspaceSurveyPublication.Publish(host.Workspace, definition, second));
                    var exception = await Assert.ThrowsAsync<DbUpdateException>(() => duplicate.SaveChangesAsync());
                    Assert.Equal(PostgresErrorCodes.UniqueViolation, Assert.IsType<PostgresException>(exception.InnerException).SqlState);
                }

                await using var versionWriter = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                await using var receptionWriter = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var observedVersion = await versionWriter.WorkspaceSurveyPublications.SingleAsync();
                var observedReception = await receptionWriter.WorkspaceSurveyPublications.SingleAsync();
                observedVersion.SelectVersion(observedVersion.VersionNo, definition, second);
                observedReception.SetReception(observedReception.VersionNo, open: false);
                await receptionWriter.SaveChangesAsync();
                await Assert.ThrowsAsync<DbUpdateConcurrencyException>(() => versionWriter.SaveChangesAsync());

                await using var reader = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var stored = await reader.WorkspaceSurveyPublications.SingleAsync();
                Assert.Equal(first.Id, stored.FormVersionId);
                Assert.False(stored.IsReceptionOpen);
                Assert.Equal(2, stored.VersionNo);

                const string beforeSubmissionReview = "20261213190000_AddEventSurveyPublishedHeader";
                stored.SetSubmissionReview(stored.VersionNo, required: true);
                await reader.SaveChangesAsync();
                var downgrade = await Assert.ThrowsAsync<PostgresException>(() =>
                    PostgreSqlMigrationTestDatabase.MigrateAsync(database, beforeSubmissionReview));
                Assert.Equal(PostgresErrorCodes.CheckViolation, downgrade.SqlState);
                Assert.Contains("Workspace Survey submission review is required", downgrade.MessageText, StringComparison.Ordinal);
                Assert.True(await PostgreSqlMigrationTestDatabase.ScalarAsync<bool>(database,
                    """SELECT "RequiresConfirmation" FROM workspace_survey_publications WHERE "Id" = @id""", ("id", stored.Id)));

                stored.SetSubmissionReview(stored.VersionNo, required: false);
                await reader.SaveChangesAsync();
                await PostgreSqlMigrationTestDatabase.MigrateAsync(database, beforeSubmissionReview);
                await PostgreSqlMigrationTestDatabase.MigrateAsync(database);
                Assert.False(await PostgreSqlMigrationTestDatabase.ScalarAsync<bool>(database,
                    """SELECT "RequiresConfirmation" FROM workspace_survey_publications WHERE "Id" = @id""", ("id", stored.Id)));
            });
}
