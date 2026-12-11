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
