using System.Net;
using Coglatas.Tests.PostgreSql;

namespace Coglatas.Tests.Aq;

public sealed partial class AqOperatorHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task AgendaPagesPresentationsInScheduleOrderAndKeepsCursorsScoped() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var route = $"/api/v1/core/events/{activity.Id:D}/presentations";
            await host.LoginAsync();
            await GrantOperatorAsync(database, host, project);

            await CreateAsync("Later session", activity.StartsAt.AddMinutes(45));
            await CreateAsync("First concurrent session", activity.StartsAt.AddMinutes(15));
            await CreateAsync("Second concurrent session", activity.StartsAt.AddMinutes(15));

            var first = await GetAsync(host.Client, route + "?order=schedule&pageSize=1");
            var cursor = Uri.EscapeDataString(first.GetProperty("nextCursor").GetString()!);
            var following = await GetAsync(host.Client, route + "?order=schedule&pageSize=2&cursor=" + cursor);
            var titles = first.GetProperty("items").EnumerateArray().Concat(following.GetProperty("items").EnumerateArray())
                .Select(item => item.GetProperty("presentation").GetProperty("title").GetString()).ToArray();
            Assert.Equal(3, titles.Length);
            Assert.Equal("Later session", titles[^1]);
            string[] expectedConcurrentSessionTitles = ["First concurrent session", "Second concurrent session"];
            Assert.Equal(expectedConcurrentSessionTitles, titles[..2].Order());

            using (var defaultOrder = await host.Client.GetAsync(route + "?cursor=" + cursor))
                Assert.Equal(HttpStatusCode.BadRequest, defaultOrder.StatusCode);
            using (var changedSearch = await host.Client.GetAsync(route + "?order=schedule&search=later&cursor=" + cursor))
                Assert.Equal(HttpStatusCode.BadRequest, changedSearch.StatusCode);
            using var anonymous = AqPostgreSqlScenario.CreateGuestClient(host);
            using var denied = await anonymous.GetAsync(route + "?order=schedule");
            Assert.Equal(HttpStatusCode.Unauthorized, denied.StatusCode);

            Task<System.Text.Json.JsonElement> CreateAsync(string title, DateTimeOffset startsAt) =>
                WriteAsync(host.Client, HttpMethod.Post, route,
                    new { schedule = new { title, startAt = startsAt, endAt = startsAt.AddMinutes(15) } }, HttpStatusCode.Created);
        });
}
