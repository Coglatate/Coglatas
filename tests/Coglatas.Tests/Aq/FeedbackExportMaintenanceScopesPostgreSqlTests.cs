using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.Aq;

public sealed partial class FeedbackExportExecutionStorePostgreSqlTests
{
    [PostgreSqlFact]
    public Task MaintenanceScopesDiscoverDistinctDueRequestersWithoutSelectingLiveClaims() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            var expiring = await SeedAsync(database, host, activity, Now.AddMinutes(2));
            var duplicate = await SeedAsync(database, host, activity, Now.AddMinutes(2));
            var tenant = expiring.TenantId;
            var token = CancellationToken.None;
            var clock = new TestClock();

            async Task<FeedbackExportExecutionKey> AddRequestAsync(Guid requester, DateTimeOffset expiry)
            {
                await using var seed = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var presentationId = await seed.Set<SurveyFeedbackExportRequest>()
                    .Where(row => row.Id == expiring.ExportRequestId)
                    .Select(row => row.PresentationId).SingleAsync(token);
                var request = SurveyFeedbackExportRequest.Prepare(Guid.NewGuid(), tenant, Assert.IsType<Guid>(presentationId),
                    requester, "aggregate", "[\"questionLabel\"]", SourceDigest,
                    "synthetic-maintenance-scope", expiry);
                seed.Add(request);
                await seed.SaveChangesAsync(token);
                return new FeedbackExportExecutionKey(tenant, requester, request.Id);
            }

            var retiring = await AddRequestAsync(host.Recipient.Id, Now.AddMinutes(10));
            var exhausted = await AddRequestAsync(host.OtherWorkspaceRecipient.Id, Now.AddMinutes(10));
            var readyKey = await AddRequestAsync(host.OtherWorkspaceRecipient.Id, Now.AddMinutes(10));
            var legacy = await AddRequestAsync(host.OtherWorkspaceRecipient.Id, Now.AddMinutes(1));

            await using var writer = CreateTenantContext(database, tenant);
            var store = new EfFeedbackExportExecutionStore(writer, clock);
            Assert.NotNull(await store.TryQueueAsync(expiring, token));
            Assert.NotNull(await store.TryQueueAsync(duplicate, token));
            var retiringClaim = await PrepareCompletionAsync(writer, retiring, clock, TimeSpan.FromMinutes(5));
            var exhaustedClaim = await PrepareCompletionAsync(writer, exhausted, clock, TimeSpan.FromMinutes(5));
            var readyClaim = await PrepareCompletionAsync(writer, readyKey, clock);
            Assert.NotNull(await store.TryCompleteAsync(readyKey, readyClaim.Reserved.ExecutionVersionNo,
                readyClaim.Verified.ClaimToken, readyClaim.Verified, token));

            await using var reader = CreateTenantContext(database, tenant);
            var discovery = new EfFeedbackExportMaintenanceScopes(reader, clock);
            Assert.Empty(await discovery.ListPageAsync(tenant, 1, null, 100, token));

            Assert.NotNull(await store.TryReleaseAsync(retiring, retiringClaim.Reserved.ExecutionVersionNo,
                retiringClaim.Verified.ClaimToken, token));
            var retiredOnly = Assert.Single(await discovery.ListPageAsync(tenant, 3, null, 100, token));
            Assert.Equal(new FeedbackExportMaintenanceScopePosition(tenant, retiring.RequesterId, 3), retiredOnly);

            clock.UtcNow = Now.AddMinutes(2);
            var expected = new[] { expiring.RequesterId, retiring.RequesterId }.OrderBy(id => id).ToArray();
            var first = Assert.Single(await discovery.ListPageAsync(tenant, 1, null, 1, token));
            Assert.Equal(new FeedbackExportMaintenanceScopePosition(tenant, expected[0], 1), first);
            var second = Assert.Single(await discovery.ListPageAsync(tenant, 1, first, 1, token));
            Assert.Equal(new FeedbackExportMaintenanceScopePosition(tenant, expected[1], 1), second);
            Assert.Empty(await discovery.ListPageAsync(tenant, 1, second, 1, token));
            Assert.Equal(expected, (await discovery.ListPageAsync(tenant, 1, null, 100, token))
                .Select(position => position.RequesterId).ToArray());

            await Assert.ThrowsAsync<ArgumentException>(() =>
                discovery.ListPageAsync(tenant, 2, first, 1, token));
            await Assert.ThrowsAsync<ArgumentException>(() =>
                discovery.ListPageAsync(tenant, 1, first with { TenantId = Guid.NewGuid() }, 1, token));
            await Assert.ThrowsAsync<ArgumentException>(() =>
                discovery.ListPageAsync(tenant, 1, first with { RequesterId = Guid.Empty }, 1, token));
            await Assert.ThrowsAsync<ArgumentOutOfRangeException>(() =>
                discovery.ListPageAsync(tenant, 1, null, 101, token));
            Assert.Empty(await discovery.ListPageAsync(Guid.NewGuid(), 1, null, 100, token));
            Assert.Empty(await discovery.ListPageAsync(Guid.Empty, 1, null, 100, token));

            var repair = new EfFeedbackExportWorkReconciliation(writer, clock);
            Assert.Equal(new FeedbackExportReconciliationResult(2, 2, 0),
                await repair.ReconcileAsync(tenant, expiring.RequesterId, 1, 100, token));
            Assert.Equal(retiring.RequesterId,
                Assert.Single(await discovery.ListPageAsync(tenant, 1, null, 100, token)).RequesterId);

            clock.UtcNow = Now.AddMinutes(5);
            var later = (await discovery.ListPageAsync(tenant, 1, null, 100, token))
                .Select(position => position.RequesterId).ToArray();
            Assert.Equal(new[] { retiring.RequesterId, exhausted.RequesterId }.OrderBy(id => id).ToArray(), later);
            Assert.Equal(exhaustedClaim.Reserved.ExecutionVersionNo,
                Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(exhausted, token)).VersionNo);
            Assert.Equal(SurveyFeedbackExportExecutionState.Ready,
                Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(readyKey, token)).State);
            Assert.Null(await store.ReadAsync(legacy, token));
            Assert.Equal(12, await reader.Set<SurveyFeedbackExportArtifactReservation>().CountAsync(token));
        });
}
