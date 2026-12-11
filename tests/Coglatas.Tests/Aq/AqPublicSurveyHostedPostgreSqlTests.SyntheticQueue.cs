using System.Data;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Forms.PublicSurveys;
using Coglatas.Application.SurveyFeedback;
using Coglatas.Domain.Entities;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Tests.PostgreSql;
using Coglatas.Web.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;

namespace Coglatas.Tests.Aq;

public sealed partial class AqPublicSurveyHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task IndependentSyntheticQueuesPreservePostgreSqlLastSlotAndReceiptReplay() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var survey = await SeedAsync(database, host, project, activity);
            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var target = await db.Set<SurveyTarget>().SingleAsync(row => row.Id == survey.TargetId);
            var campaign = await db.Set<SurveyCampaign>().SingleAsync(row => row.Id == target.CampaignId);
            campaign.SetPublication(campaign.VersionNo, true, true, new(1));
            await db.SaveChangesAsync();

            // Independent process-local limiters and service scopes must not replace
            // the shared PostgreSQL admission authority. Hold the last slot until
            // both requests have reached the real database lock.
            using var firstQueue = new AqSyntheticSubmissionQueue();
            using var secondQueue = new AqSyntheticSubmissionQueue();
            var keys = new[] { "synthetic-queue-last-slot-a", "synthetic-queue-last-slot-b" };
            var requestIds = new[] { Guid.NewGuid().ToString("N"), Guid.NewGuid().ToString("N") };
            await using var blocker = new NpgsqlConnection(database);
            await blocker.OpenAsync();
            await using var transaction = await blocker.BeginTransactionAsync();
            await using var hold = new NpgsqlCommand(
                """SELECT "Id" FROM survey_campaigns WHERE "Id" = @id FOR UPDATE""", blocker, transaction);
            hold.Parameters.AddWithValue("id", campaign.Id);
            Assert.Equal(campaign.Id, Assert.IsType<Guid>(await hold.ExecuteScalarAsync()));

            var pending = Task.WhenAll(SubmitWithQueueAsync(firstQueue, keys[0], requestIds[0]),
                SubmitWithQueueAsync(secondQueue, keys[1], requestIds[1]));
            var bothWaiting = await ObservePostgreSqlWaitersAsync(database, blocker.ProcessID, pending);
            await transaction.CommitAsync();
            var outcomes = await pending;
            Assert.True(bothWaiting, "Both independent queue scopes must reach the shared capacity lock.");
            var winner = Array.FindIndex(outcomes, outcome => outcome.Receipt is not null);
            Assert.InRange(winner, 0, 1);
            Assert.Equal(requestIds[winner], outcomes[winner].Receipt!.RequestId);
            var loser = outcomes[1 - winner];
            Assert.Null(loser.Receipt);
            Assert.Equal("InvalidStateTransition", loser.ErrorCode);
            Assert.Equal(AqPublicSurveyService.ResponseCapacityExhausted, loser.Reason);

            var beforeReplay = await CaptureReplayStateAsync(database, 1, survey.TargetId);
            var replay = await SubmitWithQueueAsync(secondQueue, keys[winner], Guid.NewGuid().ToString("N"));
            Assert.Equal(outcomes[winner].Receipt, replay.Receipt);
            Assert.Null(replay.ErrorCode);
            Assert.Equal(beforeReplay, await CaptureReplayStateAsync(database, 1, survey.TargetId));

            await db.Entry(target).ReloadAsync();
            await db.Entry(campaign).ReloadAsync();
            Assert.Equal(1, target.AcceptedResponseCount);
            Assert.Equal(1, campaign.AcceptedResponseCount);
            Assert.Equal(1, await db.Set<FormSubmission>().CountAsync(row => row.SurveyTargetId == survey.TargetId));
            Assert.Equal(1, await db.Set<SubmissionIdempotency>().CountAsync(row => row.SurveyTargetId == survey.TargetId));

            async Task<AqPublicCommandResult> SubmitWithQueueAsync(AqSyntheticSubmissionQueue queue, string key, string requestId)
            {
                await using var scope = host.Services.CreateAsyncScope();
                var services = scope.ServiceProvider;
                var context = services.GetRequiredService<AppDbContext>();
                var tenant = services.GetRequiredService<ICurrentTenantAccessor>();
                var clock = services.GetRequiredService<IClock>();
                var observation = new SyntheticQueueScopeObservation(queue, context);
                var store = new EfAqPublicSurveyStore(context, tenant,
                    services.GetRequiredService<IAqPublicProjectionCodec>(), clock,
                    services.GetRequiredService<ISurveyFeedbackInvalidation>(), observation);
                var service = new AqPublicSurveyService(store, services.GetRequiredService<ICurrentUser>(), clock);
                var result = await service.SubmitAsync(survey.TargetCode, key, Payload(survey), requestId, CancellationToken.None);
                Assert.Equal(1, observation.Acquisitions);
                Assert.Equal(campaign.Id, observation.ObservedCampaignId);
                Assert.False(observation.HadTransaction);
                Assert.Equal(ConnectionState.Closed, observation.ConnectionStateAtAcquisition);
                return result;
            }
        });

    private sealed class SyntheticQueueScopeObservation(
        AqSyntheticSubmissionQueue queue, AppDbContext context) : IAqSyntheticSubmissionQueue
    {
        public int Acquisitions { get; private set; }
        public Guid ObservedCampaignId { get; private set; }
        public bool HadTransaction { get; private set; }
        public ConnectionState ConnectionStateAtAcquisition { get; private set; }

        public ValueTask<IDisposable?> AcquireAsync(Guid campaignId, CancellationToken cancellationToken)
        {
            ObservedCampaignId = campaignId;
            HadTransaction = context.Database.CurrentTransaction is not null;
            ConnectionStateAtAcquisition = context.Database.GetDbConnection().State;
            Acquisitions++;
            return queue.AcquireAsync(campaignId, cancellationToken);
        }
    }
}
