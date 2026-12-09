using System.Security.Cryptography;
using System.Text;
using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.SurveyFeedback;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Infrastructure.Files;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Npgsql;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

[Trait("Feature", "AQ")]
[Trait("Category", "PostgreSQLIntegration")]
public sealed class FeedbackExportExecutionStorePostgreSqlTests
{
    private const string PreviousMigration = "20261206112201_AddSurveyWorkspaceAppearances";
    private const string ExecutionMigration = "20261209093500_AddInactiveSurveyFeedbackExportExecution";
    private const string ReservationMigration = "20261209095000_AddInactiveSurveyFeedbackExportArtifactReservations";
    private static readonly DateTimeOffset Now = new(2026, 12, 1, 12, 0, 0, TimeSpan.Zero);
    private static readonly string SourceDigest = new('A', 64);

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
    public Task RecordedArtifactReservationsPreventDestructiveDowngradeAndUnboundReady() =>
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
            // First remove only the empty completion checkpoint. Then test the
            // reservation migration independently and restore the current model
            // before using repositories that require its new column.
            await PostgreSqlMigrationTestDatabase.MigrateAsync(database, ReservationMigration);
            var rollback = await Assert.ThrowsAsync<PostgresException>(() =>
                PostgreSqlMigrationTestDatabase.MigrateAsync(database, ExecutionMigration));
            Assert.Equal(PostgresErrorCodes.CheckViolation, rollback.SqlState);
            Assert.Equal(4L, await PostgreSqlMigrationTestDatabase.ScalarAsync<long>(database, """
                SELECT count(*) FROM survey_feedback_export_artifact_reservations
                WHERE "ExportRequestId" = @id
                """, ("id", key.ExportRequestId)));
            await PostgreSqlMigrationTestDatabase.MigrateAsync(database);
            Assert.Equal(batch.Artifacts.ToArray(), (await reservations.ReadAsync(key, claim, CancellationToken.None)).ToArray());
            Assert.Equal(cancelled.VersionNo,
                Assert.IsType<SurveyFeedbackExportExecution>(await execution.ReadAsync(key, CancellationToken.None)).VersionNo);
        });

    [PostgreSqlFact]
    public Task CompletionRequiresVerifiedProviderBytesAndCommitsOneDurableManifest() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(30));
            var clock = new TestClock();
            using var files = new TemporaryExportStorage();
            var storage = new FeedbackExportArtifactStorage(files.Provider, clock);
            await using var firstDb = CreateTenantContext(database, key.TenantId);
            await using var secondDb = CreateTenantContext(database, key.TenantId);
            Assert.False(firstDb.Database.HasPendingModelChanges());
            var executions = new EfFeedbackExportExecutionStore(firstDb, clock);
            var reservations = new EfFeedbackExportReservationStore(firstDb, clock);
            var authority = new FixtureCompletionAuthority(project, activity);
            var first = new EfFeedbackExportCompletionStore(firstDb, clock, storage, authority);
            var second = new EfFeedbackExportCompletionStore(secondDb, clock, storage, authority);
            var queued = Assert.IsType<SurveyFeedbackExportExecution>(await executions.TryQueueAsync(key, CancellationToken.None));
            var claimed = Assert.IsType<SurveyFeedbackExportExecution>(await executions.TryClaimAsync(
                key, queued.VersionNo, TimeSpan.FromMinutes(2), CancellationToken.None));
            var claim = claimed.ClaimToken!.Value;
            Assert.Null(await first.TryCompleteAsync(key, claimed.VersionNo, claim, CancellationToken.None));

            var batch = SyntheticBatch(claimed);
            var proposed = storage.Reserve(claimed, batch);
            Assert.True(proposed.IsSuccess);
            var reservation = Assert.IsType<FeedbackExportReservationReceipt>(await reservations.TryReserveAsync(
                key, claimed.VersionNo, claim, proposed.Value!, CancellationToken.None));
            var version = reservation.ExecutionVersionNo;

            // Reserving metadata is insufficient. Missing provider bytes must
            // roll back the completion fence rather than consuming a version.
            Assert.Null(await first.TryCompleteAsync(key, version, claim, CancellationToken.None));
            var pending = Assert.IsType<SurveyFeedbackExportExecution>(await executions.ReadAsync(key, CancellationToken.None));
            Assert.Equal(version, pending.VersionNo);
            Assert.Equal(SurveyFeedbackExportExecutionState.Building, pending.State);
            Assert.Null(pending.CompletedClaimToken);
            Assert.Null(await first.TryCompleteAsync(key, version - 1, claim, CancellationToken.None));
            Assert.Null(await first.TryCompleteAsync(key, version, Guid.NewGuid(), CancellationToken.None));
            Assert.Null(await first.TryCompleteAsync(key with { RequesterId = Guid.NewGuid() }, version, claim, CancellationToken.None));

            Assert.True((await storage.StageAsync(pending, batch, reservation.Artifacts, CancellationToken.None)).IsSuccess);
            var manifest = reservation.Artifacts[0];
            var storageKey = $"aq-exports/{manifest.TenantId:N}/{manifest.ExportRequestId:N}/{manifest.ClaimToken:N}/{manifest.ArtifactId:N}." +
                manifest.Format.ToString().ToLowerInvariant();
            var artifact = batch.Artifacts.Single(item => item.Format == manifest.Format);
            var corrupted = artifact.Content.ToArray();
            corrupted[0] ^= 1;
            using (var bad = new MemoryStream(corrupted, writable: false))
                Assert.True((await files.Provider.SaveAsync(storageKey, bad, "text/csv")).IsSuccess);

            Assert.Null(await second.TryCompleteAsync(key, version, claim, CancellationToken.None));
            var afterCorruption = Assert.IsType<SurveyFeedbackExportExecution>(await executions.ReadAsync(key, CancellationToken.None));
            Assert.Equal(version, afterCorruption.VersionNo);
            Assert.Equal(SurveyFeedbackExportExecutionState.Building, afterCorruption.State);
            Assert.Empty(afterCorruption.Artifacts);

            // Restore only the synthetic test fixture bytes, not a production
            // repair policy for corrupted stored objects.
            using (var correct = new MemoryStream(artifact.Content.ToArray(), writable: false))
                Assert.True((await files.Provider.SaveAsync(storageKey, correct, "text/csv")).IsSuccess);
            // A denial after provider readback must roll back the version
            // fence. This fixture guard is only for the persistence boundary;
            // hosted tests separately exercise real requester authority.
            var deniedAuthority = new FixtureCompletionAuthority(project, activity, denyOnCall: 2);
            var deniedCompletion = new EfFeedbackExportCompletionStore(firstDb, clock, storage, deniedAuthority);
            Assert.Null(await deniedCompletion.TryCompleteAsync(key, version, claim, CancellationToken.None));
            Assert.Equal(2, deniedAuthority.Calls);
            Assert.Equal(version, Assert.IsType<SurveyFeedbackExportExecution>(
                await executions.ReadAsync(key, CancellationToken.None)).VersionNo);

            // Force a real PostgreSQL failure on the completion audit. The
            // request and audit must remain atomic, without deleting files.
            await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                ALTER TABLE public.audit_logs ADD CONSTRAINT ck_test_aq_completion_audit
                CHECK ("Action" <> 'SurveyFeedbackExportCompleted')
                """);
            try
            {
                var failure = await Assert.ThrowsAsync<DbUpdateException>(() =>
                    first.TryCompleteAsync(key, version, claim, CancellationToken.None));
                Assert.Equal(PostgresErrorCodes.CheckViolation,
                    Assert.IsType<PostgresException>(failure.InnerException).SqlState);
                var afterFailure = Assert.IsType<SurveyFeedbackExportExecution>(
                    await executions.ReadAsync(key, CancellationToken.None));
                Assert.Equal(version, afterFailure.VersionNo);
                Assert.Equal(SurveyFeedbackExportExecutionState.Building, afterFailure.State);
                Assert.Null(afterFailure.CompletedClaimToken);
                Assert.Equal(0, await firstDb.AuditLogs.CountAsync(row =>
                    row.EntityId == key.ExportRequestId && row.Action == "SurveyFeedbackExportCompleted"));
            }
            finally
            {
                await PostgreSqlMigrationTestDatabase.ExecuteAsync(database,
                    "ALTER TABLE public.audit_logs DROP CONSTRAINT ck_test_aq_completion_audit");
            }

            var ready = Assert.Single((await Task.WhenAll(
                first.TryCompleteAsync(key, version, claim, CancellationToken.None),
                second.TryCompleteAsync(key, version, claim, CancellationToken.None)))
                .OfType<SurveyFeedbackExportExecution>());
            Assert.Equal(SurveyFeedbackExportExecutionState.Ready, ready.State);
            Assert.Equal(version + 1, ready.VersionNo);
            Assert.Equal(claim, ready.CompletedClaimToken);
            Assert.Null(ready.ClaimToken);
            Assert.Null(ready.ClaimExpiresAtUtc);
            Assert.Equal(reservation.Artifacts.ToArray(), ready.Artifacts.ToArray());
            Assert.Null(await first.TryCompleteAsync(key, ready.VersionNo, claim, CancellationToken.None));

            await using var restartedDb = CreateTenantContext(database, key.TenantId);
            var restarted = new EfFeedbackExportExecutionStore(restartedDb, clock);
            var persisted = Assert.IsType<SurveyFeedbackExportExecution>(await restarted.ReadAsync(key, CancellationToken.None));
            Assert.Equal(ready.VersionNo, persisted.VersionNo);
            Assert.Equal(claim, persisted.CompletedClaimToken);
            Assert.Equal(ready.Artifacts.ToArray(), persisted.Artifacts.ToArray());
            var audit = await restartedDb.AuditLogs.AsNoTracking().SingleAsync(row =>
                row.EntityId == key.ExportRequestId && row.Action == "SurveyFeedbackExportCompleted");
            Assert.Equal(key.TenantId, audit.TenantId);
            Assert.Equal(key.RequesterId, audit.ActorUserId);
            Assert.Equal(project.Id, audit.ProjectId);
            Assert.Equal(project.WorkspaceId, audit.WorkspaceId);
            Assert.Equal(ready.LastTransitionAtUtc, audit.CreatedAt);
            Assert.Null(audit.MetadataJson);
            foreach (var item in batch.Artifacts)
            {
                var bytes = await storage.ReadReadyAsync(persisted, item.Format, CancellationToken.None);
                Assert.True(bytes.IsSuccess);
                Assert.Equal(item.Content.ToArray(), bytes.Value);
            }

            var revoked = Assert.IsType<SurveyFeedbackExportExecution>(
                await restarted.TryRevokeAsync(key, persisted.VersionNo, CancellationToken.None));
            Assert.Equal(SurveyFeedbackExportExecutionState.Revoked, revoked.State);
            Assert.Equal(claim, revoked.CompletedClaimToken);
            var afterRevoke = Assert.IsType<SurveyFeedbackExportExecution>(await executions.ReadAsync(key, CancellationToken.None));
            Assert.Equal(revoked.VersionNo, afterRevoke.VersionNo);
            Assert.Equal(ready.Artifacts.ToArray(), afterRevoke.Artifacts.ToArray());
            Assert.False((await storage.ReadReadyAsync(afterRevoke, manifest.Format, CancellationToken.None)).IsSuccess);
            var refused = await Assert.ThrowsAsync<PostgresException>(() =>
                PostgreSqlMigrationTestDatabase.MigrateAsync(database, ReservationMigration));
            Assert.Equal(PostgresErrorCodes.CheckViolation, refused.SqlState);
            Assert.Equal(claim, Assert.IsType<SurveyFeedbackExportExecution>(
                await executions.ReadAsync(key, CancellationToken.None)).CompletedClaimToken);
        });

    [PostgreSqlFact]
    public Task ExpiryDuringProviderReadbackRollsBackCompletionAndFencesOldClaim() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(30));
            var clock = new TestClock();
            using var files = new TemporaryExportStorage();
            await using var db = CreateTenantContext(database, key.TenantId);
            var execution = new EfFeedbackExportExecutionStore(db, clock);
            var reservations = new EfFeedbackExportReservationStore(db, clock);
            var storage = new FeedbackExportArtifactStorage(files.Provider, clock);
            var queued = Assert.IsType<SurveyFeedbackExportExecution>(await execution.TryQueueAsync(key, CancellationToken.None));
            var claimed = Assert.IsType<SurveyFeedbackExportExecution>(await execution.TryClaimAsync(
                key, queued.VersionNo, TimeSpan.FromMinutes(2), CancellationToken.None));
            var claim = claimed.ClaimToken!.Value;
            var batch = SyntheticBatch(claimed);
            var proposed = storage.Reserve(claimed, batch);
            Assert.True(proposed.IsSuccess);
            var reservation = Assert.IsType<FeedbackExportReservationReceipt>(await reservations.TryReserveAsync(
                key, claimed.VersionNo, claim, proposed.Value!, CancellationToken.None));
            var pending = Assert.IsType<SurveyFeedbackExportExecution>(await execution.ReadAsync(key, CancellationToken.None));
            Assert.True((await storage.StageAsync(pending, batch, reservation.Artifacts, CancellationToken.None)).IsSuccess);

            var observing = new ObservedStorage(files.Provider, () => clock.UtcNow = claimed.ClaimExpiresAtUtc!.Value);
            var authority = new FixtureCompletionAuthority(project, activity);
            var completing = new EfFeedbackExportCompletionStore(db, clock,
                new FeedbackExportArtifactStorage(observing, clock), authority);
            Assert.Null(await completing.TryCompleteAsync(key, pending.VersionNo, claim, CancellationToken.None));
            Assert.Equal(1, observing.OpenCount);
            var retained = Assert.IsType<SurveyFeedbackExportExecution>(await execution.ReadAsync(key, CancellationToken.None));
            Assert.Equal(pending.VersionNo, retained.VersionNo);
            Assert.Equal(SurveyFeedbackExportExecutionState.Building, retained.State);
            Assert.Null(retained.CompletedClaimToken);

            var recovered = Assert.IsType<SurveyFeedbackExportExecution>(await execution.TryClaimAsync(
                key, retained.VersionNo, TimeSpan.FromMinutes(2), CancellationToken.None));
            Assert.NotEqual(claim, recovered.ClaimToken);
            var currentCompletion = new EfFeedbackExportCompletionStore(db, clock, storage, authority);
            Assert.Null(await currentCompletion.TryCompleteAsync(key, recovered.VersionNo, claim, CancellationToken.None));
            Assert.Null(await currentCompletion.TryCompleteAsync(key, recovered.VersionNo, recovered.ClaimToken!.Value, CancellationToken.None));
            Assert.Equal(reservation.Artifacts.ToArray(), (await reservations.ReadAsync(key, claim, CancellationToken.None)).ToArray());
        });

    private static RenderedFeedbackExportBatch SyntheticBatch(SurveyFeedbackExportExecution execution)
    {
        var artifacts = Enum.GetValues<SurveyFeedbackExportArtifactFormat>().Select(format =>
        {
            var bytes = Encoding.UTF8.GetBytes("Synthetic storage control: " + format);
            return new RenderedFeedbackExportArtifact(format, bytes, Convert.ToHexString(SHA256.HashData(bytes)));
        }).ToArray();
        return new RenderedFeedbackExportBatch(execution.TenantId, execution.ExportRequestId,
            execution.ClaimToken!.Value, execution.SourceDigest, artifacts);
    }

    private sealed class TemporaryExportStorage : IDisposable
    {
        private readonly DirectoryInfo _root = Directory.CreateTempSubdirectory("coglatas-aq-completion-");
        public IFileStorageService Provider { get; }

        public TemporaryExportStorage()
        {
            Provider = new LocalFileStorageService(Options.Create(new FileStorageOptions { RootPath = _root.FullName }));
        }

        public void Dispose() => _root.Delete(recursive: true);
    }

    private sealed class ObservedStorage(IFileStorageService inner, Action afterOpen) : IFileStorageService
    {
        public int OpenCount { get; private set; }

        public Task<Result> SaveAsync(string storageKey, Stream stream, string contentType,
            CancellationToken cancellationToken = default) =>
            inner.SaveAsync(storageKey, stream, contentType, cancellationToken);

        public async Task<Stream> OpenReadAsync(string storageKey, CancellationToken cancellationToken = default)
        {
            var stream = await inner.OpenReadAsync(storageKey, cancellationToken);
            ++OpenCount;
            afterOpen();
            return stream;
        }

        public Task DeleteAsync(string storageKey, CancellationToken cancellationToken = default) =>
            inner.DeleteAsync(storageKey, cancellationToken);

        public Task<bool> ExistsAsync(string storageKey, CancellationToken cancellationToken = default) =>
            inner.ExistsAsync(storageKey, cancellationToken);

        public Task<string?> CreateSignedReadUrlAsync(string storageKey, TimeSpan expiresIn,
            CancellationToken cancellationToken = default) =>
            throw new InvalidOperationException("Completion must not issue signed URLs.");
    }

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

    // Isolated persistence-fixture authority. This does not stand in for
    // the application authorization checks in hosted export tests.
    private sealed class FixtureCompletionAuthority(Project project, ActivityEvent activity, int? denyOnCall = null)
        : IFeedbackExportCompletionAuthority
    {
        private int _calls;
        public int Calls => _calls;

        public Task<PresentationFeedbackScope?> ResolveCompletionAsync(FeedbackExportExecutionKey key,
            SurveyFeedbackExportExecution execution, CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            var call = Interlocked.Increment(ref _calls);
            if (call == denyOnCall || key.TenantId != execution.TenantId ||
                key.RequesterId != execution.RequesterId || key.ExportRequestId != execution.ExportRequestId)
                return Task.FromResult<PresentationFeedbackScope?>(null);

            return Task.FromResult<PresentationFeedbackScope?>(new PresentationFeedbackScope(
                key.TenantId, execution.PresentationId, activity.Id, project.Id, project.WorkspaceId,
                "Synthetic completion", activity.StartsAt, activity.EndsAt, null, false));
        }
    }

    private sealed class TestClock : IClock
    {
        public DateTimeOffset UtcNow { get; set; } = Now;
    }
}
