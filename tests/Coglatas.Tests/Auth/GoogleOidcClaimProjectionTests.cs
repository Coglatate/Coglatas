using System.Text;
using Coglatas.Application.Auth;
using Coglatas.Web.Security;

namespace Coglatas.Tests.Auth;

public sealed class GoogleOidcClaimProjectionTests
{
    private const string Payload = """
        {"iss":"https://accounts.google.com","sub":"synthetic-subject","aud":"synthetic-client","azp":"synthetic-client","hd":"example.test","email":"synthetic@example.test","email_verified":true,"name":"Synthetic user"}
        """;

    [Fact]
    public void ProjectsOnlyExactValidatedIdentityClaimsAndPreservesConnectionBinding()
    {
        var id = Guid.NewGuid();
        var revision = Guid.NewGuid();
        var result = GoogleOidcClaimProjection.ProjectValidatedPayload(Encoding.UTF8.GetBytes(Payload), id, revision);

        Assert.NotNull(result);
        Assert.Equal(id, result.ConnectionId);
        Assert.Equal(revision, result.ConnectionRevision);
        Assert.Equal("synthetic-subject", result.Subject);
        Assert.Equal("synthetic-client", result.Audience);
        Assert.Equal("example.test", result.HostedDomain);
        Assert.True(result.EmailVerified);

        var connection = new FederatedConnection(id, Guid.NewGuid(), FederatedIdentityAdmission.GoogleIssuer,
            "synthetic-client", ["example.test"], true, revision);
        Assert.NotNull(FederatedIdentityAdmission.ResolveGoogleKey(connection, result));
    }

    [Theory]
    [InlineData("\"aud\":\"synthetic-client\"", "\"aud\":[\"synthetic-client\",\"another-client\"]")]
    [InlineData("\"aud\":\"synthetic-client\"", "\"aud\":[]")]
    [InlineData("\"sub\":\"synthetic-subject\"", "\"sub\":42")]
    [InlineData("\"sub\":\"synthetic-subject\"", "\"sub\":\"synthetic-subject\",\"sub\":\"other\"")]
    [InlineData("\"hd\":\"example.test\"", "\"hd\":null")]
    [InlineData("\"email_verified\":true", "\"email_verified\":false")]
    [InlineData("\"email_verified\":true", "\"email_verified\":\"true\"")]
    [InlineData("\"azp\":\"synthetic-client\"", "\"azp\":[\"synthetic-client\"]")]
    [InlineData("\"iss\":\"https://accounts.google.com\"", "\"iss\":\"https://accounts.google.com\",\"iss\":\"https://example.test\"")]
    public void RejectsAmbiguousOrInvalidClaimShapes(string original, string replacement)
    {
        Assert.Contains(original, Payload, StringComparison.Ordinal);
        var invalid = Payload.Replace(original, replacement, StringComparison.Ordinal);
        Assert.Null(GoogleOidcClaimProjection.ProjectValidatedPayload(
            Encoding.UTF8.GetBytes(invalid), Guid.NewGuid(), Guid.NewGuid()));
    }

    [Fact]
    public void AcceptsSingleAudienceArrayButNotAnUnboundChallenge()
    {
        var payload = Encoding.UTF8.GetBytes(Payload.Replace(
            "\"aud\":\"synthetic-client\"", "\"aud\":[\"synthetic-client\"]", StringComparison.Ordinal));
        Assert.NotNull(GoogleOidcClaimProjection.ProjectValidatedPayload(payload, Guid.NewGuid(), Guid.NewGuid()));
        Assert.Null(GoogleOidcClaimProjection.ProjectValidatedPayload(payload, Guid.Empty, Guid.NewGuid()));
    }
}
