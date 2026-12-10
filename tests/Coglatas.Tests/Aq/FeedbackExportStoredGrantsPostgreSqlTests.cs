using System.Data.Common;
using Coglatas.Application.Common;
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
    private const string StoredGrantKey = "stored-export-grant";
    private const string StoredGrantAction = IFeedbackExportStoredGrantBoundary.IssuanceAuditAction;
    private const string StoredGrantOperation = "survey.feedback.stored.grant";

    [PostgreSqlFact]
    public Task StoredGrantConcurrentIssuanceAndFreshReplayPersistOneOriginalReceipt() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(30));
            var otherKey = await SeedAsync(database, host, activity, Now.AddMinutes(30));
            var clock = new TestClock();
            await using var firstDb = GrantContext(database, key.TenantId, out var firstTenant, out var firstOptions);
            await using var secondDb = GrantContext(database, key.TenantId, out var secondTenant, out var secondOptions);
            var ready = await CompleteForGrantAsync(firstDb, key, clock);
            var other = await CompleteForGrantAsync(firstDb, otherKey, clock);
            var source = new GrantSource(firstDb, CancellationScope(ready, project, activity), key);
            var secondSource = new GrantSource(secondDb, CancellationScope(ready, project, activity), key);
            var first = CreateGrantIssuer(firstDb, firstOptions, firstTenant, key, clock, source);
            var second = CreateGrantIssuer(secondDb, secondOptions, secondTenant, key, clock, secondSource);

            var attempts = await Task.WhenAll(
                first.IssueAsync(key, StoredGrantKey, "original-a", CancellationToken.None),
                second.IssueAsync(key, StoredGrantKey, "original-b", CancellationToken.None));
            Assert.All(attempts, result => Assert.True(result.IsSuccess));
            var receipt = attempts[0].Value!;
            Assert.Equal(receipt, attempts[1].Value);
            Assert.Contains(receipt.RequestId, new[] { "original-a", "original-b" });
            Assert.Equal(Now.AddMinutes(5), receipt.Data.ExpiresAt);

            await using var fresh = GrantContext(database, key.TenantId, out var tenant, out var options);
            var freshSource = new GrantSource(fresh, CancellationScope(ready, project, activity), key);
            var replay = CreateGrantIssuer(fresh, options, tenant, key, clock, freshSource);
            Assert.Equal(receipt, (await replay.IssueAsync(key, StoredGrantKey, "different-receipt", CancellationToken.None)).Value);
            var recorded = fresh.Set<SurveyFeedbackExportStoredGrant>().AsNoTracking()
                .Where(row => row.Id == receipt.Data.GrantId);
            var persisted = await recorded.SingleAsync();
            Assert.Equal(key.TenantId, persisted.TenantId);
            Assert.Equal(key.RequesterId, persisted.RequesterId);
            Assert.Equal(key.ExportRequestId, persisted.ExportRequestId);
            Assert.Equal(ready.CompletedClaimToken, persisted.CompletedClaimToken);
            Assert.Equal(ready.SourceDigest, persisted.SourceDigest);
            Assert.Equal(receipt.Data.ExpiresAt, persisted.ExpiresAtUtc);
            Assert.Equal(64, persisted.ManifestDigest.Length);

            async Task AssertReplayDeniedAsync() => Assert.False(
                (await replay.IssueAsync(key, StoredGrantKey, "mismatched-completion", CancellationToken.None)).IsSuccess);

            Assert.Equal(1, await recorded.ExecuteUpdateAsync(update =>
                update.SetProperty(row => row.CompletedClaimToken, Guid.NewGuid())));
            await AssertReplayDeniedAsync();
            Assert.Equal(1, await recorded.ExecuteUpdateAsync(update =>
                update.SetProperty(row => row.CompletedClaimToken, persisted.CompletedClaimToken)
                    .SetProperty(row => row.SourceDigest, new string('E', 64))));
            await AssertReplayDeniedAsync();
            Assert.Equal(1, await recorded.ExecuteUpdateAsync(update =>
                update.SetProperty(row => row.SourceDigest, persisted.SourceDigest)
                    .SetProperty(row => row.ManifestDigest, new string('F', 64))));
            await AssertReplayDeniedAsync();
            Assert.Equal(1, await recorded.ExecuteUpdateAsync(update =>
                update.SetProperty(row => row.ManifestDigest, persisted.ManifestDigest)));

            Assert.False((await replay.IssueAsync(key with { RequesterId = host.Recipient.Id }, StoredGrantKey,
                "foreign-requester", CancellationToken.None)).IsSuccess);
            Assert.False((await replay.IssueAsync(key with { TenantId = Guid.NewGuid() }, StoredGrantKey,
                "foreign-tenant", CancellationToken.None)).IsSuccess);

            freshSource.Scope = CancellationScope(other, project, activity);
            freshSource.Key = otherKey;
            Assert.Equal("IdempotencyConflict",
                (await replay.IssueAsync(otherKey, StoredGrantKey, "other-intent", CancellationToken.None)).ErrorDetail?.Code);

            clock.UtcNow = receipt.Data.ExpiresAt;
            freshSource.Scope = CancellationScope(ready, project, activity);
            freshSource.Key = key;
            Assert.False((await replay.IssueAsync(key, StoredGrantKey, "expired-grant", CancellationToken.None)).IsSuccess);
            Assert.Equal(1, await fresh.Set<SurveyFeedbackExportStoredGrant>().CountAsync());
            Assert.Equal(1, await fresh.IdempotencyRecords.CountAsync(row => row.Operation == StoredGrantOperation));
            var auditLog = Assert.Single(await fresh.AuditLogs.Where(row => row.Action == StoredGrantAction).ToArrayAsync());
            Assert.Equal(receipt.Data.GrantId, auditLog.EntityId);
            Assert.Equal(key.RequesterId, auditLog.ActorUserId);
            Assert.Equal(project.Id, auditLog.ProjectId);

            var foreignRequester = await Assert.ThrowsAsync<PostgresException>(() =>
                PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                    INSERT INTO survey_feedback_export_stored_grants
                        ("Id", "TenantId", "RequesterId", "ExportRequestId", "CompletedClaimToken",
                         "SourceDigest", "ManifestDigest", "ExpiresAtUtc", "ReceiptRequestId")
                    SELECT @newId, "TenantId", @foreignRequester, "ExportRequestId", "CompletedClaimToken",
                           "SourceDigest", "ManifestDigest", "ExpiresAtUtc", "ReceiptRequestId"
                    FROM survey_feedback_export_stored_grants WHERE "Id" = @grantId
                    """, ("newId", Guid.NewGuid()), ("foreignRequester", host.Recipient.Id), ("grantId", persisted.Id)));
            Assert.Equal(PostgresErrorCodes.ForeignKeyViolation, foreignRequester.SqlState);

            Assert.False(fresh.Database.HasPendingModelChanges());
            var downgrade = await Assert.ThrowsAsync<PostgresException>(() =>
                PostgreSqlMigrationTestDatabase.MigrateAsync(database, "20261210090000_AddInactiveSurveyFeedbackExportCompletion"));
            Assert.Equal(PostgresErrorCodes.CheckViolation, downgrade.SqlState);
            Assert.Equal(persisted.Id, (await recorded.SingleAsync()).Id);
        });

    [PostgreSqlFact]
    public Task StoredGrantRejectsLegacyAndEveryNonReadyState() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var clock = new TestClock();
            foreach (var state in Enum.GetValues<SurveyFeedbackExportExecutionState>()
                .Where(state => state != SurveyFeedbackExportExecutionState.Ready)
                .Select(state => (SurveyFeedbackExportExecutionState?)state).Append(null))
            {
                clock.UtcNow = Now;
                var key = await SeedAsync(database, host, activity, Now.AddMinutes(1));
                await using var db = GrantContext(database, key.TenantId, out var tenant, out var options);
                var store = new EfFeedbackExportExecutionStore(db, clock);
                var request = await db.Set<SurveyFeedbackExportRequest>().AsNoTracking().SingleAsync(row => row.Id == key.ExportRequestId);
                var scope = CancellationScope(SurveyFeedbackExportExecution.Queue(request, Now), project, activity);
                if (state is null)
                {
                    var legacy = SurveyFeedbackExportGrant.Issue(Guid.NewGuid(), request, "legacy-grant", Now.AddSeconds(30));
                    db.Add(legacy);
                    await db.SaveChangesAsync();
                    Assert.False(await db.Set<SurveyFeedbackExportStoredGrant>().AnyAsync(row => row.Id == legacy.Id));
                }
                else
                {
                    var queued = (await store.TryQueueAsync(key, CancellationToken.None))!;
                    if (state is SurveyFeedbackExportExecutionState.Building or SurveyFeedbackExportExecutionState.Failed)
                    {
                        var claim = (await store.TryClaimAsync(key, queued.VersionNo, TimeSpan.FromSeconds(30), CancellationToken.None))!;
                        if (state == SurveyFeedbackExportExecutionState.Failed)
                            Assert.NotNull(await store.TryFailAsync(key, claim.VersionNo, claim.ClaimToken!.Value, CancellationToken.None));
                    }
                    else if (state == SurveyFeedbackExportExecutionState.Cancelled)
                        Assert.NotNull(await store.TryCancelAsync(key, queued.VersionNo, CancellationToken.None));
                    else if (state == SurveyFeedbackExportExecutionState.Revoked)
                        Assert.NotNull(await store.TryRevokeAsync(key, queued.VersionNo, CancellationToken.None));
                    else if (state == SurveyFeedbackExportExecutionState.Expired)
                    {
                        clock.UtcNow = request.ExpiresAtUtc;
                        Assert.NotNull(await store.TryExpireAsync(key, queued.VersionNo, CancellationToken.None));
                    }
                    Assert.Equal(state, (await store.ReadAsync(key, CancellationToken.None))!.State);
                }

                var issuer = CreateGrantIssuer(db, options, tenant, key, clock, new GrantSource(db, scope, key));
                Assert.False((await issuer.IssueAsync(key, StoredGrantKey, "rejected", CancellationToken.None)).IsSuccess);
            }
            await using var inspection = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            Assert.Empty(await inspection.Set<SurveyFeedbackExportStoredGrant>().ToArrayAsync());
            Assert.Empty(await inspection.IdempotencyRecords.Where(row => row.Operation == StoredGrantOperation).ToArrayAsync());
            Assert.Empty(await inspection.AuditLogs.Where(row => row.Action == StoredGrantAction).ToArrayAsync());
        });

    [PostgreSqlFact]
    public Task StoredGrantRejectsAnIncompletePersistedReadyManifest() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(5));
            var clock = new TestClock();
            await using var db = GrantContext(database, key.TenantId, out var tenant, out var options);
            var ready = await CompleteForGrantAsync(db, key, clock);
            var scope = CancellationScope(ready, project, activity);
            var issuer = CreateGrantIssuer(db, options, tenant, key, clock, new GrantSource(db, scope, key));

            // Simulate historic damage inside the disposable test database.
            // Restore the production guard before running the application path.
            await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                ALTER TABLE survey_feedback_export_artifact_reservations
                    DISABLE TRIGGER trg_aq_completed_export_reservation;
                DELETE FROM survey_feedback_export_artifact_reservations
                    WHERE "ExportRequestId" = @id AND "Format" = 0;
                ALTER TABLE survey_feedback_export_artifact_reservations
                    ENABLE TRIGGER trg_aq_completed_export_reservation;
                """, ("id", key.ExportRequestId));

            Assert.Equal("NotFound",
                (await issuer.IssueAsync(key, StoredGrantKey, "corrupt-manifest", CancellationToken.None)).ErrorDetail?.Code);
            Assert.Empty(await db.Set<SurveyFeedbackExportStoredGrant>().ToArrayAsync());
            Assert.Empty(await db.IdempotencyRecords.Where(row => row.Operation == StoredGrantOperation).ToArrayAsync());
            Assert.Empty(await db.AuditLogs.Where(row => row.Action == StoredGrantAction).ToArrayAsync());
        });

    [PostgreSqlFact]
    public Task StoredGrantRollsBackAfterDeferredAuditFailureAndReconcilesLostCommit() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(2));
            var clock = new TestClock();
            await using var db = GrantContext(database, key.TenantId, out var tenant, out var options);
            var ready = await CompleteForGrantAsync(db, key, clock);
            var scope = CancellationScope(ready, project, activity);
            var issuer = CreateGrantIssuer(db, options, tenant, key, clock, new GrantSource(db, scope, key));

            await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                CREATE FUNCTION test_stored_grant_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN
                    RAISE EXCEPTION 'Synthetic stored grant audit failure' USING ERRCODE = '23514';
                END;
                $$;
                CREATE CONSTRAINT TRIGGER test_stored_grant_audit_failure
                AFTER INSERT ON audit_logs DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
                WHEN (NEW."Action" = 'SurveyFeedbackStoredExportGrantIssued')
                EXECUTE FUNCTION test_stored_grant_audit_failure();
                """);
            var rejected = await Assert.ThrowsAsync<PostgresException>(() =>
                issuer.IssueAsync(key, StoredGrantKey, "attempt-one", CancellationToken.None));
            Assert.Equal(PostgresErrorCodes.CheckViolation, rejected.SqlState);
            Assert.Empty(await db.Set<SurveyFeedbackExportStoredGrant>().ToArrayAsync());
            Assert.Empty(await db.IdempotencyRecords.Where(row => row.Operation == StoredGrantOperation).ToArrayAsync());
            Assert.Empty(await db.AuditLogs.Where(row => row.Action == StoredGrantAction).ToArrayAsync());
            await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, "DROP TRIGGER test_stored_grant_audit_failure ON audit_logs");

            var fault = new LostStoredGrantCommitAcknowledgement();
            await using var faulted = GrantContext(database, key.TenantId, out var faultedTenant, out var faultedOptions, fault);
            var intermittent = CreateGrantIssuer(faulted, faultedOptions, faultedTenant, key, clock, new GrantSource(faulted, scope, key));
            var recovered = (await intermittent.IssueAsync(key, StoredGrantKey, "attempt-two", CancellationToken.None)).Value;
            Assert.True(fault.FaultInjected);
            Assert.NotNull(recovered);
            Assert.Equal("attempt-two", recovered.RequestId);
            Assert.Equal(ready.ExpiresAtUtc, recovered.Data.ExpiresAt);
            Assert.Equal(recovered, (await issuer.IssueAsync(key, StoredGrantKey, "retry-after-ack", CancellationToken.None)).Value);
            Assert.Equal(1, await db.Set<SurveyFeedbackExportStoredGrant>().CountAsync());
            Assert.Equal(1, await db.IdempotencyRecords.CountAsync(row => row.Operation == StoredGrantOperation));
            Assert.Equal(1, await db.AuditLogs.CountAsync(row => row.Action == StoredGrantAction));
        });

    [PostgreSqlFact]
    public Task StoredGrantResamplesExpiryAfterRequestLockWait() =>
        AssertStoredGrantLockWaitAsync(revoke: false);

    [PostgreSqlFact]
    public Task StoredGrantResamplesRevocationAfterRequestLockWait() =>
        AssertStoredGrantLockWaitAsync(revoke: true);

    private static Task AssertStoredGrantLockWaitAsync(bool revoke) =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(1));
            var clock = new TestClock();
            await using var writer = CreateTenantContext(database, key.TenantId);
            var ready = await CompleteForGrantAsync(writer, key, clock);
            var waitsForLock = new StoredGrantRequestLockObserver();
            await using var db = GrantContext(database, key.TenantId, out var tenant, out var options, waitsForLock);
            var issuer = CreateGrantIssuer(db, options, tenant, key, clock,
                new GrantSource(db, CancellationScope(ready, project, activity), key));

            await using var held = await writer.Database.BeginTransactionAsync();
            var store = new EfFeedbackExportExecutionStore(writer, clock);
            if (revoke)
                Assert.NotNull(await store.TryRevokeAsync(key, ready.VersionNo, CancellationToken.None));
            else
                await writer.Database.ExecuteSqlInterpolatedAsync(
                    $"""SELECT 1 FROM survey_feedback_export_requests WHERE "Id" = {key.ExportRequestId} FOR UPDATE""");

            var attempt = issuer.IssueAsync(key, StoredGrantKey, "after-lock", CancellationToken.None);
            await waitsForLock.Waiting.Task.WaitAsync(TimeSpan.FromSeconds(30));
            if (!revoke)
                clock.UtcNow = ready.ExpiresAtUtc;
            await held.CommitAsync();

            Assert.False((await attempt).IsSuccess);
            Assert.Empty(await db.Set<SurveyFeedbackExportStoredGrant>().ToArrayAsync());
            Assert.Empty(await db.IdempotencyRecords.Where(row => row.Operation == StoredGrantOperation).ToArrayAsync());
            Assert.Empty(await db.AuditLogs.Where(row => row.Action == StoredGrantAction).ToArrayAsync());
        });

    private static async Task<SurveyFeedbackExportExecution> CompleteForGrantAsync(AppDbContext db,
        FeedbackExportExecutionKey key, TestClock clock)
    {
        var prepared = await PrepareCompletionAsync(db, key, clock);
        return Assert.IsType<SurveyFeedbackExportExecution>(
            await new EfFeedbackExportExecutionStore(db, clock).TryCompleteAsync(key, prepared.Reserved.ExecutionVersionNo,
                prepared.Verified.ClaimToken, prepared.Verified, CancellationToken.None));
    }

    private static AppDbContext GrantContext(string database, Guid tenantId, out CurrentTenantService tenant,
        out DbContextOptions<AppDbContext> options, IInterceptor? interceptor = null)
    {
        tenant = new CurrentTenantService();
        tenant.SetTenant(tenantId, "synthetic-stored-grant");
        var builder = new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(database);
        if (interceptor is not null)
            builder.AddInterceptors(interceptor);
        options = builder.Options;
        return new AppDbContext(options, tenant);
    }

    private static FeedbackExportStoredGrantIssuer CreateGrantIssuer(AppDbContext db, DbContextOptions<AppDbContext> options,
        CurrentTenantService tenant, FeedbackExportExecutionKey key, IClock clock, IFeedbackExportWorkSource source)
    {
        var actor = new CancellationUser(key.RequesterId);
        return new(new EfFeedbackExportStoredGrantBoundary(db, options, tenant, actor, clock, source,
            new DbAuditLogger(db, clock, actor, tenant)));
    }

    private sealed class GrantSource(AppDbContext db, PresentationFeedbackScope scope,
        FeedbackExportExecutionKey key) : IFeedbackExportWorkSource
    {
        public PresentationFeedbackScope Scope { get; set; } = scope;
        public FeedbackExportExecutionKey Key { get; set; } = key;

        public async Task<Result<FeedbackExportWorkInput>> ReadAsync(FeedbackExportExecutionKey requested,
            CancellationToken token)
        {
            if (requested != Key)
                return Result<FeedbackExportWorkInput>.Failure(new ApplicationErrorDetail("NotFound", "Synthetic denial."));
            var request = await db.Set<SurveyFeedbackExportRequest>().AsNoTracking()
                .SingleAsync(row => row.Id == requested.ExportRequestId, token);
            return Result<FeedbackExportWorkInput>.Success(new(request, Scope, null!, null!));
        }
    }

    private sealed class LostStoredGrantCommitAcknowledgement : DbTransactionInterceptor
    {
        public bool FaultInjected { get; private set; }

        public override Task TransactionCommittedAsync(DbTransaction transaction, TransactionEndEventData eventData,
            CancellationToken cancellationToken = default)
        {
            FaultInjected = true;
            throw new IOException("Synthetic failure after native grant commit.");
        }
    }

    private sealed class StoredGrantRequestLockObserver : DbCommandInterceptor
    {
        public TaskCompletionSource Waiting { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command,
            CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            if (command.CommandText.Contains("FOR UPDATE", StringComparison.Ordinal))
                Waiting.TrySetResult();
            return base.ReaderExecutingAsync(command, eventData, result, cancellationToken);
        }
    }
}
