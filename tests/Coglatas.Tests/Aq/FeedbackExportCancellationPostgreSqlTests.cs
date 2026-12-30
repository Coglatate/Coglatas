using System.Data.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.SurveyFeedback;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Audit;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Npgsql;

namespace Coglatas.Tests.Aq;

public sealed partial class FeedbackExportExecutionStorePostgreSqlTests
{
    private const string CancellationAction = IFeedbackExportStoredMutationBoundary.CancellationAuditAction;

    [PostgreSqlFact]
    public Task AuditedCancellationIsScopedAndConcurrentAttemptsReplayOneTransition() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(5));
            var clock = new TestClock();
            await using var firstDb = CreateCancellationContext(database, key.TenantId, out var tenant);
            await using var secondDb = CreateCancellationContext(database, key.TenantId, out var secondTenant);
            var store = new EfFeedbackExportExecutionStore(firstDb, clock);
            var queued = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryQueueAsync(key, CancellationToken.None));
            var scope = CancellationScope(queued, project, activity);
            var first = CreateCancellationBoundary(firstDb, tenant, key.RequesterId, clock);
            var second = CreateCancellationBoundary(secondDb, secondTenant, key.RequesterId, clock);

            Assert.Null(await first.CancelAsync(key with { RequesterId = Guid.NewGuid() }, scope, AllowCurrent, CancellationToken.None));
            Assert.Null(await first.CancelAsync(key, scope with { Id = Guid.NewGuid() }, AllowCurrent, CancellationToken.None));
            Assert.Null(await first.CancelAsync(key, scope with { TenantId = Guid.NewGuid() }, AllowCurrent, CancellationToken.None));

            var receipts = await Task.WhenAll(first.CancelAsync(key, scope, AllowCurrent, CancellationToken.None),
                second.CancelAsync(key, scope, AllowCurrent, CancellationToken.None));
            var expected = new FeedbackExportCancellationReceipt(key.ExportRequestId, queued.VersionNo + 1, 0);
            Assert.All(receipts, receipt => Assert.Equal(expected, receipt));
            Assert.Equal(expected, await first.CancelAsync(key, scope, AllowCurrent, CancellationToken.None));
            var persisted = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(key, CancellationToken.None));
            Assert.Equal(SurveyFeedbackExportExecutionState.Cancelled, persisted.State);
            Assert.Equal(expected.VersionNo, persisted.VersionNo);
            var log = Assert.Single(await CancellationAudits(firstDb, key));
            Assert.Equal(key.RequesterId, log.ActorUserId);
            Assert.Equal(project.Id, log.ProjectId);
            Assert.Equal(project.WorkspaceId, log.WorkspaceId);
        });

    [PostgreSqlFact]
    public Task WorkspaceCancellationBindsPublicationVersionRequesterAndAuditScope() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var form = FormDefinition.Create(host.Tenant.Id, host.Actor.Id, host.Workspace.Id, null, null,
                FormPurpose.Survey, "Synthetic Workspace cancellation");
            var version = FormVersion.Publish(form, 1, [new SurveyField("feedback", "Feedback", SurveyFieldType.Text, true, [])], Now);
            var publication = WorkspaceSurveyPublication.Publish(host.Workspace, form, version);
            var request = SurveyFeedbackExportRequest.PrepareWorkspaceSurvey(Guid.NewGuid(), publication, version,
                host.Actor.Id, "aggregate", "[\"questionLabel\"]", new string('a', 64), "workspace-cancel", Now.AddMinutes(5));
            await using (var seed = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database))
            {
                seed.AddRange(form, version, publication, request);
                await seed.SaveChangesAsync();
            }

            var key = new FeedbackExportExecutionKey(host.Tenant.Id, host.Actor.Id, request.Id);
            var scope = new WorkspaceSurveyExportScope(key.TenantId, host.Workspace.Id, publication.Id, form.Id, version.Id);
            var clock = new TestClock();
            await using var db = CreateCancellationContext(database, key.TenantId, out var tenant);
            var store = new EfFeedbackExportExecutionStore(db, clock);
            var queued = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryQueueAsync(key, CancellationToken.None));
            var boundary = CreateCancellationBoundary(db, tenant, key.RequesterId, clock);

            Assert.Null(await boundary.CancelAsync(key with { RequesterId = Guid.NewGuid() },
                FeedbackExportScope.ForWorkspaceSurvey(scope), AllowCurrent, CancellationToken.None));
            Assert.Null(await boundary.CancelAsync(key, FeedbackExportScope.ForWorkspaceSurvey(scope with { VersionId = Guid.NewGuid() }),
                AllowCurrent, CancellationToken.None));
            Assert.Null(await boundary.CancelAsync(key, FeedbackExportScope.ForWorkspaceSurvey(scope with { PublicationId = Guid.NewGuid() }),
                AllowCurrent, CancellationToken.None));
            Assert.Null(await boundary.CancelAsync(key, FeedbackExportScope.ForWorkspaceSurvey(scope with { FormId = Guid.NewGuid() }),
                AllowCurrent, CancellationToken.None));
            var presentation = new PresentationFeedbackScope(key.TenantId, Guid.NewGuid(), activity.Id, project.Id, project.WorkspaceId,
                "Other source", activity.StartsAt, activity.EndsAt, null, false);
            Assert.Null(await boundary.CancelAsync(key, presentation, AllowCurrent, CancellationToken.None));
            var checks = 0;
            Task<bool> RevokeBeforeCommit(string _, CancellationToken __) => Task.FromResult(++checks == 1);
            Assert.Null(await boundary.CancelAsync(key, FeedbackExportScope.ForWorkspaceSurvey(scope),
                RevokeBeforeCommit, CancellationToken.None));
            Assert.Equal(queued, await store.ReadAsync(key, CancellationToken.None));
            Assert.Empty(await CancellationAudits(db, key));

            var expected = new FeedbackExportCancellationReceipt(request.Id, queued.VersionNo + 1, 0);
            Assert.Equal(expected, await boundary.CancelAsync(key, FeedbackExportScope.ForWorkspaceSurvey(scope),
                AllowCurrent, CancellationToken.None));
            Assert.Equal(expected, await boundary.CancelAsync(key, FeedbackExportScope.ForWorkspaceSurvey(scope),
                AllowCurrent, CancellationToken.None));
            var audit = Assert.Single(await CancellationAudits(db, key));
            Assert.Equal(host.Workspace.Id, audit.WorkspaceId);
            Assert.Null(audit.ProjectId);
        });

    [PostgreSqlFact]
    public Task AuditedCancellationRollsBackOnAuditCommitFailureAndCanRetry() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(5));
            var clock = new TestClock();
            await using var db = CreateCancellationContext(database, key.TenantId, out var tenant);
            var store = new EfFeedbackExportExecutionStore(db, clock);
            var queued = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryQueueAsync(key, CancellationToken.None));
            var scope = CancellationScope(queued, project, activity);
            var boundary = CreateCancellationBoundary(db, tenant, key.RequesterId, clock);

            await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                CREATE FUNCTION test_export_cancel_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN
                    RAISE EXCEPTION 'Synthetic export cancellation audit commit failure' USING ERRCODE = '23514';
                END;
                $$;
                CREATE CONSTRAINT TRIGGER test_export_cancel_audit_failure
                AFTER INSERT ON audit_logs DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
                WHEN (NEW."Action" = 'SurveyFeedbackStoredExportCancelled')
                EXECUTE FUNCTION test_export_cancel_audit_failure();
                """);
            try
            {
                var failure = await Assert.ThrowsAsync<PostgresException>(() =>
                    boundary.CancelAsync(key, scope, AllowCurrent, CancellationToken.None));
                Assert.Equal(PostgresErrorCodes.CheckViolation, failure.SqlState);
                var persisted = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(key, CancellationToken.None));
                Assert.Equal(queued.State, persisted.State);
                Assert.Equal(queued.VersionNo, persisted.VersionNo);
                Assert.Empty(await CancellationAudits(db, key));
            }
            finally
            {
                await PostgreSqlMigrationTestDatabase.ExecuteAsync(database,
                    "DROP TRIGGER test_export_cancel_audit_failure ON audit_logs");
            }

            var cancelled = Assert.IsType<FeedbackExportCancellationReceipt>(
                await boundary.CancelAsync(key, scope, AllowCurrent, CancellationToken.None));
            Assert.Equal(queued.VersionNo + 1, cancelled.VersionNo);
            Assert.Equal(cancelled, await boundary.CancelAsync(key, scope, AllowCurrent, CancellationToken.None));
            Assert.Single(await CancellationAudits(db, key));
        });

    [PostgreSqlFact]
    public Task AuditedCancellationReconcilesACommittedTransitionAfterLostAcknowledgement() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(5));
            var clock = new TestClock();
            await using var db = CreateCancellationContext(database, key.TenantId, out var tenant);
            var store = new EfFeedbackExportExecutionStore(db, clock);
            var queued = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryQueueAsync(key, CancellationToken.None));
            var scope = CancellationScope(queued, project, activity);
            await using var faultedDb = CreateCancellationContext(database, key.TenantId, out var faultedTenant,
                new LostCancellationCommitAcknowledgement());
            var faulted = CreateCancellationBoundary(faultedDb, faultedTenant, key.RequesterId, clock);
            await Assert.ThrowsAsync<IOException>(() => faulted.CancelAsync(key, scope, AllowCurrent, CancellationToken.None));

            var recovered = CreateCancellationBoundary(db, tenant, key.RequesterId, clock);
            var receipt = Assert.IsType<FeedbackExportCancellationReceipt>(
                await recovered.CancelAsync(key, scope, AllowCurrent, CancellationToken.None));
            Assert.Equal(queued.VersionNo + 1, receipt.VersionNo);
            Assert.Single(await CancellationAudits(db, key));
        });

    [PostgreSqlFact]
    public Task AuditedCancellationAndCompletionHaveOneWinnerAndPreserveReservations() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(5));
            var clock = new TestClock();
            await using var db = CreateCancellationContext(database, key.TenantId, out var tenant);
            await using var completionDb = CreateTenantContext(database, key.TenantId);
            var store = new EfFeedbackExportExecutionStore(completionDb, clock);
            var prepared = await PrepareCompletionAsync(completionDb, key, clock);
            var building = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(key, CancellationToken.None));
            var scope = CancellationScope(building, project, activity);
            var boundary = CreateCancellationBoundary(db, tenant, key.RequesterId, clock);

            var cancelling = boundary.CancelAsync(key, scope, AllowCurrent, CancellationToken.None);
            var completing = store.TryCompleteAsync(key, prepared.Reserved.ExecutionVersionNo,
                prepared.Verified.ClaimToken, prepared.Verified, CancellationToken.None);
            await Task.WhenAll(cancelling, completing);
            var cancelled = await cancelling;
            var ready = await completing;
            Assert.NotEqual(cancelled is null, ready is null);

            var persisted = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(key, CancellationToken.None));
            Assert.Equal(building.VersionNo + 1, persisted.VersionNo);
            Assert.Equal(cancelled is null ? SurveyFeedbackExportExecutionState.Ready :
                SurveyFeedbackExportExecutionState.Cancelled, persisted.State);
            Assert.Equal(cancelled is null ? 0 : 1, (await CancellationAudits(db, key)).Length);
            var reservations = new EfFeedbackExportReservationStore(db, clock);
            Assert.Equal(prepared.Reserved.Artifacts.ToArray(), (await reservations.ReadAsync(
                key, prepared.Verified.ClaimToken, CancellationToken.None)).ToArray());
        });

    private static Task<bool> AllowCurrent(string _, CancellationToken __) => Task.FromResult(true);

    private static PresentationFeedbackScope CancellationScope(SurveyFeedbackExportExecution execution,
        Project project, ActivityEvent activity) =>
        new(execution.TenantId, Assert.IsType<Guid>(execution.PresentationId), activity.Id, project.Id, project.WorkspaceId,
            "Synthetic export cancellation", activity.StartsAt, activity.EndsAt, null, false);

    private static AppDbContext CreateCancellationContext(string database, Guid tenantId, out CurrentTenantService tenant,
        IInterceptor? interceptor = null)
    {
        tenant = new CurrentTenantService();
        tenant.SetTenant(tenantId, "synthetic-export-cancellation");
        var builder = new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(database);
        if (interceptor is not null)
            builder.AddInterceptors(interceptor);
        return new AppDbContext(builder.Options, tenant);
    }

    private static EfFeedbackExportStoredMutationBoundary CreateCancellationBoundary(AppDbContext db,
        CurrentTenantService tenant, Guid userId, IClock clock)
    {
        var actor = new CancellationUser(userId);
        return new EfFeedbackExportStoredMutationBoundary(db, clock, actor, new DbAuditLogger(db, clock, actor, tenant));
    }

    private static Task<AuditLog[]> CancellationAudits(AppDbContext db, FeedbackExportExecutionKey key) =>
        db.AuditLogs.AsNoTracking().Where(row => row.TenantId == key.TenantId && row.EntityId == key.ExportRequestId &&
            row.Action == CancellationAction).ToArrayAsync();

    private sealed class CancellationUser(Guid userId) : ICurrentUser
    {
        public Guid? UserId => userId;
        public Guid? SessionId => null;
        public string? Email => null;
        public SystemRole? SystemRole => null;
        public bool IsAuthenticated => true;
    }

    private sealed class LostCancellationCommitAcknowledgement : DbTransactionInterceptor
    {
        public override Task TransactionCommittedAsync(DbTransaction transaction, TransactionEndEventData eventData,
            CancellationToken cancellationToken = default) =>
            throw new IOException("Synthetic interruption after PostgreSQL committed.");
    }
}
