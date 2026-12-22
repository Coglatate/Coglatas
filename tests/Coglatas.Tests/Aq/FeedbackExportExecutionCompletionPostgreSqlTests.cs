using System.Security.Cryptography;
using System.Text;
using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Coglatas.Tests.PostgreSql;
using Npgsql;

namespace Coglatas.Tests.Aq;

public sealed partial class FeedbackExportExecutionStorePostgreSqlTests
{
    private const string ReservationMigration = "20261209095000_AddInactiveSurveyFeedbackExportArtifactReservations";

    [PostgreSqlFact]
    public Task VerifiedCompletionRoundTripsAndRetainsArtifactsAfterRevocation() =>
        AssertCompletedTerminalAsync(expire: false);

    [PostgreSqlFact]
    public Task VerifiedCompletionRoundTripsAndRetainsArtifactsAfterExpiry() =>
        AssertCompletedTerminalAsync(expire: true);

    private static async Task AssertCompletedTerminalAsync(bool expire) =>
        await AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(5));
            var clock = new TestClock();
            await using var db = CreateTenantContext(database, key.TenantId);
            IFeedbackExportExecutionStore store = new EfFeedbackExportExecutionStore(db, clock);
            var prepared = await PrepareCompletionAsync(db, key, clock);
            await using var contenderDb = CreateTenantContext(database, key.TenantId);
            var contender = new EfFeedbackExportExecutionStore(contenderDb, clock);
            var ready = Assert.Single((await Task.WhenAll(
                store.TryCompleteAsync(key, prepared.Reserved.ExecutionVersionNo, prepared.Verified.ClaimToken,
                    prepared.Verified, CancellationToken.None),
                contender.TryCompleteAsync(key, prepared.Reserved.ExecutionVersionNo, prepared.Verified.ClaimToken,
                    prepared.Verified, CancellationToken.None))).OfType<SurveyFeedbackExportExecution>());

            Assert.Equal(SurveyFeedbackExportExecutionState.Ready, ready.State);
            Assert.Equal(prepared.Reserved.ExecutionVersionNo + 1, ready.VersionNo);
            Assert.Equal(prepared.Verified.ClaimToken, ready.CompletedClaimToken);
            Assert.Equal(Now, ready.CompletedAtUtc);
            Assert.Null(ready.ClaimToken);
            Assert.Null(ready.ClaimExpiresAtUtc);
            Assert.Equal(prepared.Reserved.Artifacts.ToArray(), ready.Artifacts.ToArray());
            Assert.Null(await store.TryCompleteAsync(key, ready.VersionNo, prepared.Verified.ClaimToken,
                prepared.Verified, CancellationToken.None));

            await using var fresh = CreateTenantContext(database, key.TenantId);
            IFeedbackExportExecutionStore restoredStore = new EfFeedbackExportExecutionStore(fresh, clock);
            var restored = Assert.IsType<SurveyFeedbackExportExecution>(await restoredStore.ReadAsync(key, CancellationToken.None));
            Assert.Equal(ready.Artifacts.ToArray(), restored.Artifacts.ToArray());
            Assert.Equal(ready.CompletedClaimToken, restored.CompletedClaimToken);
            Assert.Equal(ready.CompletedAtUtc, restored.CompletedAtUtc);
            Assert.False(restored.OwnsClaim(prepared.Verified.ClaimToken, Now));
            Assert.Null(await restoredStore.TryClaimAsync(key, restored.VersionNo, TimeSpan.FromMinutes(1), CancellationToken.None));

            clock.UtcNow = expire ? ready.ExpiresAtUtc : Now.AddMinutes(1);
            var terminal = Assert.IsType<SurveyFeedbackExportExecution>(expire
                ? await restoredStore.TryExpireAsync(key, ready.VersionNo, CancellationToken.None)
                : await restoredStore.TryRevokeAsync(key, ready.VersionNo, CancellationToken.None));
            Assert.Equal(expire ? SurveyFeedbackExportExecutionState.Expired : SurveyFeedbackExportExecutionState.Revoked,
                terminal.State);
            var reread = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(key, CancellationToken.None));
            Assert.Equal(terminal.State, reread.State);
            Assert.Equal(ready.CompletedClaimToken, reread.CompletedClaimToken);
            Assert.Equal(ready.CompletedAtUtc, reread.CompletedAtUtc);
            Assert.Equal(ready.Artifacts.ToArray(), reread.Artifacts.ToArray());
            Assert.Null(await store.TryCompleteAsync(key, terminal.VersionNo, prepared.Verified.ClaimToken,
                prepared.Verified, CancellationToken.None));

            var rollback = await Assert.ThrowsAsync<PostgresException>(() =>
                PostgreSqlMigrationTestDatabase.MigrateAsync(database, ReservationMigration));
            Assert.Equal(PostgresErrorCodes.CheckViolation, rollback.SqlState);
            await PostgreSqlMigrationTestDatabase.MigrateAsync(database);
            Assert.Equal(ready.Artifacts.ToArray(),
                Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(key, CancellationToken.None)).Artifacts.ToArray());
        });

    [PostgreSqlFact]
    public async Task CompletionRequiresTheExactReservedSetAndCurrentTenantRequesterVersionAndClaim() =>
        await AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(5));
            var clock = new TestClock();
            await using var db = CreateTenantContext(database, key.TenantId);
            var store = new EfFeedbackExportExecutionStore(db, clock);
            var queued = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryQueueAsync(key, CancellationToken.None));
            var claim = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryClaimAsync(
                key, queued.VersionNo, TimeSpan.FromMinutes(2), CancellationToken.None));
            var storage = new FeedbackExportArtifactStorage(new CompletionStorage(), clock);
            var batch = CompletionBatch(claim);
            var identities = storage.Reserve(claim, batch).Value!;
            var verified = (await storage.StageAsync(claim, batch, identities, CancellationToken.None)).Value!;

            Assert.Null(await store.TryCompleteAsync(key, claim.VersionNo, verified.ClaimToken, verified, CancellationToken.None));
            var incomplete = await Assert.ThrowsAsync<PostgresException>(() =>
                PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                    UPDATE survey_feedback_export_requests SET "ExecutionState" = 2,
                        "ExecutionCompletedClaimToken" = "ExecutionClaimToken", "ExecutionCompletedAtUtc" = @now,
                        "ExecutionClaimToken" = NULL, "ExecutionClaimExpiresAtUtc" = NULL,
                        "ExecutionLastTransitionAtUtc" = @now, "ExecutionVersionNo" = "ExecutionVersionNo" + 1
                    WHERE "Id" = @id
                    """, ("id", key.ExportRequestId), ("now", Now)));
            Assert.Equal(PostgresErrorCodes.CheckViolation, incomplete.SqlState);
            var reservations = new EfFeedbackExportReservationStore(db, clock);
            var reserved = Assert.IsType<FeedbackExportReservationReceipt>(await reservations.TryReserveAsync(
                key, claim.VersionNo, verified.ClaimToken, identities, CancellationToken.None));
            var alternate = storage.Reserve(claim, batch).Value!;
            var alternateProof = (await storage.StageAsync(claim, batch, alternate, CancellationToken.None)).Value!;
            Assert.Null(await store.TryCompleteAsync(key, reserved.ExecutionVersionNo, verified.ClaimToken,
                alternateProof, CancellationToken.None));
            Assert.Null(await store.TryCompleteAsync(key with { RequesterId = Guid.NewGuid() },
                reserved.ExecutionVersionNo, verified.ClaimToken, verified, CancellationToken.None));
            Assert.Null(await store.TryCompleteAsync(key with { TenantId = Guid.NewGuid() },
                reserved.ExecutionVersionNo, verified.ClaimToken, verified, CancellationToken.None));
            Assert.Null(await store.TryCompleteAsync(key, claim.VersionNo, verified.ClaimToken, verified, CancellationToken.None));
            Assert.Null(await store.TryCompleteAsync(key, reserved.ExecutionVersionNo, Guid.NewGuid(), verified, CancellationToken.None));
            await using var platform = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            Assert.Null(await new EfFeedbackExportExecutionStore(platform, clock).TryCompleteAsync(key,
                reserved.ExecutionVersionNo, verified.ClaimToken, verified, CancellationToken.None));
            await using var foreign = CreateTenantContext(database, Guid.NewGuid());
            Assert.Null(await new EfFeedbackExportExecutionStore(foreign, clock).TryCompleteAsync(key,
                reserved.ExecutionVersionNo, verified.ClaimToken, verified, CancellationToken.None));

            Assert.Equal(reserved.ExecutionVersionNo,
                Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(key, CancellationToken.None)).VersionNo);
            Assert.IsType<SurveyFeedbackExportExecution>(await store.TryCompleteAsync(key, reserved.ExecutionVersionNo,
                verified.ClaimToken, verified, CancellationToken.None));
        });

    [PostgreSqlFact]
    public async Task CompletionAndCancellationRaceCommitOneVersionAndNeverLoseReservations() =>
        await AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(5));
            var clock = new TestClock();
            await using var firstDb = CreateTenantContext(database, key.TenantId);
            await using var secondDb = CreateTenantContext(database, key.TenantId);
            var first = new EfFeedbackExportExecutionStore(firstDb, clock);
            var second = new EfFeedbackExportExecutionStore(secondDb, clock);
            var prepared = await PrepareCompletionAsync(firstDb, key, clock);
            var results = await Task.WhenAll(
                first.TryCompleteAsync(key, prepared.Reserved.ExecutionVersionNo, prepared.Verified.ClaimToken,
                    prepared.Verified, CancellationToken.None),
                second.TryCancelAsync(key, prepared.Reserved.ExecutionVersionNo, CancellationToken.None));
            var winner = Assert.Single(results.OfType<SurveyFeedbackExportExecution>());
            Assert.Contains(winner.State, new[] { SurveyFeedbackExportExecutionState.Ready, SurveyFeedbackExportExecutionState.Cancelled });
            var persisted = Assert.IsType<SurveyFeedbackExportExecution>(await first.ReadAsync(key, CancellationToken.None));
            Assert.Equal(winner.State, persisted.State);
            Assert.Equal(prepared.Reserved.ExecutionVersionNo + 1, persisted.VersionNo);
            Assert.Equal(winner.CompletedClaimToken, persisted.CompletedClaimToken);
            Assert.Equal(winner.Artifacts.ToArray(), persisted.Artifacts.ToArray());
            Assert.Equal(prepared.Reserved.Artifacts.ToArray(),
                (await new EfFeedbackExportReservationStore(firstDb, clock).ReadAsync(
                    key, prepared.Verified.ClaimToken, CancellationToken.None)).ToArray());
            Assert.Null(await second.TryCompleteAsync(key, persisted.VersionNo, prepared.Verified.ClaimToken,
                prepared.Verified, CancellationToken.None));
        });

    [PostgreSqlFact]
    public Task CompletionWaitingOnRequestLockCannotCrossTheLeaseDeadline() =>
        AssertCompletionLockDeadlineAsync(requestDeadline: false);

    [PostgreSqlFact]
    public Task CompletionWaitingOnRequestLockCannotCrossTheRequestDeadline() =>
        AssertCompletionLockDeadlineAsync(requestDeadline: true);

    private static async Task AssertCompletionLockDeadlineAsync(bool requestDeadline) =>
        await AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(3));
            var clock = new TestClock();
            await using var db = CreateTenantContext(database, key.TenantId);
            var store = new EfFeedbackExportExecutionStore(db, clock);
            var prepared = await PrepareCompletionAsync(db, key, clock,
                requestDeadline ? TimeSpan.FromMinutes(5) : TimeSpan.FromMinutes(1));
            await using var blocker = new NpgsqlConnection(database);
            await blocker.OpenAsync();
            await using var blockingTransaction = await blocker.BeginTransactionAsync();
            await using (var command = new NpgsqlCommand("""
                SELECT "Id" FROM survey_feedback_export_requests WHERE "Id" = @id FOR UPDATE
                """, blocker, blockingTransaction))
            {
                command.Parameters.AddWithValue("id", key.ExportRequestId);
                await command.ExecuteScalarAsync();
            }
            var completion = store.TryCompleteAsync(key, prepared.Reserved.ExecutionVersionNo,
                prepared.Verified.ClaimToken, prepared.Verified, CancellationToken.None);
            var observed = await AqPublicSurveyHostedPostgreSqlTests.ObservePostgreSqlWaitersAsync(
                database, blocker.ProcessID, completion, minimumWaiters: 1);
            clock.UtcNow = prepared.Claimed.ClaimExpiresAtUtc!.Value;
            await blockingTransaction.CommitAsync();
            Assert.Null(await completion);
            Assert.True(observed);
            var persisted = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(key, CancellationToken.None));
            Assert.Equal(SurveyFeedbackExportExecutionState.Building, persisted.State);
            Assert.Equal(prepared.Reserved.ExecutionVersionNo, persisted.VersionNo);
            Assert.Null(persisted.CompletedClaimToken);
            Assert.Empty(persisted.Artifacts);
        });

    [PostgreSqlFact]
    public async Task OuterRollbackRestoresTheClaimAndAllowsReconciliationWithTheSameVerifiedReservations() =>
        await AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(5));
            var clock = new TestClock();
            await using var db = CreateTenantContext(database, key.TenantId);
            var store = new EfFeedbackExportExecutionStore(db, clock);
            var prepared = await PrepareCompletionAsync(db, key, clock);
            await using (var transaction = await db.Database.BeginTransactionAsync())
            {
                Assert.IsType<SurveyFeedbackExportExecution>(await store.TryCompleteAsync(key,
                    prepared.Reserved.ExecutionVersionNo, prepared.Verified.ClaimToken, prepared.Verified, CancellationToken.None));
                Assert.Equal(SurveyFeedbackExportExecutionState.Ready,
                    Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(key, CancellationToken.None)).State);
                await transaction.RollbackAsync();
            }
            Assert.False(db.ChangeTracker.HasChanges());
            await using var freshDb = CreateTenantContext(database, key.TenantId);
            var fresh = new EfFeedbackExportExecutionStore(freshDb, clock);
            var rolledBack = Assert.IsType<SurveyFeedbackExportExecution>(await fresh.ReadAsync(key, CancellationToken.None));
            Assert.Equal(SurveyFeedbackExportExecutionState.Building, rolledBack.State);
            Assert.Equal(prepared.Reserved.ExecutionVersionNo, rolledBack.VersionNo);
            Assert.Equal(prepared.Verified.ClaimToken, rolledBack.ClaimToken);
            Assert.Null(rolledBack.CompletedAtUtc);
            Assert.Empty(rolledBack.Artifacts);
            Assert.Equal(prepared.Reserved.Artifacts.ToArray(),
                (await new EfFeedbackExportReservationStore(freshDb, clock).ReadAsync(
                    key, prepared.Verified.ClaimToken, CancellationToken.None)).ToArray());
            Assert.IsType<SurveyFeedbackExportExecution>(await fresh.TryCompleteAsync(key,
                rolledBack.VersionNo, prepared.Verified.ClaimToken, prepared.Verified, CancellationToken.None));
        });

    [PostgreSqlFact]
    public async Task RecoveredClaimCannotPublishEarlierVerifiedArtifactsAndKeepsEarlierCleanupIdentity() =>
        await AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(5));
            var clock = new TestClock();
            await using var db = CreateTenantContext(database, key.TenantId);
            var store = new EfFeedbackExportExecutionStore(db, clock);
            var prepared = await PrepareCompletionAsync(db, key, clock, TimeSpan.FromMinutes(1));
            clock.UtcNow = prepared.Claimed.ClaimExpiresAtUtc!.Value;
            var recovered = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryClaimAsync(key,
                prepared.Reserved.ExecutionVersionNo, TimeSpan.FromMinutes(1), CancellationToken.None));
            Assert.Null(await store.TryCompleteAsync(key, recovered.VersionNo, prepared.Verified.ClaimToken,
                prepared.Verified, CancellationToken.None));
            var reservations = new EfFeedbackExportReservationStore(db, clock);
            Assert.Equal(prepared.Reserved.Artifacts.ToArray(),
                (await reservations.ReadAsync(key, prepared.Verified.ClaimToken, CancellationToken.None)).ToArray());
            var storage = new FeedbackExportArtifactStorage(new CompletionStorage(), clock);
            var batch = CompletionBatch(recovered);
            var identities = storage.Reserve(recovered, batch).Value!;
            var receipt = Assert.IsType<FeedbackExportReservationReceipt>(await reservations.TryReserveAsync(key,
                recovered.VersionNo, recovered.ClaimToken!.Value, identities, CancellationToken.None));
            var verified = (await storage.StageAsync(recovered, batch, identities, CancellationToken.None)).Value!;
            var ready = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryCompleteAsync(key,
                receipt.ExecutionVersionNo, verified.ClaimToken, verified, CancellationToken.None));
            Assert.Equal(recovered.ClaimToken, ready.CompletedClaimToken);
            Assert.Equal(identities.ToArray(), ready.Artifacts.ToArray());
            Assert.DoesNotContain(ready.Artifacts, item => item.ClaimToken == prepared.Verified.ClaimToken);
            // The completion guard does not retain a different, abandoned claim's
            // reservation rows forever. Byte cleanup remains a separate workflow.
            await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                DELETE FROM survey_feedback_export_artifact_reservations
                WHERE "ExportRequestId" = @id AND "ClaimToken" = @claim
                """, ("id", key.ExportRequestId), ("claim", prepared.Verified.ClaimToken));
            Assert.Empty(await reservations.ReadAsync(key, prepared.Verified.ClaimToken, CancellationToken.None));
            Assert.Equal(ready.Artifacts.ToArray(),
                Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(key, CancellationToken.None)).Artifacts.ToArray());
        });

    [PostgreSqlFact]
    public async Task DatabasePreservesCompletedMetadataAndItsReservedArtifacts() =>
        await AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(5));
            var clock = new TestClock();
            await using var db = CreateTenantContext(database, key.TenantId);
            var prepared = await PrepareCompletionAsync(db, key, clock);
            var store = new EfFeedbackExportExecutionStore(db, clock);
            var ready = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryCompleteAsync(key,
                prepared.Reserved.ExecutionVersionNo, prepared.Verified.ClaimToken, prepared.Verified, CancellationToken.None));
            foreach (var sql in new[]
            {
                "UPDATE survey_feedback_export_requests SET \"ExecutionCompletedClaimToken\" = gen_random_uuid() WHERE \"Id\" = @id",
                "UPDATE survey_feedback_export_requests SET \"ExecutionCompletedAtUtc\" = \"ExecutionCompletedAtUtc\" - interval '1 second' WHERE \"Id\" = @id",
                "UPDATE survey_feedback_export_requests SET \"ExecutionAttemptCount\" = \"ExecutionAttemptCount\" + 1 WHERE \"Id\" = @id",
                "UPDATE survey_feedback_export_requests SET \"ExecutionVersionNo\" = \"ExecutionVersionNo\" + 1 WHERE \"Id\" = @id",
                "UPDATE survey_feedback_export_requests SET \"SourceDigest\" = repeat('F', 64) WHERE \"Id\" = @id",
                "UPDATE survey_feedback_export_artifact_reservations SET \"ContentSha256\" = repeat('F', 64) WHERE \"ExportRequestId\" = @id",
                "DELETE FROM survey_feedback_export_artifact_reservations WHERE \"ExportRequestId\" = @id"
            })
            {
                var denied = await Assert.ThrowsAsync<PostgresException>(() =>
                    PostgreSqlMigrationTestDatabase.ExecuteAsync(database, sql, ("id", key.ExportRequestId)));
                Assert.Equal(PostgresErrorCodes.CheckViolation, denied.SqlState);
            }
            var restored = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(key, CancellationToken.None));
            Assert.Equal(ready.CompletedClaimToken, restored.CompletedClaimToken);
            Assert.Equal(ready.CompletedAtUtc, restored.CompletedAtUtc);
            Assert.Equal(ready.Artifacts.ToArray(), restored.Artifacts.ToArray());
        });

    private static async Task<PreparedCompletion> PrepareCompletionAsync(AppDbContext db,
        FeedbackExportExecutionKey key, TestClock clock, TimeSpan? lease = null, IFileStorageService? files = null)
    {
        var store = new EfFeedbackExportExecutionStore(db, clock);
        var queued = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryQueueAsync(key, CancellationToken.None));
        var claim = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryClaimAsync(key, queued.VersionNo,
            lease ?? TimeSpan.FromMinutes(2), CancellationToken.None));
        var batch = CompletionBatch(claim);
        var storage = new FeedbackExportArtifactStorage(files ?? new CompletionStorage(), clock);
        var reserved = storage.Reserve(claim, batch);
        Assert.True(reserved.IsSuccess);
        var receipt = Assert.IsType<FeedbackExportReservationReceipt>(await new EfFeedbackExportReservationStore(db, clock)
            .TryReserveAsync(key, claim.VersionNo, claim.ClaimToken!.Value, reserved.Value!, CancellationToken.None));
        var staged = await storage.StageAsync(claim, batch, receipt.Artifacts, CancellationToken.None);
        Assert.True(staged.IsSuccess);
        return new PreparedCompletion(claim, receipt, staged.Value!);
    }

    private static RenderedFeedbackExportBatch CompletionBatch(SurveyFeedbackExportExecution execution) =>
        new(execution.TenantId, execution.ExportRequestId, execution.ClaimToken!.Value, execution.SourceDigest,
            Enum.GetValues<SurveyFeedbackExportArtifactFormat>().Select(format =>
            {
                var bytes = Encoding.UTF8.GetBytes("Synthetic completion artifact: " + format);
                return new RenderedFeedbackExportArtifact(format, bytes, Convert.ToHexString(SHA256.HashData(bytes)));
            }).ToArray());

    private sealed record PreparedCompletion(SurveyFeedbackExportExecution Claimed,
        FeedbackExportReservationReceipt Reserved, VerifiedFeedbackExportArtifacts Verified);

    private sealed class CompletionStorage : IFileStorageService
    {
        private readonly Dictionary<string, byte[]> _files = new(StringComparer.Ordinal);

        public async Task<Result> SaveAsync(string storageKey, Stream stream, string contentType,
            CancellationToken cancellationToken = default)
        {
            using var output = new MemoryStream();
            await stream.CopyToAsync(output, cancellationToken);
            _files[storageKey] = output.ToArray();
            return Result.Success();
        }

        public Func<byte[], byte[]>? TransformRead { get; set; }

        public Task<Stream> OpenReadAsync(string storageKey, CancellationToken cancellationToken = default)
        {
            var bytes = _files[storageKey];
            return Task.FromResult<Stream>(new MemoryStream(TransformRead?.Invoke(bytes) ?? bytes, writable: false));
        }

        public Task<bool> ExistsAsync(string storageKey, CancellationToken cancellationToken = default) =>
            Task.FromResult(_files.ContainsKey(storageKey));

        public Task DeleteAsync(string storageKey, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException("Completion never deletes reserved artifacts.");

        public Task<string?> CreateSignedReadUrlAsync(string storageKey, TimeSpan expiresIn,
            CancellationToken cancellationToken = default) =>
            throw new NotSupportedException("Completion does not grant delivery authority.");
    }
}
