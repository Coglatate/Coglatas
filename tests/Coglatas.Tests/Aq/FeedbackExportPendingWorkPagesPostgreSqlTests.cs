using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Coglatas.Tests.PostgreSql;

namespace Coglatas.Tests.Aq;

public sealed partial class FeedbackExportExecutionStorePostgreSqlTests
{
    [PostgreSqlFact]
    public Task PendingWorkPagesAdvancePastUnprocessedAndRetiredCandidatesWithoutChangingEligibility() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            var early = await SeedAsync(database, host, activity, Now.AddMinutes(3));
            var tiedA = await SeedAsync(database, host, activity, Now.AddMinutes(6));
            var tiedB = await SeedAsync(database, host, activity, Now.AddMinutes(6));
            var recovered = await SeedAsync(database, host, activity, Now.AddMinutes(7));
            var live = await SeedAsync(database, host, activity, Now.AddMinutes(8));
            var exhausted = await SeedAsync(database, host, activity, Now.AddMinutes(9));
            var expired = await SeedAsync(database, host, activity, Now.AddMinutes(2));
            var legacy = await SeedAsync(database, host, activity, Now.AddMinutes(10));
            var late = await SeedAsync(database, host, activity, Now.AddMinutes(4));
            var future = await SeedAsync(database, host, activity, Now.AddMinutes(5));
            var token = CancellationToken.None;
            var clock = new TestClock();
            var tenant = early.TenantId;
            var requester = early.RequesterId;
            await using var writer = CreateTenantContext(database, tenant);
            await using var reader = CreateTenantContext(database, tenant);
            var store = new EfFeedbackExportExecutionStore(writer, clock);
            var pending = new EfFeedbackExportPendingWork(reader, clock);
            var queued = new Dictionary<FeedbackExportExecutionKey, SurveyFeedbackExportExecution>();

            foreach (var key in new[] { early, tiedA, tiedB, recovered, live, exhausted, expired })
                queued.Add(key, Assert.IsType<SurveyFeedbackExportExecution>(await store.TryQueueAsync(key, token)));

            var recoverable = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryClaimAsync(
                recovered, queued[recovered].VersionNo, TimeSpan.FromMinutes(2), token));
            var active = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryClaimAsync(
                live, queued[live].VersionNo, TimeSpan.FromMinutes(5), token));
            var first = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryClaimAsync(
                exhausted, queued[exhausted].VersionNo, TimeSpan.FromMinutes(1), token));
            var released = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryReleaseAsync(
                exhausted, first.VersionNo, first.ClaimToken!.Value, token));
            var second = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryClaimAsync(
                exhausted, released.VersionNo, TimeSpan.FromMinutes(1), token));
            Assert.NotNull(await store.TryReleaseAsync(exhausted, second.VersionNo, second.ClaimToken!.Value, token));

            clock.UtcNow = Now.AddMinutes(3);
            Assert.NotNull(await store.TryQueueAsync(future, token));
            clock.UtcNow = Now.AddMinutes(2);
            var ties = new[] { tiedA, tiedB }.OrderBy(key => key.ExportRequestId).ToArray();
            var expected = new[] { early, ties[0], ties[1], recovered };
            Task<IReadOnlyList<FeedbackExportPendingWorkPosition>> PageAsync(
                FeedbackExportPendingWorkPosition? after = null, int limit = 100, int attempts = 2) =>
                pending.ListPageAsync(tenant, requester, attempts, after, limit, token);

            Assert.Equal(expected, (await pending.ListAsync(tenant, requester, 2, 100, token)).ToArray());
            var firstPage = await PageAsync(limit: 2);
            Assert.Equal(expected.Take(2).ToArray(), firstPage.Select(item => item.Key).ToArray());
            Assert.All(firstPage, item => Assert.Equal(2, item.MaximumAttempts));
            Assert.Equal(Now.AddMinutes(6), firstPage[1].ExpiresAtUtc);

            // The earlier queued request stays unprocessed, and the exact
            // continuation request becomes ineligible before the next page.
            // New earlier work is eligible on the next sweep, not this one.
            Assert.NotNull(await store.TryCancelAsync(ties[0], queued[ties[0]].VersionNo, token));
            Assert.NotNull(await store.TryQueueAsync(late, token));
            var nextPage = await PageAsync(firstPage[^1], limit: 2);
            Assert.Equal(expected.Skip(2).ToArray(), nextPage.Select(item => item.Key).ToArray());
            Assert.Empty(await PageAsync(nextPage[^1]));
            Assert.Equal(new[] { early, late, ties[1], recovered },
                (await PageAsync()).Select(item => item.Key).ToArray());
            Assert.Equal(new[] { early, late, ties[1] },
                (await PageAsync(attempts: 1)).Select(item => item.Key).ToArray());

            Assert.Equal(queued[early].VersionNo, Assert.IsType<SurveyFeedbackExportExecution>(
                await store.ReadAsync(early, token)).VersionNo);
            Assert.Equal(recoverable.VersionNo, Assert.IsType<SurveyFeedbackExportExecution>(
                await store.ReadAsync(recovered, token)).VersionNo);
            Assert.Equal(active.VersionNo, Assert.IsType<SurveyFeedbackExportExecution>(
                await store.ReadAsync(live, token)).VersionNo);
            Assert.Null(await store.ReadAsync(legacy, token));

            var cursor = firstPage[^1];
            await Assert.ThrowsAsync<ArgumentException>(() => PageAsync(cursor, attempts: 1));
            await Assert.ThrowsAsync<ArgumentException>(() => PageAsync(cursor with
                { Key = cursor.Key with { RequesterId = Guid.NewGuid() } }));
            await Assert.ThrowsAsync<ArgumentException>(() => PageAsync(cursor with
                { Key = cursor.Key with { TenantId = Guid.NewGuid() } }));
            await Assert.ThrowsAsync<ArgumentException>(() => PageAsync(cursor with
                { ExpiresAtUtc = cursor.ExpiresAtUtc.AddTicks(1) }));
            await Assert.ThrowsAsync<ArgumentException>(() => PageAsync(default(FeedbackExportPendingWorkPosition)));
            await Assert.ThrowsAsync<ArgumentOutOfRangeException>(() => PageAsync(limit: 0));
            await Assert.ThrowsAsync<ArgumentOutOfRangeException>(() => PageAsync(limit: 101));
            await Assert.ThrowsAsync<ArgumentOutOfRangeException>(() => PageAsync(attempts: 0));
            Assert.Empty(await pending.ListPageAsync(tenant, Guid.NewGuid(), 2, null, 100, token));
            Assert.Empty(await pending.ListPageAsync(Guid.NewGuid(), requester, 2, null, 100, token));
            await using var platform = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            Assert.Empty(await new EfFeedbackExportPendingWork(platform, clock)
                .ListPageAsync(tenant, requester, 2, null, 100, token));
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
                pending.ListPageAsync(tenant, requester, 2, null, 100, new CancellationToken(true)));
        });
}
