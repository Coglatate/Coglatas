using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.Aq;

public sealed partial class FeedbackExportExecutionStorePostgreSqlTests
{
    [PostgreSqlFact]
    public Task RetiredClaimDiscoveryIsScopedDistinctPagedAndRequiresPersistedRetirement() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(10));
            var secondKey = await SeedAsync(database, host, activity, Now.AddMinutes(10));
            var readyKey = await SeedAsync(database, host, activity, Now.AddMinutes(10));
            var legacyKey = await SeedAsync(database, host, activity, Now.AddMinutes(10));
            var clock = new TestClock();
            await using var db = CreateTenantContext(database, key.TenantId);
            var store = new EfFeedbackExportExecutionStore(db, clock);
            var selector = new EfFeedbackExportRetiredClaims(db);
            var inventory = new EfFeedbackExportCleanupInventory(db, clock);
            var token = CancellationToken.None;

            var first = await PrepareCompletionAsync(db, key, clock, TimeSpan.FromMinutes(1));
            var second = await PrepareCompletionAsync(db, secondKey, clock);
            var preparedReady = await PrepareCompletionAsync(db, readyKey, clock);
            var ready = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryCompleteAsync(readyKey,
                preparedReady.Reserved.ExecutionVersionNo, preparedReady.Verified.ClaimToken, preparedReady.Verified, token));

            Task<IReadOnlyList<FeedbackExportRetiredClaim>> PageAsync(FeedbackExportRetiredClaim? after = null, int limit = 100) =>
                selector.ListAsync(key.TenantId, key.RequesterId, after, limit, token);

            Assert.Empty(await PageAsync());
            clock.UtcNow = Now.AddMinutes(1);
            Assert.Empty(await PageAsync()); // An expired lease alone does not retire the claim.

            var recovered = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryClaimAsync(key,
                first.Reserved.ExecutionVersionNo, TimeSpan.FromMinutes(1), token));
            var oldClaim = new FeedbackExportRetiredClaim(key, first.Verified.ClaimToken);
            Assert.Equal(oldClaim, Assert.Single(await PageAsync()));
            var currentClaim = recovered.ClaimToken!.Value;
            var replacement = Assert.IsType<FeedbackExportReservationReceipt>(
                await new EfFeedbackExportReservationStore(db, clock).TryReserveAsync(key, recovered.VersionNo,
                    currentClaim, Manifest(recovered), token));
            Assert.Equal(oldClaim, Assert.Single(await PageAsync()));
            Assert.NotNull(await store.TryCancelAsync(key, replacement.ExecutionVersionNo, token));
            Assert.NotNull(await store.TryCancelAsync(secondKey, second.Reserved.ExecutionVersionNo, token));

            var expected = new[]
            {
                oldClaim,
                new FeedbackExportRetiredClaim(key, currentClaim),
                new FeedbackExportRetiredClaim(secondKey, second.Verified.ClaimToken)
            }.OrderBy(item => item.Key.ExportRequestId).ThenBy(item => item.ClaimToken).ToArray();
            Assert.Equal(expected, (await PageAsync()).ToArray());
            Assert.DoesNotContain(await PageAsync(), item => item.Key == legacyKey || item.Key == readyKey);

            var paged = new List<FeedbackExportRetiredClaim>();
            FeedbackExportRetiredClaim? cursor = null;
            for (var index = 0; index < expected.Length; index++)
            {
                var item = Assert.Single(await PageAsync(cursor, limit: 1));
                paged.Add(item);
                cursor = item;
            }
            Assert.Empty(await PageAsync(cursor, limit: 1));
            Assert.Equal(expected, paged.ToArray());
            foreach (var claim in paged)
                Assert.Equal(4, (await inventory.ReadRetiredClaimAsync(claim.Key, claim.ClaimToken, token)).Count);

            clock.UtcNow = ready.ExpiresAtUtc;
            Assert.Equal(expected, (await PageAsync()).ToArray()); // Ready is protected until a persisted transition.
            var expired = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryExpireAsync(readyKey, ready.VersionNo, token));
            var completedClaim = new FeedbackExportRetiredClaim(readyKey, expired.CompletedClaimToken!.Value);
            var final = await PageAsync();
            Assert.Equal(4, final.Count);
            Assert.Contains(completedClaim, final);
            Assert.Equal(4, (await inventory.ReadRetiredClaimAsync(readyKey, completedClaim.ClaimToken, token)).Count);

            Assert.Empty(await selector.ListAsync(key.TenantId, Guid.NewGuid(), null, 10, token));
            Assert.Empty(await selector.ListAsync(Guid.NewGuid(), key.RequesterId, null, 10, token));
            await using var platform = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            Assert.Empty(await new EfFeedbackExportRetiredClaims(platform).ListAsync(key.TenantId, key.RequesterId, null, 10, token));
            await Assert.ThrowsAsync<ArgumentException>(() => PageAsync(oldClaim with
                { Key = key with { RequesterId = Guid.NewGuid() } }));
            await Assert.ThrowsAsync<ArgumentOutOfRangeException>(() => PageAsync(limit: 0));
            await Assert.ThrowsAsync<ArgumentOutOfRangeException>(() => PageAsync(limit: 101));
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
                selector.ListAsync(key.TenantId, key.RequesterId, null, 10, new CancellationToken(true)));

            // Discovery and inventory reads retain every reservation, including the completed package.
            Assert.Equal(16, await db.Set<SurveyFeedbackExportArtifactReservation>().CountAsync(token));
        });
}
