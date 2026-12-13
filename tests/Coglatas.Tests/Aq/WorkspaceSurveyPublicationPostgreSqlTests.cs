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
                await using (var migrated = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database))
                {
                    var preserved = await migrated.WorkspaceSurveyPublications.SingleAsync();
                    Assert.Equal(publication.Id, preserved.Id);
                    Assert.Equal(first.Id, preserved.FormVersionId);
                    Assert.True(preserved.IsReceptionOpen);
                    Assert.Null(preserved.ReceptionOpensAtUtc);
                    Assert.Null(preserved.ReceptionClosesAtUtc);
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
            });
}
