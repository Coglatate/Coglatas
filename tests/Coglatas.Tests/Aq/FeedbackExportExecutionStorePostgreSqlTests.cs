using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

[Trait("Feature", "AQ")]
[Trait("Category", "PostgreSQLIntegration")]
public sealed partial class FeedbackExportExecutionStorePostgreSqlTests
{
    private const string PreviousMigration = "20261206112201_AddSurveyWorkspaceAppearances";
    private const string ExecutionMigration = "20261209093500_AddInactiveSurveyFeedbackExportExecution";
    private static readonly DateTimeOffset Now = new(2026, 12, 1, 12, 0, 0, TimeSpan.Zero);
    private static readonly string SourceDigest = new('A', 64);

    [PostgreSqlFact]
    public Task LegacyRequestLookupStopsRecognizingEnrolledRequestsAcrossContexts() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(30));
            await using var reader = CreateTenantContext(database, key.TenantId);
            var legacy = new EfFeedbackCsvRepository(reader);
            Assert.True(await legacy.IsLegacyRequestAsync(
                key.TenantId, key.RequesterId, key.ExportRequestId, CancellationToken.None));
            Assert.False(await legacy.IsLegacyRequestAsync(
                key.TenantId, Guid.NewGuid(), key.ExportRequestId, CancellationToken.None));

            await using var otherTenant = CreateTenantContext(database, Guid.NewGuid());
            Assert.False(await new EfFeedbackCsvRepository(otherTenant).IsLegacyRequestAsync(
                key.TenantId, key.RequesterId, key.ExportRequestId, CancellationToken.None));

            await using var writer = CreateTenantContext(database, key.TenantId);
            var store = new EfFeedbackExportExecutionStore(writer, new TestClock());
            var queued = Assert.IsType<SurveyFeedbackExportExecution>(
                await store.TryQueueAsync(key, CancellationToken.None));
            Assert.False(await legacy.IsLegacyRequestAsync(
                key.TenantId, key.RequesterId, key.ExportRequestId, CancellationToken.None));

            Assert.NotNull(await store.TryCancelAsync(key, queued.VersionNo, CancellationToken.None));
            Assert.False(await legacy.IsLegacyRequestAsync(
                key.TenantId, key.RequesterId, key.ExportRequestId, CancellationToken.None));
        });

    [PostgreSqlFact]
    public Task ConcurrentQueueAndClaimsUseOneVersionAndRecoverAfterExpiry() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(30));
            var clock = new TestClock();
            await using var firstDb = CreateTenantContext(database, key.TenantId);
            await using var secondDb = CreateTenantContext(database, key.TenantId);
            var first = new EfFeedbackExportExecutionStore(firstDb, clock);
            var second = new EfFeedbackExportExecutionStore(secondDb, clock);

            Assert.Null(await first.ReadAsync(key, CancellationToken.None));
            var queued = Assert.Single((await Task.WhenAll(
                first.TryQueueAsync(key, CancellationToken.None),
                second.TryQueueAsync(key, CancellationToken.None)))
                .OfType<SurveyFeedbackExportExecution>());
            Assert.Equal(1, queued.VersionNo);
            Assert.Equal(SurveyFeedbackExportExecutionState.Queued, queued.State);
            Assert.Equal(key.TenantId, queued.TenantId);
            Assert.Equal(key.RequesterId, queued.RequesterId);
            Assert.Equal(key.ExportRequestId, queued.ExportRequestId);
            Assert.Null(await second.TryQueueAsync(key, CancellationToken.None));

            var claimed = Assert.Single((await Task.WhenAll(
                first.TryClaimAsync(key, queued.VersionNo, TimeSpan.FromMinutes(2), CancellationToken.None),
                second.TryClaimAsync(key, queued.VersionNo, TimeSpan.FromMinutes(2), CancellationToken.None)))
                .OfType<SurveyFeedbackExportExecution>());
            Assert.Equal(2, claimed.VersionNo);
            Assert.Equal(1, claimed.AttemptCount);
            var originalToken = claimed.ClaimToken!.Value;
            var readback = Assert.IsType<SurveyFeedbackExportExecution>(await second.ReadAsync(key, CancellationToken.None));
            Assert.Equal(claimed.ClaimToken, readback.ClaimToken);
            Assert.Equal(claimed.ClaimExpiresAtUtc, readback.ClaimExpiresAtUtc);
            Assert.Null(await second.TryClaimAsync(key, claimed.VersionNo, TimeSpan.FromMinutes(2), CancellationToken.None));

            clock.UtcNow = Now.AddMinutes(1);
            var renewed = Assert.IsType<SurveyFeedbackExportExecution>(await first.TryRenewAsync(
                key, claimed.VersionNo, originalToken, TimeSpan.FromMinutes(3), CancellationToken.None));
            Assert.Equal(3, renewed.VersionNo);
            Assert.Equal(originalToken, renewed.ClaimToken);
            Assert.Equal(Now.AddMinutes(4), renewed.ClaimExpiresAtUtc);
            Assert.Null(await second.TryReleaseAsync(key, claimed.VersionNo, originalToken, CancellationToken.None));

            clock.UtcNow = renewed.ClaimExpiresAtUtc!.Value;
            Assert.Null(await first.TryFailAsync(key, renewed.VersionNo, originalToken, CancellationToken.None));
            var recovered = Assert.IsType<SurveyFeedbackExportExecution>(await second.TryClaimAsync(
                key, renewed.VersionNo, TimeSpan.FromMinutes(2), CancellationToken.None));
            Assert.Equal(4, recovered.VersionNo);
            Assert.Equal(2, recovered.AttemptCount);
            Assert.NotEqual(originalToken, recovered.ClaimToken!.Value);
            Assert.Null(await first.TryReleaseAsync(key, recovered.VersionNo, originalToken, CancellationToken.None));

            var cancelled = Assert.IsType<SurveyFeedbackExportExecution>(
                await second.TryCancelAsync(key, recovered.VersionNo, CancellationToken.None));
            Assert.Equal(5, cancelled.VersionNo);
            Assert.Equal(SurveyFeedbackExportExecutionState.Cancelled, cancelled.State);
            Assert.Null(await first.TryClaimAsync(key, cancelled.VersionNo, TimeSpan.FromMinutes(1), CancellationToken.None));

            await using var restartedDb = CreateTenantContext(database, key.TenantId);
            var restarted = new EfFeedbackExportExecutionStore(restartedDb, clock);
            var restored = Assert.IsType<SurveyFeedbackExportExecution>(await restarted.ReadAsync(key, CancellationToken.None));
            Assert.Equal(cancelled.VersionNo, restored.VersionNo);
            Assert.Equal(cancelled.State, restored.State);
            Assert.Equal(2, restored.AttemptCount);
            Assert.Null(restored.ClaimToken);
            Assert.Null(restored.ClaimExpiresAtUtc);
            Assert.Empty(restored.Artifacts);
            Assert.Equal(SourceDigest, restored.SourceDigest);

            await using var verify = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var request = await verify.Set<SurveyFeedbackExportRequest>().AsNoTracking().SingleAsync(row => row.Id == key.ExportRequestId);
            Assert.Equal(key.RequesterId, request.RequesterId);
            Assert.Equal(SourceDigest, request.SourceDigest);
            Assert.Equal("[\"questionLabel\"]", request.ColumnsJson);
            Assert.Equal(Now.AddMinutes(30), request.ExpiresAtUtc);
            Assert.Equal(5L, await verify.Set<SurveyFeedbackExportRequest>().Where(row => row.Id == key.ExportRequestId)
                .Select(row => EF.Property<long?>(row, "ExecutionVersionNo")).SingleAsync());
        });

    [PostgreSqlFact]
    public Task RenewalWaitingOnTheRequestLockCannotReviveAnExpiredClaim() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(30));
            var clock = new TestClock();
            await using var db = CreateTenantContext(database, key.TenantId);
            var store = new EfFeedbackExportExecutionStore(db, clock);
            var queued = Assert.IsType<SurveyFeedbackExportExecution>(
                await store.TryQueueAsync(key, CancellationToken.None));
            var claimed = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryClaimAsync(
                key, queued.VersionNo, TimeSpan.FromMinutes(2), CancellationToken.None));

            await using var blocker = new NpgsqlConnection(database);
            await blocker.OpenAsync();
            await using var transaction = await blocker.BeginTransactionAsync();
            await using var hold = new NpgsqlCommand("""
                SELECT "Id" FROM survey_feedback_export_requests WHERE "Id" = @id FOR UPDATE
                """, blocker, transaction);
            hold.Parameters.AddWithValue("id", key.ExportRequestId);
            Assert.Equal(key.ExportRequestId, Assert.IsType<Guid>(await hold.ExecuteScalarAsync()));

            var renewal = store.TryRenewAsync(key, claimed.VersionNo, claimed.ClaimToken!.Value,
                TimeSpan.FromMinutes(5), CancellationToken.None);
            var sawWaiter = await AqPublicSurveyHostedPostgreSqlTests.ObservePostgreSqlWaitersAsync(
                database, blocker.ProcessID, renewal, minimumWaiters: 1);
            clock.UtcNow = claimed.ClaimExpiresAtUtc!.Value;
            await transaction.CommitAsync();

            Assert.Null(await renewal);
            Assert.True(sawWaiter);
            var persisted = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(key, CancellationToken.None));
            Assert.Equal(claimed.VersionNo, persisted.VersionNo);
            Assert.Equal(claimed.ClaimExpiresAtUtc, persisted.ClaimExpiresAtUtc);
        });

    [PostgreSqlFact]
    public Task ScopeBoundariesAndExactExpiryRejectInvalidTransitions() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(5));
            var expiredKey = await SeedAsync(database, host, activity, Now);
            var clock = new TestClock();
            await using var db = CreateTenantContext(database, key.TenantId);
            var store = new EfFeedbackExportExecutionStore(db, clock);

            Assert.Null(await store.TryQueueAsync(expiredKey, CancellationToken.None));
            Assert.Null(await store.ReadAsync(expiredKey, CancellationToken.None));
            Assert.Null(await store.TryQueueAsync(key with { RequesterId = Guid.NewGuid() }, CancellationToken.None));
            Assert.Null(await store.TryQueueAsync(key with { TenantId = Guid.NewGuid() }, CancellationToken.None));

            await using var platform = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var platformStore = new EfFeedbackExportExecutionStore(platform, clock);
            Assert.Null(await platformStore.TryQueueAsync(key, CancellationToken.None));
            Assert.Null(await platformStore.ReadAsync(key, CancellationToken.None));

            var queued = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryQueueAsync(key, CancellationToken.None));
            await using var otherDb = CreateTenantContext(database, Guid.NewGuid());
            var other = new EfFeedbackExportExecutionStore(otherDb, clock);
            Assert.Null(await other.ReadAsync(key, CancellationToken.None));
            Assert.Null(await other.TryClaimAsync(key, queued.VersionNo, TimeSpan.FromMinutes(1), CancellationToken.None));

            var claimed = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryClaimAsync(
                key, queued.VersionNo, TimeSpan.FromMinutes(30), CancellationToken.None));
            Assert.Equal(Now.AddMinutes(5), claimed.ClaimExpiresAtUtc);
            Assert.Null(await store.TryReleaseAsync(key, claimed.VersionNo, Guid.NewGuid(), CancellationToken.None));
            Assert.Null(await store.TryExpireAsync(key, claimed.VersionNo, CancellationToken.None));

            clock.UtcNow = Now.AddMinutes(5);
            Assert.Null(await store.TryClaimAsync(key, claimed.VersionNo, TimeSpan.FromMinutes(1), CancellationToken.None));
            Assert.Null(await store.TryRenewAsync(key, claimed.VersionNo, claimed.ClaimToken!.Value,
                TimeSpan.FromMinutes(1), CancellationToken.None));
            var expired = Assert.IsType<SurveyFeedbackExportExecution>(
                await store.TryExpireAsync(key, claimed.VersionNo, CancellationToken.None));
            Assert.Equal(SurveyFeedbackExportExecutionState.Expired, expired.State);
            Assert.Equal(claimed.VersionNo + 1, expired.VersionNo);
            Assert.Null(expired.ClaimToken);
            Assert.Null(await store.TryQueueAsync(key, CancellationToken.None));
        });

    [PostgreSqlFact]
    public Task MigrationPreservesLegacyRequestsAndRefusesToEraseExecutionHistory() =>
        PostgreSqlMigrationTestDatabase.WithTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await PostgreSqlMigrationTestDatabase.MigrateAsync(database);
                FeedbackExportExecutionKey key;
                Guid grantId;
                await using (var host = await AdmissionHost.CreateAsync(database))
                {
                    var (_, activity) = await AqPostgreSqlScenario.SeedEventAsync(database, host);
                    key = await SeedAsync(database, host, activity, Now.AddMinutes(30));
                    await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                    var request = await db.Set<SurveyFeedbackExportRequest>().SingleAsync(row => row.Id == key.ExportRequestId);
                    var grant = SurveyFeedbackExportGrant.Issue(Guid.NewGuid(), request, "synthetic-grant", Now.AddMinutes(5));
                    db.Add(grant);
                    await db.SaveChangesAsync();
                    grantId = grant.Id;
                    Assert.False(db.Database.HasPendingModelChanges());
                }

                await PostgreSqlMigrationTestDatabase.MigrateAsync(database, PreviousMigration);
                Assert.Equal(0L, await PostgreSqlMigrationTestDatabase.ScalarAsync<long>(database, """
                    SELECT count(*) FROM information_schema.columns
                    WHERE table_schema = 'public' AND table_name = 'survey_feedback_export_requests'
                      AND column_name LIKE 'Execution%'
                    """));
                Assert.Equal(SourceDigest, await PostgreSqlMigrationTestDatabase.ScalarAsync<string>(database, """
                    SELECT "SourceDigest" FROM survey_feedback_export_requests WHERE "Id" = @id
                    """, ("id", key.ExportRequestId)));

                await PostgreSqlMigrationTestDatabase.MigrateAsync(database);
                await using var verify = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                Assert.False(verify.Database.HasPendingModelChanges());
                Assert.Empty(await verify.Database.GetPendingMigrationsAsync());
                Assert.Contains(ExecutionMigration, await verify.Database.GetAppliedMigrationsAsync());
                var legacy = await verify.Set<SurveyFeedbackExportRequest>().AsNoTracking().SingleAsync(row => row.Id == key.ExportRequestId);
                Assert.Equal(SourceDigest, legacy.SourceDigest);
                Assert.Equal(key.RequesterId, legacy.RequesterId);
                var grantAfter = await verify.Set<SurveyFeedbackExportGrant>().AsNoTracking().SingleAsync(row => row.Id == grantId);
                Assert.Equal(key.RequesterId, grantAfter.RecipientUserId);
                Assert.Equal(key.ExportRequestId, grantAfter.ExportRequestId);

                var malformed = await Assert.ThrowsAsync<PostgresException>(() =>
                    PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                        UPDATE survey_feedback_export_requests SET "ExecutionState" = 2 WHERE "Id" = @id
                        """, ("id", key.ExportRequestId)));
                Assert.Equal(PostgresErrorCodes.CheckViolation, malformed.SqlState);

                await using var tenantDb = CreateTenantContext(database, key.TenantId);
                var store = new EfFeedbackExportExecutionStore(tenantDb, new TestClock());
                Assert.Null(await store.ReadAsync(key, CancellationToken.None));
                var queued = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryQueueAsync(key, CancellationToken.None));
                var revoked = Assert.IsType<SurveyFeedbackExportExecution>(
                    await store.TryRevokeAsync(key, queued.VersionNo, CancellationToken.None));

                var downgrade = await Assert.ThrowsAsync<PostgresException>(() =>
                    PostgreSqlMigrationTestDatabase.MigrateAsync(database, PreviousMigration));
                Assert.Equal(PostgresErrorCodes.CheckViolation, downgrade.SqlState);
                // EF commits each successful Down separately. Unused completion
                // columns can be removed before the older checkpoint guard
                // refuses; inspect retained data before restoring the new model.
                var retained = await tenantDb.Set<SurveyFeedbackExportRequest>().AsNoTracking()
                    .Where(row => row.Id == key.ExportRequestId)
                    .Select(row => new
                    {
                        Version = EF.Property<long?>(row, "ExecutionVersionNo"),
                        State = EF.Property<int?>(row, "ExecutionState")
                    }).SingleAsync();
                Assert.Equal(revoked.VersionNo, retained.Version);
                Assert.Equal((int)SurveyFeedbackExportExecutionState.Revoked, retained.State);
                Assert.Contains(ExecutionMigration, await verify.Database.GetAppliedMigrationsAsync());
                await PostgreSqlMigrationTestDatabase.MigrateAsync(database);
                Assert.False(verify.Database.HasPendingModelChanges());
                Assert.Empty(await verify.Database.GetPendingMigrationsAsync());
                var current = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(key, CancellationToken.None));
                Assert.Equal(revoked.VersionNo, current.VersionNo);
                Assert.Equal(SurveyFeedbackExportExecutionState.Revoked, current.State);
                Assert.Contains(ExecutionMigration, await verify.Database.GetAppliedMigrationsAsync());
            });

    [PostgreSqlFact]
    public Task ConcurrentArtifactReservationsCommitOneCompleteSetAndRetainRecoveredClaims() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(30));
            var clock = new TestClock();
            await using var firstDb = CreateTenantContext(database, key.TenantId);
            await using var secondDb = CreateTenantContext(database, key.TenantId);
            var execution = new EfFeedbackExportExecutionStore(firstDb, clock);
            var first = new EfFeedbackExportReservationStore(firstDb, clock);
            var second = new EfFeedbackExportReservationStore(secondDb, clock);
            var queued = Assert.IsType<SurveyFeedbackExportExecution>(await execution.TryQueueAsync(key, CancellationToken.None));
            var claimed = Assert.IsType<SurveyFeedbackExportExecution>(await execution.TryClaimAsync(
                key, queued.VersionNo, TimeSpan.FromMinutes(2), CancellationToken.None));
            var claim = claimed.ClaimToken!.Value;
            var left = Manifest(claimed);
            var right = Manifest(claimed);
            Assert.Null(await first.TryReserveAsync(key, claimed.VersionNo, claim, left[..3], CancellationToken.None));
            Assert.Null(await first.TryReserveAsync(key, claimed.VersionNo, claim,
                [left[0] with { ContentLength = 2 * 1024 * 1024 + 1 }, .. left[1..]], CancellationToken.None));
            Assert.Null(await first.TryReserveAsync(key with { RequesterId = Guid.NewGuid() },
                claimed.VersionNo, claim, left, CancellationToken.None));
            Assert.Empty(await first.ReadAsync(key, claim, CancellationToken.None));

            var reserved = Assert.Single((await Task.WhenAll(
                first.TryReserveAsync(key, claimed.VersionNo, claim, left, CancellationToken.None),
                second.TryReserveAsync(key, claimed.VersionNo, claim, right, CancellationToken.None)))
                .OfType<FeedbackExportReservationReceipt>());
            Assert.Equal(claimed.VersionNo + 1, reserved.ExecutionVersionNo);
            Assert.Equal(4, reserved.Artifacts.Count);
            Assert.True(reserved.Artifacts.SequenceEqual(left) || reserved.Artifacts.SequenceEqual(right));
            var checkpoint = Assert.IsType<SurveyFeedbackExportExecution>(await execution.ReadAsync(key, CancellationToken.None));
            Assert.Equal(SurveyFeedbackExportExecutionState.Building, checkpoint.State);
            Assert.Equal(reserved.ExecutionVersionNo, checkpoint.VersionNo);
            Assert.Equal(claim, checkpoint.ClaimToken);
            Assert.Empty(checkpoint.Artifacts);
            Assert.Equal(reserved.Artifacts.ToArray(), (await second.ReadAsync(key, claim, CancellationToken.None)).ToArray());
            Assert.Null(await first.TryReserveAsync(key, checkpoint.VersionNo, claim, left, CancellationToken.None));

            clock.UtcNow = claimed.ClaimExpiresAtUtc!.Value;
            var recovered = Assert.IsType<SurveyFeedbackExportExecution>(await execution.TryClaimAsync(
                key, checkpoint.VersionNo, TimeSpan.FromMinutes(2), CancellationToken.None));
            var recoveredClaim = recovered.ClaimToken!.Value;
            Assert.NotEqual(claim, recoveredClaim);
            Assert.Null(await first.TryReserveAsync(key, recovered.VersionNo, claim, left, CancellationToken.None));
            var nextManifest = Manifest(recovered);
            var next = Assert.IsType<FeedbackExportReservationReceipt>(await second.TryReserveAsync(
                key, recovered.VersionNo, recoveredClaim, nextManifest, CancellationToken.None));

            await using var restartedDb = CreateTenantContext(database, key.TenantId);
            var restarted = new EfFeedbackExportReservationStore(restartedDb, clock);
            Assert.Equal(reserved.Artifacts.ToArray(), (await restarted.ReadAsync(key, claim, CancellationToken.None)).ToArray());
            Assert.Equal(next.Artifacts.ToArray(), (await restarted.ReadAsync(key, recoveredClaim, CancellationToken.None)).ToArray());
            Assert.Empty(await restarted.ReadAsync(key with { RequesterId = Guid.NewGuid() }, claim, CancellationToken.None));
            await using var foreignDb = CreateTenantContext(database, Guid.NewGuid());
            Assert.Empty(await new EfFeedbackExportReservationStore(foreignDb, clock).ReadAsync(key, claim, CancellationToken.None));
            await using var platform = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            Assert.Empty(await new EfFeedbackExportReservationStore(platform, clock).ReadAsync(key, claim, CancellationToken.None));
            Assert.Equal(8, await platform.Set<SurveyFeedbackExportArtifactReservation>()
                .CountAsync(row => row.ExportRequestId == key.ExportRequestId));
        });

    [PostgreSqlFact]
    public Task ClaimExpiryAtReservationFenceRollsBackTheCheckpointAndArtifacts() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            var token = CancellationToken.None;
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(30));
            var clock = new TestClock();
            await using var writer = CreateTenantContext(database, key.TenantId);
            var executions = new EfFeedbackExportExecutionStore(writer, clock);
            var queued = Assert.IsType<SurveyFeedbackExportExecution>(await executions.TryQueueAsync(key, token));
            var claimed = Assert.IsType<SurveyFeedbackExportExecution>(await executions.TryClaimAsync(
                key, queued.VersionNo, TimeSpan.FromMinutes(2), token));
            var claim = claimed.ClaimToken!.Value;

            // The claim is live at admission and expires at the first check after the fence write.
            var expiringClock = new ExpiringReservationClock(Now, claimed.ClaimExpiresAtUtc!.Value);
            var stagedReservations = new List<SurveyFeedbackExportArtifactReservation>();
            writer.ChangeTracker.Tracked += (_, entry) =>
            {
                if (entry.Entry.Entity is SurveyFeedbackExportArtifactReservation reservation)
                    stagedReservations.Add(reservation);
            };
            var reservations = new EfFeedbackExportReservationStore(writer, expiringClock);
            Assert.Null(await reservations.TryReserveAsync(key, claimed.VersionNo, claim, Manifest(claimed), token));
            Assert.Empty(stagedReservations);

            await using var reader = CreateTenantContext(database, key.TenantId);
            var restored = Assert.IsType<SurveyFeedbackExportExecution>(
                await new EfFeedbackExportExecutionStore(reader, clock).ReadAsync(key, token));
            Assert.Equal(claimed.VersionNo, restored.VersionNo);
            Assert.Equal(claim, restored.ClaimToken);
            Assert.Empty(await new EfFeedbackExportReservationStore(reader, clock).ReadAsync(key, claim, token));
        });

    [PostgreSqlFact]
    public Task RecordedArtifactReservationsPreventDestructiveDowngradeAndReadyRequiresCompletion() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(30));
            var clock = new TestClock();
            await using var db = CreateTenantContext(database, key.TenantId);
            var execution = new EfFeedbackExportExecutionStore(db, clock);
            var reservations = new EfFeedbackExportReservationStore(db, clock);
            var queued = Assert.IsType<SurveyFeedbackExportExecution>(await execution.TryQueueAsync(key, CancellationToken.None));
            var claimed = Assert.IsType<SurveyFeedbackExportExecution>(await execution.TryClaimAsync(
                key, queued.VersionNo, TimeSpan.FromMinutes(2), CancellationToken.None));
            var claim = claimed.ClaimToken!.Value;
            var batch = Assert.IsType<FeedbackExportReservationReceipt>(await reservations.TryReserveAsync(
                key, claimed.VersionNo, claim, Manifest(claimed), CancellationToken.None));

            var denied = await Assert.ThrowsAsync<PostgresException>(() =>
                PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                    UPDATE survey_feedback_export_requests SET "ExecutionState" = 2 WHERE "Id" = @id
                    """, ("id", key.ExportRequestId)));
            Assert.Equal(PostgresErrorCodes.CheckViolation, denied.SqlState);

            var cancelled = Assert.IsType<SurveyFeedbackExportExecution>(await execution.TryCancelAsync(
                key, batch.ExecutionVersionNo, CancellationToken.None));
            Assert.Equal(SurveyFeedbackExportExecutionState.Cancelled, cancelled.State);
            var rollback = await Assert.ThrowsAsync<PostgresException>(() =>
                PostgreSqlMigrationTestDatabase.MigrateAsync(database, ExecutionMigration));
            Assert.Equal(PostgresErrorCodes.CheckViolation, rollback.SqlState);
            Assert.Equal(batch.Artifacts.ToArray(), (await reservations.ReadAsync(key, claim, CancellationToken.None)).ToArray());
            Assert.Equal(cancelled.VersionNo, await db.Set<SurveyFeedbackExportRequest>().AsNoTracking()
                .Where(row => row.Id == key.ExportRequestId)
                .Select(row => EF.Property<long?>(row, "ExecutionVersionNo")).SingleAsync());
            await PostgreSqlMigrationTestDatabase.MigrateAsync(database);
            Assert.False(db.Database.HasPendingModelChanges());
            Assert.Empty(await db.Database.GetPendingMigrationsAsync());
            Assert.Equal(cancelled.VersionNo,
                Assert.IsType<SurveyFeedbackExportExecution>(await execution.ReadAsync(key, CancellationToken.None)).VersionNo);
        });

    private static SurveyFeedbackExportArtifactManifest[] Manifest(SurveyFeedbackExportExecution execution) =>
        Enum.GetValues<SurveyFeedbackExportArtifactFormat>().Select(format => new SurveyFeedbackExportArtifactManifest(
            execution.TenantId, execution.ExportRequestId, execution.ClaimToken!.Value, format, Guid.NewGuid(),
            100, new string('B', 64), execution.SourceDigest)).ToArray();

    private static async Task<FeedbackExportExecutionKey> SeedAsync(string database, AdmissionHost host,
        ActivityEvent activity, DateTimeOffset expiry)
    {
        await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
        var presentation = Presentation.Create(activity, "Synthetic export execution", null,
            activity.StartsAt, activity.EndsAt);
        db.Add(presentation);
        await db.SaveChangesAsync();
        var request = SurveyFeedbackExportRequest.Prepare(Guid.NewGuid(), host.Tenant.Id, presentation.Id,
            host.Actor.Id, "aggregate", "[\"questionLabel\"]", SourceDigest, "synthetic-execution-request", expiry);
        db.Add(request);
        await db.SaveChangesAsync();
        return new FeedbackExportExecutionKey(request.TenantId, request.RequesterId, request.Id);
    }

    private static AppDbContext CreateTenantContext(string database, Guid tenantId)
    {
        var current = new CurrentTenantService();
        current.SetTenant(tenantId, "synthetic-export-execution");
        return new AppDbContext(new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(database).Options, current);
    }

    private sealed class ExpiringReservationClock(DateTimeOffset beforeFence, DateTimeOffset expiry) : IClock
    {
        public int Reads { get; private set; }

        public DateTimeOffset UtcNow => ++Reads == 1 ? beforeFence : expiry;
    }

    private sealed class TestClock : IClock
    {
        public DateTimeOffset UtcNow { get; set; } = Now;
    }
}
