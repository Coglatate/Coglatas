using System.Data;
using System.Data.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.Forms.PublicSurveys;
using Coglatas.Application.SurveyFeedback;
using Coglatas.Domain.Entities;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;

namespace Coglatas.Tests.Aq;

public sealed partial class AqPublicSurveyHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task CapacityLocksExecuteInOneOrderedTransactionalCommand() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var survey = await SeedAsync(database, host, project, activity);
            var tenant = new CurrentTenantService();
            var observation = new CapacityCommandObservation();
            var options = new DbContextOptionsBuilder<AppDbContext>()
                .UseNpgsql(database).AddInterceptors(observation).Options;
            using var scope = host.Services.CreateScope();
            await using var context = new AppDbContext(options, tenant);
            var store = new EfAqPublicSurveyStore(context, tenant,
                scope.ServiceProvider.GetRequiredService<IAqPublicProjectionCodec>(),
                scope.ServiceProvider.GetRequiredService<IClock>(),
                scope.ServiceProvider.GetRequiredService<ISurveyFeedbackInvalidation>());

            // Exercise the actual provider and admission locks. Stop at the decision
            // boundary so the structural test neither creates work nor stages an outbox event.
            var decisionReached = false;
            var observedTargetId = Guid.Empty;
            var hadPrevious = true;
            var locksAtDecision = 0;
            var outcome = await store.SubmitAsync(AqPublicSurveyService.Hash(survey.TargetCode),
                AqPublicSurveyService.Hash("synthetic-capacity-command"), null, (target, previous) =>
                {
                    observedTargetId = target.Target.Id;
                    hadPrevious = previous is not null;
                    decisionReached = true;
                    locksAtDecision = observation.Commands.Count;
                    return new AqPublicWriteDecision(AqPublicCommandResult.Reject("ValidationFailed"));
                }, CancellationToken.None);

            Assert.True(decisionReached);
            Assert.Equal(survey.TargetId, observedTargetId);
            Assert.False(hadPrevious);
            Assert.Equal("ValidationFailed", outcome.ErrorCode);
            Assert.Null(outcome.Receipt);
            Assert.Equal(1, locksAtDecision);
            var command = Assert.Single(observation.Commands);
            Assert.True(command.CampaignBeforeTarget);
            Assert.True(command.Transactional);
            Assert.True(command.Parameterized);

            // A fresh context confirms that the rejected attempt consumed no capacity.
            await using var check = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var persistedTarget = await check.Set<SurveyTarget>().SingleAsync(row => row.Id == survey.TargetId);
            var campaign = await check.Set<SurveyCampaign>().SingleAsync(row => row.Id == persistedTarget.CampaignId);
            Assert.Equal(0, persistedTarget.AcceptedResponseCount);
            Assert.Equal(0, campaign.AcceptedResponseCount);
            Assert.False(await check.Set<FormSubmission>().AnyAsync(row => row.SurveyTargetId == survey.TargetId));
            Assert.False(await check.Set<SubmissionIdempotency>().AnyAsync(row => row.SurveyTargetId == survey.TargetId));
        });

    [PostgreSqlFact]
    public Task CancelledCapacityBatchReleasesEarlierCampaignLockAndAllowsExplicitRetry() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var survey = await SeedAsync(database, host, project, activity);
            await using var setup = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var target = await setup.Set<SurveyTarget>().SingleAsync(row => row.Id == survey.TargetId);
            var campaign = await setup.Set<SurveyCampaign>().SingleAsync(row => row.Id == target.CampaignId);
            campaign.SetPublication(campaign.VersionNo, true, true, new(1));
            await setup.SaveChangesAsync();
            var before = await CaptureReplayStateAsync(database, 0, survey.TargetId);

            var tenant = new CurrentTenantService();
            var options = new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(database).Options;
            using var scope = host.Services.CreateScope();
            var services = scope.ServiceProvider;
            await using var context = new AppDbContext(options, tenant);
            var clock = services.GetRequiredService<IClock>();
            var store = new EfAqPublicSurveyStore(context, tenant,
                services.GetRequiredService<IAqPublicProjectionCodec>(), clock,
                services.GetRequiredService<ISurveyFeedbackInvalidation>());
            var service = new AqPublicSurveyService(store, services.GetRequiredService<ICurrentUser>(), clock);
            const string key = "synthetic-cancelled-capacity-batch";
            var timeout = TimeSpan.FromSeconds(10);
            var priorTenantAvailable = tenant.IsAvailable;
            var priorTenantSlug = tenant.TenantSlug;

            await using (var blocker = new NpgsqlConnection(database))
            {
                await blocker.OpenAsync();
                await using var transaction = await blocker.BeginTransactionAsync();
                await using var hold = new NpgsqlCommand(
                    """SELECT "Id" FROM survey_targets WHERE "Id" = @id FOR NO KEY UPDATE""", blocker, transaction);
                hold.Parameters.AddWithValue("id", target.Id);
                Assert.Equal(target.Id, Assert.IsType<Guid>(await hold.ExecuteScalarAsync()));

                using var cancellation = new CancellationTokenSource(TimeSpan.FromSeconds(30));
                var pending = service.SubmitAsync(survey.TargetCode, key, Payload(survey),
                    "cancelled-capacity-batch", cancellation.Token);
                try
                {
                    Assert.True(await ObservePostgreSqlWaitersAsync(database, blocker.ProcessID, pending, minimumWaiters: 1),
                        "The submission must reach the held target row.");
                    Assert.False(pending.IsCompleted);

                    // The first statement must already own the campaign lock,
                    // even though the second statement is blocked on the target.
                    var conflict = await Assert.ThrowsAsync<PostgresException>(() => ProbeCampaignAsync());
                    Assert.Equal(PostgresErrorCodes.LockNotAvailable, conflict.SqlState);
                }
                finally
                {
                    await cancellation.CancelAsync();
                    await Assert.ThrowsAnyAsync<OperationCanceledException>(() => pending.WaitAsync(timeout));
                }

                Assert.Null(context.Database.CurrentTransaction);
                Assert.Equal(ConnectionState.Closed, context.Database.GetDbConnection().State);
                Assert.Equal(priorTenantAvailable, tenant.IsAvailable);
                Assert.Equal(priorTenantSlug, tenant.TenantSlug);
                // The target blocker still holds its lock. The campaign probe
                // must now succeed, proving cancellation released the earlier lock.
                Assert.Equal(campaign.Id, Assert.IsType<Guid>(await ProbeCampaignAsync()));
                Assert.Equal(before, await CaptureReplayStateAsync(database, 0, survey.TargetId));
                await transaction.RollbackAsync();
            }

            var accepted = await service.SubmitAsync(survey.TargetCode, key, Payload(survey),
                "accepted-after-capacity-cancel", CancellationToken.None).WaitAsync(timeout);
            Assert.Null(accepted.ErrorCode);
            Assert.Equal(new AqPublicReceipt("accepted-after-capacity-cancel"), accepted.Receipt);
            var after = await CaptureReplayStateAsync(database, 1, survey.TargetId);
            var replay = await service.SubmitAsync(survey.TargetCode, key, Payload(survey),
                "replayed-after-capacity-cancel", CancellationToken.None).WaitAsync(timeout);
            Assert.Null(replay.ErrorCode);
            Assert.Equal(accepted.Receipt, replay.Receipt);
            Assert.Equal(after, await CaptureReplayStateAsync(database, 1, survey.TargetId));

            async Task<object?> ProbeCampaignAsync()
            {
                await using var connection = new NpgsqlConnection(database);
                await connection.OpenAsync();
                await using var probe = new NpgsqlCommand(
                    """SELECT "Id" FROM survey_campaigns WHERE "Id" = @id FOR NO KEY UPDATE NOWAIT""", connection);
                probe.Parameters.AddWithValue("id", campaign.Id);
                return await probe.ExecuteScalarAsync();
            }
        });

    private sealed class CapacityCommandObservation : DbCommandInterceptor
    {
        public List<CapacityCommandShape> Commands { get; } = [];

        public override ValueTask<int> NonQueryExecutedAsync(DbCommand command,
            CommandExecutedEventData eventData, int result, CancellationToken cancellationToken = default)
        {
            var campaign = command.CommandText.IndexOf("FOR NO KEY UPDATE OF campaign", StringComparison.Ordinal);
            var target = command.CommandText.IndexOf("FOR NO KEY UPDATE OF target", StringComparison.Ordinal);
            if (campaign >= 0 || target >= 0)
            {
                // Retain only structural flags, never SQL text, values or identifiers.
                Commands.Add(new CapacityCommandShape(campaign >= 0 && target > campaign,
                    command.Transaction is not null, command.Parameters.Count > 0));
            }

            return ValueTask.FromResult(result);
        }
    }

    private sealed record CapacityCommandShape(bool CampaignBeforeTarget, bool Transactional, bool Parameterized);
}
