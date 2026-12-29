#:property PublishAot=false
#:package WireMock.Net.Minimal@2.37.0

using System.Net;
using WireMock.RequestBuilders;
using WireMock.ResponseBuilders;
using WireMock.Server;

const string endpoint = "/synthetic/readiness";
const string ready = "ready";
var stayUnavailable = args is ["--stay-unavailable"];
if (args.Length != 0 && !stayUnavailable)
    throw new ArgumentException("Use --stay-unavailable for the negative control.");

var stopwatch = System.Diagnostics.Stopwatch.StartNew();
using var server = WireMockServer.Start();
var address = new Uri(server.Urls.Single());
if (!address.IsLoopback)
    throw new InvalidOperationException("The manual fixture requires a loopback listener.");

server.Given(Request.Create().WithPath(endpoint).UsingGet())
    .InScenario("Dependency recovery")
    .WillSetStateTo(stayUnavailable ? "unavailable" : ready)
    .RespondWith(Response.Create().WithStatusCode(503));
server.Given(Request.Create().WithPath(endpoint).UsingGet())
    .InScenario("Dependency recovery")
    .WhenStateIs(ready)
    .RespondWith(Response.Create().WithStatusCode(200).WithBody(ready));

using var real = new HttpClient(new SocketsHttpHandler { UseProxy = false, AllowAutoRedirect = false })
{
    BaseAddress = address,
    Timeout = TimeSpan.FromSeconds(3),
};
using var handler = new SyntheticHandler(endpoint, ready);
using var fake = new HttpClient(handler)
{
    BaseAddress = new Uri("http://fixture.invalid"),
    Timeout = TimeSpan.FromSeconds(3),
};

var observed = await ReadinessSequence(real, endpoint);
var incumbent = await ReadinessSequence(fake, endpoint);
if (observed != incumbent || observed != (HttpStatusCode.ServiceUnavailable, HttpStatusCode.OK, ready))
    throw new InvalidOperationException("Observed readiness differed from the fixture.");

using var unmatched = await real.GetAsync("/synthetic/unmatched");
if (unmatched.StatusCode != HttpStatusCode.NotFound ||
    server.FindLogEntries(Request.Create().WithPath(endpoint).UsingGet()).Count() != 2 ||
    handler.MatchingRequests != 2)
    throw new InvalidOperationException("Unexpected matching request or receipt count.");

Console.WriteLine($"HTTP fixture matched the handler's 503/200 sequence with two matching requests, in {stopwatch.ElapsedMilliseconds} ms.");

static async Task<(HttpStatusCode First, HttpStatusCode Last, string Body)> ReadinessSequence(
    HttpClient client, string endpoint)
{
    using var first = await client.GetAsync(endpoint);
    using var second = await client.GetAsync(endpoint);
    return (first.StatusCode, second.StatusCode, await second.Content.ReadAsStringAsync());
}

sealed class SyntheticHandler(string endpoint, string ready) : HttpMessageHandler
{
    public int MatchingRequests { get; private set; }

    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (request.Method != HttpMethod.Get || request.RequestUri?.AbsolutePath != endpoint)
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.NotFound));

        MatchingRequests++;
        return Task.FromResult(MatchingRequests == 1
            ? new HttpResponseMessage(HttpStatusCode.ServiceUnavailable)
            : new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(ready) });
    }
}
