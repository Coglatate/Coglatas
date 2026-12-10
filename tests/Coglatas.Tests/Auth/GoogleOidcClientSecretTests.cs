using System.Text;
using Coglatas.Application.Auth;
using Coglatas.Web.Security;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace Coglatas.Tests.Auth;

public sealed class GoogleOidcClientSecretTests
{
    private const string SyntheticSecret = "synthetic-client-secret-only";

    [Theory]
    [InlineData("")]
    [InlineData("\n")]
    [InlineData("\r\n")]
    public void FileSourcePreservesExactSecretAndIsReadOnly(string ending)
    {
        var directory = Directory.CreateTempSubdirectory("oidc-secret-test-");
        try
        {
            var file = Path.Combine(directory.FullName, "credential");
            File.WriteAllText(file, SyntheticSecret + ending, new UTF8Encoding(false));
            var original = File.ReadAllBytes(file);
            var config = Configuration(file: file);
            var services = new ServiceCollection();
            var settings = GoogleOidcHost.Configure(services.AddAuthentication(), config);
            Assert.NotNull(settings);
            Assert.Equal(SyntheticSecret, settings.ClientSecret);
            Assert.Null(config[GoogleOidcClientSecret.ValueKey]);
            Assert.Equal(original, File.ReadAllBytes(file));
        }
        finally
        {
            directory.Delete(recursive: true);
        }
    }

    [Theory]
    [InlineData("empty")]
    [InlineData("whitespace")]
    [InlineData("multiline")]
    [InlineData("oversized")]
    [InlineData("invalid-utf8")]
    [InlineData("bom")]
    [InlineData("control")]
    [InlineData("missing")]
    [InlineData("directory")]
    [InlineData("relative")]
    [InlineData("ambiguous")]
    public void InvalidFileSourcesFailClosedWithoutSensitiveDiagnostics(string scenario)
    {
        var directory = Directory.CreateTempSubdirectory("oidc-secret-test-");
        try
        {
            var file = Path.Combine(directory.FullName, "credential");
            var direct = scenario == "ambiguous" ? SyntheticSecret : null;
            var bytes = scenario switch
            {
                "empty" => [],
                "whitespace" => Encoding.UTF8.GetBytes(" \n"),
                "multiline" => Encoding.UTF8.GetBytes(SyntheticSecret + "\nsecond\n"),
                "oversized" => new byte[4097],
                "invalid-utf8" => new byte[] { 0xff, 0xfe, 0xff },
                "bom" => Encoding.UTF8.GetBytes("\uFEFF" + SyntheticSecret),
                "control" => Encoding.UTF8.GetBytes(SyntheticSecret + "\0"),
                _ => Encoding.UTF8.GetBytes(SyntheticSecret)
            };
            if (scenario == "directory")
                Directory.CreateDirectory(file);
            else if (scenario is not "missing" and not "relative")
                File.WriteAllBytes(file, bytes);
            var source = scenario == "relative" ? "not-an-absolute-path" : file;
            var services = new ServiceCollection();
            var error = Assert.Throws<InvalidOperationException>(() =>
                GoogleOidcHost.Configure(services.AddAuthentication(), Configuration(direct, source)));
            Assert.Equal("Google OIDC client secret configuration is invalid.", error.Message);
            Assert.Null(error.InnerException);
            Assert.DoesNotContain(source, error.ToString(), StringComparison.Ordinal);
            Assert.DoesNotContain(SyntheticSecret, error.ToString(), StringComparison.Ordinal);
        }
        finally
        {
            directory.Delete(recursive: true);
        }
    }

    [Fact]
    public void LegacyDirectSourceRemainsCompatible()
    {
        var services = new ServiceCollection();
        var settings = GoogleOidcHost.Configure(services.AddAuthentication(), Configuration(SyntheticSecret));
        Assert.NotNull(settings);
        Assert.Equal(SyntheticSecret, settings.ClientSecret);
    }

    [Fact]
    public void DisabledHostDoesNotResolveOrRequireSecretAndPreservesRepository()
    {
        var services = new ServiceCollection();
        var settings = GoogleOidcHost.Configure(services.AddAuthentication(),
            Configuration(SyntheticSecret, "deliberately-invalid-relative-path", enabled: false));
        Assert.Null(settings);
        Assert.Contains(services, item => item.ServiceType == typeof(IFederatedIdentityRepository));
    }

    private static IConfiguration Configuration(string? direct = null, string? file = null, bool enabled = true) =>
        new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["Authentication:Google:Enabled"] = enabled ? "true" : "false",
            ["Authentication:Google:ConnectionId"] = Guid.NewGuid().ToString("D"),
            ["Authentication:Google:ClientId"] = "synthetic-client",
            ["Authentication:Google:PublicOrigin"] = "https://portal.example.test",
            [GoogleOidcClientSecret.ValueKey] = direct,
            [GoogleOidcClientSecret.FileKey] = file
        }).Build();
}
