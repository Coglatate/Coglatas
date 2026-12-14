using System.Data;
using System.Text.Json;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Forms.PublicSurveys;
using Coglatas.Application.SurveyFeedback;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Tests.PostgreSql;
using Coglatas.Web.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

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

    [PostgreSqlFact]
    public Task IndependentHostedSyntheticQueuesShareLastSlotAndReplayOverHttp() =>
        AssertIndependentHostedAdmissionAsync(secondQueueEnabled: true);

    [PostgreSqlFact]
    public Task MixedHostedQueueAndDirectAdmissionShareLastSlotAndReplayOverHttp() =>
        AssertIndependentHostedAdmissionAsync(secondQueueEnabled: false);

    private static Task AssertIndependentHostedAdmissionAsync(bool secondQueueEnabled) =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                var configuration = new Dictionary<string, string?>
                {
                    ["AQ:EnablePublicSurveys"] = "true",
                    ["AQ:SyntheticSubmissionQueue"] = "true",
                    ["AQ:SyntheticSubmissionRouteObservation"] = "true",
                };

                // Distinct Kestrel hosts, service providers, guest clients and
                // singleton limiters; only the disposable PostgreSQL authority is shared.
                await using var firstHost = await AdmissionHost.CreateAsync(database,
                    configurationOverrides: configuration, environmentName: "Test", enableAqSyntheticQueueFixture: true);
                var secondConfiguration = new Dictionary<string, string?>(configuration)
                {
                    ["AQ:SyntheticSubmissionQueue"] = secondQueueEnabled ? "true" : "false",
                };
                await using var secondHost = await AdmissionHost.CreateAsync(database,
                    configurationOverrides: secondConfiguration, environmentName: "Test", enableAqSyntheticQueueFixture: true);
                Assert.NotEqual(firstHost.Client.BaseAddress, secondHost.Client.BaseAddress);
                Assert.NotSame(firstHost.Services, secondHost.Services);
                var firstQueue = Assert.IsType<AqSyntheticSubmissionQueue>(
                    firstHost.Services.GetRequiredService<IAqSyntheticSubmissionQueue>());
                if (secondQueueEnabled)
                {
                    var secondQueue = Assert.IsType<AqSyntheticSubmissionQueue>(
                        secondHost.Services.GetRequiredService<IAqSyntheticSubmissionQueue>());
                    Assert.NotSame(firstQueue, secondQueue);
                }
                else
                {
                    Assert.Null(secondHost.Services.GetService<IAqSyntheticSubmissionQueue>());
                }
                Assert.NotSame(firstHost.Services.GetRequiredService<IAqSyntheticSubmissionRouteObserver>(),
                    secondHost.Services.GetRequiredService<IAqSyntheticSubmissionRouteObserver>());

                var (project, activity) = await AqPostgreSqlScenario.SeedEventAsync(database, firstHost);
                var survey = await SeedAsync(database, firstHost, project, activity);
                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var target = await db.Set<SurveyTarget>().SingleAsync(row => row.Id == survey.TargetId);
                var campaign = await db.Set<SurveyCampaign>().SingleAsync(row => row.Id == target.CampaignId);
                campaign.SetPublication(campaign.VersionNo, true, true, new(1));
                await db.SaveChangesAsync();

                using var firstGuest = AqPostgreSqlScenario.CreateGuestClient(firstHost);
                using var secondGuest = AqPostgreSqlScenario.CreateGuestClient(secondHost);
                var winner = await AssertOneCapacityWinnerAsync(database, campaign.Id, firstGuest, secondGuest,
                    survey, survey, "independent-hosted-queue");

                // Replay through both hosts, including whichever lost the race.
                // Preserve the original minimal receipt, values, counters and audit.
                var beforeReplay = await CaptureReplayStateAsync(database, 1, survey.TargetId);
                using (var replay = await SubmitAsync(firstGuest, survey.TargetCode, winner.Key, Payload(survey)))
                    Assert.Equal(winner.Receipt, await ReadMinimalReceiptAsync(replay));
                Assert.Equal(beforeReplay, await CaptureReplayStateAsync(database, 1, survey.TargetId));
                using (var replay = await SubmitAsync(secondGuest, survey.TargetCode, winner.Key, Payload(survey)))
                    Assert.Equal(winner.Receipt, await ReadMinimalReceiptAsync(replay));
                Assert.Equal(beforeReplay, await CaptureReplayStateAsync(database, 1, survey.TargetId));
            });

    [PostgreSqlFact]
    public Task CancelledSyntheticQueueWaitDoesNotConsumeCapacityOrReceiptAndAllowsExplicitRetry() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var survey = await SeedAsync(database, host, project, activity);
            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var target = await db.Set<SurveyTarget>().SingleAsync(row => row.Id == survey.TargetId);
            var campaign = await db.Set<SurveyCampaign>().SingleAsync(row => row.Id == target.CampaignId);
            campaign.SetPublication(campaign.VersionNo, true, true, new(1));
            await db.SaveChangesAsync();
            var before = await CaptureReplayStateAsync(database, 0, survey.TargetId);

            using var queue = new AqSyntheticSubmissionQueue();
            await using var scope = host.Services.CreateAsyncScope();
            var services = scope.ServiceProvider;
            var context = services.GetRequiredService<AppDbContext>();
            var tenant = services.GetRequiredService<ICurrentTenantAccessor>();
            var clock = services.GetRequiredService<IClock>();
            var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var observation = new SyntheticQueueScopeObservation(queue, context, entered);
            var store = new EfAqPublicSurveyStore(context, tenant,
                services.GetRequiredService<IAqPublicProjectionCodec>(), clock,
                services.GetRequiredService<ISurveyFeedbackInvalidation>(), observation);
            var service = new AqPublicSurveyService(store, services.GetRequiredService<ICurrentUser>(), clock);
            const string key = "synthetic-cancelled-queue-intent";
            var priorTenantAvailable = tenant.IsAvailable;
            var priorTenantSlug = tenant.TenantSlug;
            var timeout = TimeSpan.FromSeconds(10);

            using (var held = await queue.AcquireAsync(campaign.Id, CancellationToken.None))
            {
                Assert.NotNull(held);
                using var cancellation = new CancellationTokenSource(TimeSpan.FromSeconds(30));
                var pending = service.SubmitAsync(survey.TargetCode, key, Payload(survey),
                    "cancelled-before-admission", cancellation.Token);
                try
                {
                    await entered.Task.WaitAsync(timeout);
                    Assert.False(pending.IsCompleted);
                    Assert.Equal(1, observation.Acquisitions);
                    Assert.Equal(campaign.Id, observation.ObservedCampaignId);
                    Assert.False(observation.HadTransaction);
                    Assert.Equal(ConnectionState.Closed, observation.ConnectionStateAtAcquisition);
                    Assert.Equal(before, await CaptureReplayStateAsync(database, 0, survey.TargetId));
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
                Assert.Equal(before, await CaptureReplayStateAsync(database, 0, survey.TargetId));
            }

            // The canceled wait neither owns a receipt nor consumes the sole
            // slot. The same intent can explicitly retry after release.
            var accepted = await service.SubmitAsync(survey.TargetCode, key, Payload(survey),
                "accepted-after-cancel", CancellationToken.None).WaitAsync(timeout);
            Assert.Null(accepted.ErrorCode);
            Assert.Equal(new AqPublicReceipt("accepted-after-cancel"), accepted.Receipt);
            Assert.Equal(2, observation.Acquisitions);
            var after = await CaptureReplayStateAsync(database, 1, survey.TargetId);
            var replay = await service.SubmitAsync(survey.TargetCode, key, Payload(survey),
                "replayed-after-cancel", CancellationToken.None).WaitAsync(timeout);
            Assert.Null(replay.ErrorCode);
            Assert.Equal(accepted.Receipt, replay.Receipt);
            Assert.Equal(3, observation.Acquisitions);
            Assert.Equal(after, await CaptureReplayStateAsync(database, 1, survey.TargetId));
        });

    [PostgreSqlFact]
    public Task SyntheticRouteObservationCountsActualScopedPathAndNotMissingCode() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var survey = await SeedAsync(database, host, project, activity);
            using var queue = new AqSyntheticSubmissionQueue();
            var observation = new SyntheticRouteObservation();
            await CheckPathAsync(null, AqPublicSurveyService.Hash(survey.TargetCode), "ValidationFailed");
            Assert.Equal(1, observation.Direct);
            Assert.Equal(0, observation.Queue);
            await CheckPathAsync(queue, AqPublicSurveyService.Hash(survey.TargetCode), "ValidationFailed");
            Assert.Equal(1, observation.Direct);
            Assert.Equal(1, observation.Queue);
            await CheckPathAsync(null, AqPublicSurveyService.Hash(Guid.NewGuid().ToString("N")), "NotFound");
            await CheckPathAsync(queue, AqPublicSurveyService.Hash(Guid.NewGuid().ToString("N")), "NotFound");
            Assert.Equal(1, observation.Direct);
            Assert.Equal(1, observation.Queue);

            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            Assert.False(await db.Set<FormSubmission>().AnyAsync(row => row.SurveyTargetId == survey.TargetId));

            async Task CheckPathAsync(IAqSyntheticSubmissionQueue? selectedQueue, string digest, string expected)
            {
                await using var scope = host.Services.CreateAsyncScope();
                var services = scope.ServiceProvider;
                var store = new EfAqPublicSurveyStore(services.GetRequiredService<AppDbContext>(),
                    services.GetRequiredService<ICurrentTenantAccessor>(),
                    services.GetRequiredService<IAqPublicProjectionCodec>(), services.GetRequiredService<IClock>(),
                    services.GetRequiredService<ISurveyFeedbackInvalidation>(), selectedQueue, observation);
                var result = await store.SubmitAsync(digest, AqPublicSurveyService.Hash("synthetic-route-observation"),
                    null, (_, _) => new AqPublicWriteDecision(AqPublicCommandResult.Reject("ValidationFailed")),
                    CancellationToken.None);
                Assert.Equal(expected, result.ErrorCode);
                Assert.Null(result.Receipt);
            }
        });

    [PostgreSqlFact]
    public Task WorkspaceSurveyAdmissionDoesNotUseOrCountTheEventQueue() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, _) =>
        {
            var definition = FormDefinition.Create(host.Tenant.Id, host.Actor.Id, host.Workspace.Id, null, null,
                FormPurpose.Survey, "Synthetic Workspace Survey");
            var fields = new[] { new SurveyField("feedback", "Feedback", SurveyFieldType.Text, true, []) };
            var version = FormVersion.Publish(definition, 1, fields, DateTimeOffset.UtcNow.AddMinutes(-1));
            var publication = WorkspaceSurveyPublication.Publish(host.Workspace, definition, version);
            var publicCode = Guid.NewGuid().ToString("N");
            await using (var scope = host.Services.CreateAsyncScope())
            await using (var writer = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database))
            {
                var codec = scope.ServiceProvider.GetRequiredService<IAqPublicProjectionCodec>();
                writer.AddRange(definition, version, publication, SurveyPublicCode.ForWorkspaceSurvey(
                    publication, AqPublicSurveyService.Hash(publicCode), codec.ProtectEntry(publicCode)));
                await writer.SaveChangesAsync();
            }

            using var queue = new AqSyntheticSubmissionQueue();
            var route = new SyntheticRouteObservation();
            var accepted = await SubmitWorkspaceAsync(queue, true, "synthetic-workspace-queue-a", "workspace-first");
            Assert.Null(accepted.ErrorCode);
            Assert.Equal(new AqPublicReceipt("workspace-first"), accepted.Receipt);

            var replay = await SubmitWorkspaceAsync(queue, true, "synthetic-workspace-queue-a", "workspace-replay");
            Assert.Null(replay.ErrorCode);
            Assert.Equal(accepted.Receipt, replay.Receipt);

            var direct = await SubmitWorkspaceAsync(queue, false, "synthetic-workspace-queue-b", "workspace-second");
            Assert.Null(direct.ErrorCode);
            Assert.Equal(new AqPublicReceipt("workspace-second"), direct.Receipt);
            Assert.Equal(0, route.Direct);
            Assert.Equal(0, route.Queue);

            await using var reader = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            Assert.Equal(2, await reader.Set<FormSubmission>()
                .CountAsync(row => row.WorkspaceSurveyPublicationId == publication.Id));
            Assert.Equal(2, await reader.Set<SubmissionIdempotency>()
                .CountAsync(row => row.WorkspaceSurveyPublicationId == publication.Id));

            async Task<AqPublicCommandResult> SubmitWorkspaceAsync(AqSyntheticSubmissionQueue selectedQueue, bool enableQueue, string key, string requestId)
            {
                await using var scope = host.Services.CreateAsyncScope();
                var services = scope.ServiceProvider;
                var context = services.GetRequiredService<AppDbContext>();
                var clock = services.GetRequiredService<IClock>();
                var queueObservation = new SyntheticQueueScopeObservation(selectedQueue, context);
                var store = new EfAqPublicSurveyStore(context, services.GetRequiredService<ICurrentTenantAccessor>(),
                    services.GetRequiredService<IAqPublicProjectionCodec>(), clock,
                    services.GetRequiredService<ISurveyFeedbackInvalidation>(),
                    enableQueue ? queueObservation : null, route);
                var service = new AqPublicSurveyService(store, services.GetRequiredService<ICurrentUser>(), clock,
                    workspaceSurveys: store);
                var form = await service.ReadFormAsync(publicCode, CancellationToken.None);
                Assert.NotNull(form);
                Assert.Equal(version.Id.ToString("D"), form.VersionRef);
                Assert.Equal("open", form.ReceptionState);
                var input = new AqPublicSubmissionInput(form.VersionRef, form.SchemaDigest,
                    [new AqPublicAnswerInput("feedback", JsonSerializer.SerializeToElement("Synthetic response"))],
                    null, false);
                var result = await service.SubmitAsync(publicCode, key, input, requestId, CancellationToken.None);
                Assert.Equal(0, queueObservation.Acquisitions);
                return result;
            }
        });

    private sealed class SyntheticRouteObservation : IAqSyntheticSubmissionRouteObserver
    {
        public int Direct { get; private set; }
        public int Queue { get; private set; }
        public void RecordDirectAdmission() => Direct++;
        public void RecordQueueAcquisition() => Queue++;
    }

    private sealed class SyntheticQueueScopeObservation(
        AqSyntheticSubmissionQueue queue, AppDbContext context,
        TaskCompletionSource? entered = null) : IAqSyntheticSubmissionQueue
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
            var acquisition = queue.AcquireAsync(campaignId, cancellationToken);
            entered?.TrySetResult();
            return acquisition;
        }
    }
}
