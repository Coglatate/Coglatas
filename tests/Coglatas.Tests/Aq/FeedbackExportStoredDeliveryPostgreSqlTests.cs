using System.Security.Cryptography;
using System.Text;
using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Security.Redaction;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Infrastructure.Audit;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace Coglatas.Tests.Aq;

public sealed partial class FeedbackExportExecutionStorePostgreSqlTests
{
    [PostgreSqlFact]
    public Task StoredDeliveryCommitsAnAuditForEachFormatAndRechecksExpiryAfterRequestLock() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(5));
            var clock = new TestClock();
            var files = new CompletionStorage();
            await using var db = CreateCancellationContext(database, key.TenantId, out var tenant);
            var store = new EfFeedbackExportExecutionStore(db, clock);
            var prepared = await PrepareCompletionAsync(db, key, clock, files: files);
            var ready = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryCompleteAsync(key,
                prepared.Reserved.ExecutionVersionNo, prepared.Verified.ClaimToken, prepared.Verified, CancellationToken.None));

            var scope = CancellationScope(ready, project, activity);
            var request = await db.Set<SurveyFeedbackExportRequest>().AsNoTracking().SingleAsync(row => row.Id == key.ExportRequestId);
            var context = new AuthorizationContext(key.RequesterId, key.TenantId, "SurveyFeedback", RedactionPurpose.ExportBuild,
                scope.Id.ToString("N"), RedactionAuthorizationState.Allowed, FieldAccessPolicySnapshot.ThroughConfidential);
            var source = new DeliverySource(new FeedbackExportWorkInput(request, scope,
                new FeedbackCsvSnapshot(0, 0, 0, [], [], []), context));
            var lines = ready.Artifacts.OrderBy(item => item.Format).Select(item => FormattableString.Invariant(
                $"v1:{item.TenantId:N}:{item.ExportRequestId:N}:{item.ClaimToken:N}:{(int)item.Format}:{item.ArtifactId:N}:{item.ContentLength}:{item.ContentSha256}:{item.SourceDigest}"));
            var digest = Convert.ToHexString(SHA256.HashData(Encoding.ASCII.GetBytes(string.Join('\n', lines))));
            var grant = Assert.IsType<SurveyFeedbackExportStoredGrant>(SurveyFeedbackExportStoredGrant.TryIssue(
                Guid.NewGuid(), ready, digest, "synthetic-delivery-receipt", clock.UtcNow, Now.AddMinutes(2)));
            db.Add(grant);
            await db.SaveChangesAsync();

            var actor = new CancellationUser(key.RequesterId);
            var audit = new DbAuditLogger(db, clock, actor, tenant);
            var boundary = new EfFeedbackExportStoredDeliveryBoundary(db, clock, actor, source, audit);
            var delivery = new FeedbackExportStoredDelivery(source, store, boundary, new FeedbackExportArtifactStorage(files, clock), clock);

            Assert.Null(await boundary.FindGrantAsync(key with { TenantId = Guid.NewGuid() }, grant.Id, CancellationToken.None));
            Assert.Null(await boundary.FindGrantAsync(key with { RequesterId = Guid.NewGuid() }, grant.Id, CancellationToken.None));
            Assert.Null(await boundary.FindGrantAsync(key with { ExportRequestId = Guid.NewGuid() }, grant.Id, CancellationToken.None));
            foreach (var format in Enum.GetValues<SurveyFeedbackExportArtifactFormat>())
            {
                var result = await delivery.DownloadAsync(key, grant.Id, format, CancellationToken.None);
                Assert.True(result.IsSuccess, result.ErrorDetail?.Code);
                Assert.Equal(Encoding.UTF8.GetBytes("Synthetic completion artifact: " + format), result.Value!.Content);
            }

            files.TransformRead = bytes => bytes[..^1];
            var wrongLength = await delivery.DownloadAsync(key, grant.Id, SurveyFeedbackExportArtifactFormat.Csv, CancellationToken.None);
            Assert.Equal("NotFound", wrongLength.ErrorDetail?.Code);
            files.TransformRead = bytes => bytes.Select(value => (byte)(value ^ 1)).ToArray();
            var wrongDigest = await delivery.DownloadAsync(key, grant.Id, SurveyFeedbackExportArtifactFormat.Csv, CancellationToken.None);
            Assert.Equal("NotFound", wrongDigest.ErrorDetail?.Code);
            files.TransformRead = null;

            await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                CREATE FUNCTION test_stored_delivery_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN
                    RAISE EXCEPTION 'Synthetic delivery audit commit failure' USING ERRCODE = '23514';
                END;
                $$;
                CREATE CONSTRAINT TRIGGER test_stored_delivery_audit_failure
                AFTER INSERT ON audit_logs DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
                WHEN (NEW."Action" = 'SurveyFeedbackCsvDeliveryAuthorized')
                EXECUTE FUNCTION test_stored_delivery_audit_failure();
                """);
            var failure = await Assert.ThrowsAsync<PostgresException>(() =>
                delivery.DownloadAsync(key, grant.Id, SurveyFeedbackExportArtifactFormat.Csv, CancellationToken.None));
            Assert.Equal(PostgresErrorCodes.CheckViolation, failure.SqlState);

            await using var blocker = new NpgsqlConnection(database);
            await blocker.OpenAsync();
            await using var blocked = await blocker.BeginTransactionAsync();
            await using var lockRequest = new NpgsqlCommand("""
                SELECT "Id" FROM survey_feedback_export_requests WHERE "Id" = @id FOR UPDATE
                """, blocker, blocked);
            lockRequest.Parameters.AddWithValue("id", key.ExportRequestId);
            await lockRequest.ExecuteScalarAsync();

            var pending = delivery.DownloadAsync(key, grant.Id, SurveyFeedbackExportArtifactFormat.Csv, CancellationToken.None);
            var observed = await AqPublicSurveyHostedPostgreSqlTests.ObservePostgreSqlWaitersAsync(
                database, blocker.ProcessID, pending, minimumWaiters: 1);
            clock.UtcNow = grant.ExpiresAtUtc;
            await blocked.CommitAsync();
            Assert.True(observed);
            Assert.Equal("NotFound", (await pending).ErrorDetail?.Code);

            await using var fresh = CreateTenantContext(database, key.TenantId);
            var logs = await fresh.AuditLogs.AsNoTracking().Where(log => log.EntityId == grant.Id).OrderBy(log => log.Action).ToArrayAsync();
            Assert.Equal(new[]
            {
                "SurveyFeedbackCsvDeliveryAuthorized", "SurveyFeedbackJsonDeliveryAuthorized",
                "SurveyFeedbackPdfDeliveryAuthorized", "SurveyFeedbackXlsxDeliveryAuthorized"
            }, logs.Select(log => log.Action));
            Assert.All(logs, log =>
            {
                Assert.Equal(key.RequesterId, log.ActorUserId);
                Assert.Equal(scope.ProjectId, log.ProjectId);
                Assert.Equal(scope.WorkspaceId, log.WorkspaceId);
            });
        });

    private sealed class DeliverySource(FeedbackExportWorkInput input) : IFeedbackExportWorkSource
    {
        public Task<Result<FeedbackExportWorkInput>> ReadAsync(FeedbackExportExecutionKey key, CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            return Task.FromResult(key == new FeedbackExportExecutionKey(input.Request.TenantId, input.Request.RequesterId, input.Request.Id)
                ? Result<FeedbackExportWorkInput>.Success(input)
                : Result<FeedbackExportWorkInput>.Failure(new ApplicationErrorDetail("NotFound", "Synthetic denial.")));
        }
    }
}
