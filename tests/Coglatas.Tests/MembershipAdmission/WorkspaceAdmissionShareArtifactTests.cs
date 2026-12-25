using Coglatas.Web.Models;

namespace Coglatas.Tests.MembershipAdmission;

public sealed class WorkspaceAdmissionShareArtifactTests
{
    [Theory]
    [InlineData("https://portal.example.test/")]
    [InlineData("https://portal.example.test:8443/")]
    [InlineData("http://localhost:4200/")]
    public void EncodesTheSameCanonicalFragmentLinkWithoutAQueryCredential(string origin)
    {
        var token = new string('a', 64);
        var result = WorkspaceAdmissionShareArtifact.Create(new Uri(origin), token);
        var uri = new Uri(result.Url);
        Assert.Equal(new Uri(origin).GetLeftPart(UriPartial.Authority), uri.GetLeftPart(UriPartial.Authority));
        Assert.Equal("/app/join/workspace", uri.AbsolutePath);
        Assert.Empty(uri.Query);
        Assert.True(uri.Fragment == "#token=" + token);
        var png = Convert.FromBase64String(result.PngBase64);
        Assert.True(png.AsSpan(0, 8).SequenceEqual(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 }));
        // Reuse the existing independently exercised QR renderer as an oracle.
        Assert.True(png.SequenceEqual(AqQrDocuments.Png(result.Url)));
        Assert.Equal(nameof(WorkspaceAdmissionShareArtifact), result.ToString());
    }

    [Theory]
    [InlineData("http://portal.example.test/")]
    [InlineData("https://user@portal.example.test/")]
    [InlineData("https://portal.example.test/path")]
    [InlineData("https://portal.example.test/?q=1")]
    [InlineData("https://portal.example.test/#anchor")]
    [InlineData("ftp://portal.example.test/")]
    public void RejectsOriginsOutsideTheCandidatePolicy(string origin)
    {
        Assert.Throws<ArgumentException>(() =>
            WorkspaceAdmissionShareArtifact.Create(new Uri(origin), new string('a', 64)));
    }

    [Fact]
    public void RejectsNoncanonicalCredentialsAndRelativeOrigins()
    {
        var origin = new Uri("https://portal.example.test/");
        foreach (var token in new[] { "", new string('A', 64), new string('z', 64),
                     new string('a', 63), new string('a', 65), new string('a', 64) + " " })
            Assert.Throws<ArgumentException>(() => WorkspaceAdmissionShareArtifact.Create(origin, token));

        Assert.Throws<ArgumentException>(() =>
            WorkspaceAdmissionShareArtifact.Create(new Uri("/local", UriKind.Relative), new string('a', 64)));
    }
}
