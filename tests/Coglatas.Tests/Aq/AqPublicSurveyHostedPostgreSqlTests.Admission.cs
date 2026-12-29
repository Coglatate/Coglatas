using System.Net;
using System.Text.Json;
using Coglatas.Application.Forms.PublicSurveys;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.Aq;

public sealed partial class AqPublicSurveyHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task IncompatibleTargetSchemaAndValuesDoNotCreatePartialAnswers() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var first = await SeedAsync(database, host, project, activity, additionalQuestion:
                ChoiceField("first-option"));
            var otherActivity = new ActivityEvent
            {
                TenantId = project.TenantId,
                ProjectId = project.Id,
                CreatedByUserId = host.Actor.Id,
                Title = "Another synthetic event",
                StartsAt = activity.StartsAt,
                EndsAt = activity.EndsAt,
                Status = EventStatus.Published
            };
            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            db.Add(otherActivity);
            await db.SaveChangesAsync();
            var other = await SeedAsync(database, host, project, otherActivity, additionalQuestion:
                ChoiceField("other-option"));
            using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
            using var published = await GetDataAsync(guest, SurveyRoute + first.TargetCode);
            Assert.Equal([FieldKey, "choice"], published.RootElement.GetProperty("data").GetProperty("fields")
                .EnumerateArray().Select(field => field.GetProperty("fieldKey").GetString()));
            Assert.NotEqual(first.Digest, other.Digest);

            using (var wrongSchema = await SubmitAsync(guest, first.TargetCode, "foreign-schema", Payload(other)))
                await AssertErrorAsync(wrongSchema, HttpStatusCode.Conflict, "InvalidStateTransition");

            var basePayload = Payload(first);
            var rejectedValues = new[]
            {
                new AqPublicAnswerInput("choice", JsonSerializer.SerializeToElement("other-option")),
                new AqPublicAnswerInput("unpublished", JsonSerializer.SerializeToElement("unknown field")),
                basePayload.Answers[0]
            };
            foreach (var rejected in rejectedValues)
            {
                var invalid = basePayload with { Answers = [.. basePayload.Answers, rejected] };
                using var response = await SubmitAsync(guest, first.TargetCode, "invalid-value", invalid);
                await AssertErrorAsync(response, HttpStatusCode.BadRequest, "ValidationFailed");
            }

            Assert.False(await db.Set<FormSubmission>().AnyAsync(row =>
                row.SurveyTargetId == first.TargetId || row.SurveyTargetId == other.TargetId));
            Assert.False(await db.Set<SubmissionIdempotency>().AnyAsync(row =>
                row.SurveyTargetId == first.TargetId || row.SurveyTargetId == other.TargetId));

            var valid = basePayload with { Answers =
                [.. basePayload.Answers, new("choice", JsonSerializer.SerializeToElement("first-option"))] };
            using var accepted = await SubmitAsync(guest, first.TargetCode, "invalid-value", valid);
            await ReadMinimalReceiptAsync(accepted);
            Assert.Equal(2, await db.Set<FormSubmissionValue>().CountAsync(row =>
                row.PublishedSurveySchemaId == first.SchemaId));
        });

    [PostgreSqlFact]
    public Task FailedReceiptCommitRollsBackAnswerAuditAndInvalidationBeforeRetry() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var survey = await SeedAsync(database, host, project, activity, presenterFeedbackFixture: true);
            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var originalOutboxCount = await db.Set<OutboxEvent>().CountAsync();
            await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                CREATE FUNCTION aq_synthetic_receipt_failure() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN
                    RAISE EXCEPTION 'Synthetic receipt commit failure';
                END;
                $$;
                CREATE CONSTRAINT TRIGGER aq_synthetic_receipt_failure
                    AFTER INSERT ON submission_idempotency DEFERRABLE INITIALLY DEFERRED
                    FOR EACH ROW EXECUTE FUNCTION aq_synthetic_receipt_failure();
                """);

            using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
            const string key = "synthetic-commit-retry";
            using (var failure = await SubmitAsync(guest, survey.TargetCode, key, Payload(survey)))
                await AssertErrorAsync(failure, HttpStatusCode.InternalServerError, "UnexpectedServerError");

            Assert.False(await db.Set<FormSubmission>().AnyAsync(row => row.SurveyTargetId == survey.TargetId));
            Assert.False(await db.Set<FormSubmissionValue>().AnyAsync(row => row.PublishedSurveySchemaId == survey.SchemaId));
            Assert.False(await db.Set<SubmissionIdempotency>().AnyAsync(row => row.SurveyTargetId == survey.TargetId));
            Assert.False(await db.AuditLogs.AnyAsync(row => row.Action == "AqPublicSurveySubmitted"));
            Assert.Equal(originalOutboxCount, await db.Set<OutboxEvent>().CountAsync());

            await PostgreSqlMigrationTestDatabase.ExecuteAsync(database,
                "DROP TRIGGER aq_synthetic_receipt_failure ON submission_idempotency");
            using var retry = await SubmitAsync(guest, survey.TargetCode, key, Payload(survey));
            await ReadMinimalReceiptAsync(retry);
            Assert.Equal(1, await db.Set<FormSubmission>().CountAsync(row => row.SurveyTargetId == survey.TargetId));
            Assert.Equal(1, await db.Set<SubmissionIdempotency>().CountAsync(row => row.SurveyTargetId == survey.TargetId));
        });

    [PostgreSqlFact]
    public Task RetryAfterLostCommittedReceiptReturnsOriginalWithoutNewWrites() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var survey = await SeedAsync(database, host, project, activity);
            const string key = "synthetic-lost-committed-receipt";
            var payload = Payload(survey);
            var interruption = new DropCommittedReceiptHandler(new HttpClientHandler
            {
                CookieContainer = new CookieContainer(), AllowAutoRedirect = false,
            });
            using var firstGuest = new HttpClient(interruption);
            firstGuest.BaseAddress = host.Client.BaseAddress;
            var failure = await Assert.ThrowsAsync<HttpRequestException>(async () =>
            {
                using var response = await SubmitAsync(firstGuest, survey.TargetCode, key, payload);
            });
            Assert.Equal("Synthetic loss after committed receipt", failure.Message);
            Assert.NotNull(interruption.DroppedReceiptId);
            var committedState = await CaptureReplayStateAsync(database, 1, survey.TargetId);

            using var replacementGuest = AqPostgreSqlScenario.CreateGuestClient(host);
            async Task AssertRetryAsync(HttpClient client)
            {
                using var retry = await SubmitAsync(client, survey.TargetCode, key, payload);
                Assert.Equal(interruption.DroppedReceiptId, await ReadMinimalReceiptAsync(retry));
                Assert.Equal(committedState, await CaptureReplayStateAsync(database, 1, survey.TargetId));
            }

            var proxyApi = Environment.GetEnvironmentVariable("COGLATAS_TEST_TOXIPROXY_ORIGIN");
            if (string.IsNullOrWhiteSpace(proxyApi))
                await AssertRetryAsync(replacementGuest);
            else
                await RetryThroughLoopbackProxyAsync(proxyApi, host.Client.BaseAddress!, AssertRetryAsync);

            using var changed = await SubmitAsync(replacementGuest, survey.TargetCode, key,
                Payload(survey, value: "Different synthetic answer"));
            await AssertErrorAsync(changed, HttpStatusCode.Conflict, "IdempotencyConflict");
            Assert.Equal(committedState, await CaptureReplayStateAsync(database, 1, survey.TargetId));
        });

    private static async Task RetryThroughLoopbackProxyAsync(string apiOrigin, Uri upstream,
        Func<HttpClient, Task> retry)
    {
        var origin = new Uri(apiOrigin);
        static bool IsLoopbackOrigin(Uri address) =>
            address.Scheme == Uri.UriSchemeHttp && address.Host == "127.0.0.1" && !address.IsDefaultPort &&
            address.UserInfo.Length == 0 && address.PathAndQuery == "/" && address.Fragment.Length == 0;

        Assert.True(IsLoopbackOrigin(origin) && IsLoopbackOrigin(upstream));
        using var api = new HttpClient(new HttpClientHandler { UseProxy = false, AllowAutoRedirect = false });
        api.BaseAddress = origin;
        api.Timeout = TimeSpan.FromSeconds(5);
        var name = "aq-receipt-" + Guid.NewGuid().ToString("N");
        var route = "/proxies/" + name;
        var definition = new { name, listen = "127.0.0.1:0", upstream = upstream.Authority, enabled = true };
        using var created = await api.PostAsJsonAsync("/proxies", definition);
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        try
        {
            var registered = await created.Content.ReadFromJsonAsync<JsonElement>();
            Assert.Equal(definition.upstream, registered.GetProperty("upstream").GetString());
            var listen = registered.GetProperty("listen").GetString();
            var endpoint = new Uri("http://" + listen);
            Assert.True(IsLoopbackOrigin(endpoint));
            using var client = new HttpClient(new HttpClientHandler
            {
                CookieContainer = new CookieContainer(), UseProxy = false, AllowAutoRedirect = false,
            });
            client.BaseAddress = endpoint;
            client.Timeout = TimeSpan.FromSeconds(5);
            using (var before = await client.GetAsync("/api/security/csrf-token"))
                Assert.Equal(HttpStatusCode.OK, before.StatusCode);

            await SetEnabledAsync(api, name, listen, upstream.Authority, false);
            var interrupted = false;
            try
            {
                using var response = await client.GetAsync("/api/security/csrf-token");
            }
            catch (Exception error) when (error is HttpRequestException or TaskCanceledException)
            {
                interrupted = true;
            }
            Assert.True(interrupted, "The disabled loopback proxy must interrupt the client request.");
            await SetEnabledAsync(api, name, listen, upstream.Authority, true);
            await retry(client);
        }
        finally
        {
            using var deleted = await api.DeleteAsync(route);
            Assert.Equal(HttpStatusCode.NoContent, deleted.StatusCode);
        }

        static async Task SetEnabledAsync(HttpClient proxyApi, string name, string? listen, string upstream, bool enabled)
        {
            using var response = await proxyApi.PostAsJsonAsync("/proxies/" + name, new { name, listen, upstream, enabled });
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var state = await response.Content.ReadFromJsonAsync<JsonElement>();
            Assert.Equal(enabled, state.GetProperty("enabled").GetBoolean());
        }
    }

    private sealed class DropCommittedReceiptHandler(HttpMessageHandler inner) : DelegatingHandler(inner)
    {
        public string? DroppedReceiptId { get; private set; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var response = await base.SendAsync(request, cancellationToken);
            if (request.Method != HttpMethod.Post)
                return response;

            using (response)
            {
                DroppedReceiptId = await ReadMinimalReceiptAsync(response);
            }
            throw new HttpRequestException("Synthetic loss after committed receipt");
        }
    }

    private static SurveyField ChoiceField(string optionKey) =>
        new("choice", "Synthetic choice", SurveyFieldType.SingleChoice, false, [new(optionKey, "Synthetic option")]);
}
