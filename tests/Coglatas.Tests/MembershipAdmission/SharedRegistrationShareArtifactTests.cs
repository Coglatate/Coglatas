using Coglatas.Application.Auth;
using Coglatas.Web.Models;

namespace Coglatas.Tests.MembershipAdmission;

public sealed class SharedRegistrationShareArtifactTests
{
    [Theory]
    [InlineData("https://portal.example.test/", "portal.example.test")]
    [InlineData("https://portal.example.test:8443/", "other.example.test;portal.example.test")]
    [InlineData("http://127.0.0.1:8080/", "*")]
    public void EncodesOnlyCanonicalSharedRegistrationLanding(string origin, string allowedHosts)
    {
        var token = new string('a', 64);
        var share = Assert.IsType<SharedRegistrationShareArtifact>(
            SharedRegistrationShareArtifact.TryCreate(new Uri(origin), allowedHosts, token));
        Assert.Equal(new Uri(origin, UriKind.Absolute).GetLeftPart(UriPartial.Authority)
            + "/app/register/invite#shared=" + token, share.Url);
        Assert.Empty(new Uri(share.Url).Query);
        Assert.True(Convert.FromBase64String(share.PngBase64).SequenceEqual(AqQrDocuments.Png(share.Url)));
        Assert.Equal(nameof(SharedRegistrationShareArtifact), share.ToString());
    }

    [Fact]
    public void SessionTenantHintIsIncludedInTheExactQrFragment()
    {
        var tenantId = Guid.NewGuid();
        var origin = new Uri("https://portal.example.test/");
        var token = new string('a', 64);
        var share = Assert.IsType<SharedRegistrationShareArtifact>(
            SharedRegistrationShareArtifact.TryCreate(origin, "portal.example.test", token, tenantId));
        Assert.Equal("#shared=" + token + "&tenant=" + tenantId.ToString("D"), new Uri(share.Url).Fragment);
        Assert.True(Convert.FromBase64String(share.PngBase64).SequenceEqual(AqQrDocuments.Png(share.Url)));
        Assert.Null(SharedRegistrationShareArtifact.TryCreate(origin, "portal.example.test", token, Guid.Empty));
    }

    [Fact]
    public void IssuedResponseKeepsTenantAndCredentialAtTheShareBoundary()
    {
        var tenantId = Guid.NewGuid();
        var token = new string('a', 64);
        var issuedAt = DateTimeOffset.UnixEpoch;
        var metadata = new SharedRegistrationLinkMetadata(Guid.NewGuid(), Guid.NewGuid(), 2, 0,
            issuedAt, issuedAt.AddDays(1), null, 1);
        var share = Assert.IsType<SharedRegistrationShareArtifact>(SharedRegistrationShareArtifact.TryCreate(
            new Uri("https://portal.example.test/"), "portal.example.test", token, tenantId));
        var response = new SharedRegistrationIssuedResponse(new SharedRegistrationLinkIssued(metadata, token),
            share, tenantId);

        Assert.Same(metadata, response.Link);
        Assert.Equal(tenantId, response.TenantId);
        Assert.Equal(token, response.Token);
        var responseShare = Assert.IsType<SharedRegistrationShareArtifact>(response.Share);
        Assert.Same(share, responseShare);
        Assert.Equal("#shared=" + response.Token + "&tenant=" + tenantId.ToString("D"),
            new Uri(responseShare.Url).Fragment);
        Assert.Equal(nameof(SharedRegistrationIssuedResponse), response.ToString());
    }


    [Theory]
    [InlineData("https://foreign.example.test/", "portal.example.test")]
    [InlineData("https://foreign.example.test/", "*")]
    [InlineData("http://portal.example.test/", "portal.example.test")]
    [InlineData("https://portal.example.test/path", "portal.example.test")]
    [InlineData("https://user@portal.example.test/", "portal.example.test")]
    [InlineData("https://portal.example.test/?secret=x", "portal.example.test")]
    public void RejectsUnapprovedOrNoncanonicalOrigin(string origin, string allowedHosts) =>
        Assert.Null(SharedRegistrationShareArtifact.TryCreate(new Uri(origin), allowedHosts, new string('a', 64)));

    [Fact]
    public void RejectsMalformedCredential()
    {
        var origin = new Uri("https://portal.example.test/");
        Assert.Null(SharedRegistrationShareArtifact.TryCreate(origin, "portal.example.test", new string('A', 64)));
        Assert.Null(SharedRegistrationShareArtifact.TryCreate(origin, "portal.example.test", "short"));
    }
}
