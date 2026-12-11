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
    public Task AdmissionReadsCurrentCodeWithTargetAndSchemaInOneStatement() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var survey = await SeedAsync(database, host, project, activity);
            var tenant = new CurrentTenantService();
            var observation = new AdmissionCommandObservation();
            var options = new DbContextOptionsBuilder<AppDbContext>()
                .UseNpgsql(database).AddInterceptors(observation).Options;
            using var scope = host.Services.CreateScope();
            await using var context = new AppDbContext(options, tenant);
            var store = new EfAqPublicSurveyStore(context, tenant,
                scope.ServiceProvider.GetRequiredService<IAqPublicProjectionCodec>(),
                scope.ServiceProvider.GetRequiredService<IClock>(),
                scope.ServiceProvider.GetRequiredService<ISurveyFeedbackInvalidation>());

            var decisionReached = false;
            var outcome = await store.SubmitAsync(AqPublicSurveyService.Hash(survey.TargetCode),
                AqPublicSurveyService.Hash("synthetic-admission-command"), null, (target, previous) =>
                {
                    decisionReached = true;
                    Assert.Equal(survey.TargetId, target.Target.Id);
                    Assert.Equal(survey.SchemaId, target.Schema.Id);
                    Assert.Null(previous);
                    var initial = Assert.Single(observation.Commands, command => command.ReadsCode && !command.ReadsTargetSchema);
                    Assert.True(initial.ChecksDigest);
                    Assert.True(initial.ChecksRevocation);
                    var admission = Assert.Single(observation.Commands, command => command.ReadsTargetSchema);
                    Assert.True(admission.ReadsCode);
                    Assert.True(admission.ChecksRevocation);
                    Assert.True(admission.Transactional);
                    return new AqPublicWriteDecision(AqPublicCommandResult.Reject("ValidationFailed"));
                }, CancellationToken.None);

            Assert.True(decisionReached);
            Assert.Equal("ValidationFailed", outcome.ErrorCode);
            Assert.Null(outcome.Receipt);
        });

    [PostgreSqlFact]
    public Task PublicReadRejectsCodeRevokedBeforeTargetStatement() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var survey = await SeedAsync(database, host, project, activity);
            var tenant = new CurrentTenantService();
            var observation = new AdmissionCommandObservation();
            var options = new DbContextOptionsBuilder<AppDbContext>()
                .UseNpgsql(database).AddInterceptors(observation).Options;
            using var scope = host.Services.CreateScope();
            await using var context = new AppDbContext(options, tenant);
            var store = new EfAqPublicSurveyStore(context, tenant,
                scope.ServiceProvider.GetRequiredService<IAqPublicProjectionCodec>(),
                scope.ServiceProvider.GetRequiredService<IClock>(),
                scope.ServiceProvider.GetRequiredService<ISurveyFeedbackInvalidation>());

            var digest = AqPublicSurveyService.Hash(survey.TargetCode);
            var live = await store.ReadTargetAsync(digest, null, CancellationToken.None);
            Assert.NotNull(live);
            Assert.Equal(survey.TargetId, live.Target.Id);

            // Revoke through a separate database context immediately before the
            // actual target/schema statement. No timer or scheduler ordering.
            var revoked = false;
            observation.BeforeTargetRead = async token =>
            {
                await using var writer = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var code = await writer.Set<SurveyPublicCode>().SingleAsync(row =>
                    row.SurveyTargetId == survey.TargetId && row.RevokedAtUtc == null, token);
                code.Revoke(DateTimeOffset.UtcNow);
                await writer.SaveChangesAsync(token);
                revoked = true;
            };

            var stale = await store.ReadTargetAsync(digest, null, CancellationToken.None);
            Assert.True(revoked);
            Assert.Null(stale);
            await using var check = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            Assert.False(await check.Set<SurveyPublicCode>().AnyAsync(row =>
                row.SurveyTargetId == survey.TargetId && row.RevokedAtUtc == null));
        });

    private sealed class AdmissionCommandObservation : DbCommandInterceptor
    {
        public List<AdmissionCommandShape> Commands { get; } = [];
        public Func<CancellationToken, Task>? BeforeTargetRead { get; set; }

        public override async ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command,
            CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            if (ReadsTargetSchema(command) && BeforeTargetRead is { } before)
            {
                BeforeTargetRead = null;
                await before(cancellationToken);
            }

            return result;
        }

        public override ValueTask<DbDataReader> ReaderExecutedAsync(DbCommand command,
            CommandExecutedEventData eventData, DbDataReader result, CancellationToken cancellationToken = default)
        {
            var readsCode = command.CommandText.Contains("survey_public_codes", StringComparison.Ordinal);
            var readsTarget = ReadsTargetSchema(command);
            if (readsCode || readsTarget)
            {
                // Record fixed structural flags only, not query text or values.
                Commands.Add(new AdmissionCommandShape(readsCode, readsTarget,
                    command.CommandText.Contains("\"CodeDigest\"", StringComparison.Ordinal),
                    command.CommandText.Contains("\"RevokedAtUtc\" IS NULL", StringComparison.Ordinal),
                    command.Transaction is not null));
            }

            return ValueTask.FromResult(result);
        }

        private static bool ReadsTargetSchema(DbCommand command) =>
            command.CommandText.Contains("survey_targets", StringComparison.Ordinal) &&
            command.CommandText.Contains("published_survey_schemas", StringComparison.Ordinal);
    }

    private sealed record AdmissionCommandShape(bool ReadsCode, bool ReadsTargetSchema,
        bool ChecksDigest, bool ChecksRevocation, bool Transactional);
}
