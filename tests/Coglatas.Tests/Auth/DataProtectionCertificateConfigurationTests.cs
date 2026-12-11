using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Xml.Linq;
using Coglatas.Web.Security;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.DataProtection.KeyManagement;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace Coglatas.Tests.Auth;

public sealed class DataProtectionCertificateConfigurationTests
{
    private const string Prefix = "DataProtection:KeyEncryption:";
    private const string GenericError = "Data Protection certificate encryption configuration is invalid.";
    private const string SyntheticPassword = "synthetic-pfx-only-credential";

    [Theory]
    [InlineData(null)]
    [InlineData("None")]
    public void LegacyConfigurationRemainsUnchanged(string? mode)
    {
        var configuration = Configuration(new Dictionary<string, string?>
        {
            [Prefix + "Mode"] = mode,
            ["DataProtection:KeysPath"] = "legacy-relative-path"
        });
        Assert.Null(DataProtectionCertificateConfiguration.Load(configuration));
    }

    [Theory]
    [InlineData("unknown-mode")]
    [InlineData("missing-mode")]
    [InlineData("missing-ring")]
    [InlineData("relative-ring")]
    [InlineData("missing-pfx")]
    [InlineData("missing-password")]
    [InlineData("wrong-password")]
    [InlineData("relative-pfx")]
    [InlineData("inside-ring")]
    [InlineData("invalid-pfx")]
    [InlineData("empty-password")]
    [InlineData("oversized-password")]
    [InlineData("public-only")]
    [InlineData("expired")]
    [InlineData("duplicate")]
    [InlineData("previous-index")]
    [InlineData("unknown-field")]
    public void InvalidConfigurationFailsClosedWithGenericDiagnostics(string scenario)
    {
        using var fixture = new Fixture();
        var values = fixture.Values();
        switch (scenario)
        {
            case "unknown-mode":
                values[Prefix + "Mode"] = "unrecognized";
                break;
            case "missing-mode":
                values.Remove(Prefix + "Mode");
                break;
            case "missing-ring":
                values.Remove("DataProtection:KeysPath");
                break;
            case "relative-ring":
                values["DataProtection:KeysPath"] = "relative-ring";
                break;
            case "missing-pfx":
                values[Prefix + "Current:PfxFile"] = Path.Combine(fixture.Root, "missing.pfx");
                break;
            case "missing-password":
                values.Remove(Prefix + "Current:PasswordFile");
                break;
            case "wrong-password":
                WritePrivate(fixture.PasswordFile, System.Text.Encoding.UTF8.GetBytes("wrong-synthetic-secret"));
                break;
            case "relative-pfx":
                values[Prefix + "Current:PfxFile"] = "relative.pfx";
                break;
            case "inside-ring":
                var inside = Path.Combine(fixture.Ring, "certificate.pfx");
                WritePrivate(inside, File.ReadAllBytes(fixture.PfxFile));
                values[Prefix + "Current:PfxFile"] = inside;
                break;
            case "invalid-pfx":
                WritePrivate(fixture.PfxFile, [1, 2, 3]);
                break;
            case "empty-password":
                WritePrivate(fixture.PasswordFile, []);
                break;
            case "oversized-password":
                WritePrivate(fixture.PasswordFile, new byte[4097]);
                break;
            case "public-only":
                using (var certificate = MakeCertificate())
                using (var publicOnly = X509CertificateLoader.LoadCertificate(certificate.Export(X509ContentType.Cert)))
                    WritePrivate(fixture.PfxFile, publicOnly.Export(X509ContentType.Pkcs12, SyntheticPassword));
                break;
            case "expired":
                using (var certificate = MakeCertificate(expired: true))
                    WritePrivate(fixture.PfxFile, certificate.Export(X509ContentType.Pkcs12, SyntheticPassword));
                break;
            case "duplicate":
                AddPrevious(values, 0, fixture.PfxFile, fixture.PasswordFile);
                break;
            case "previous-index":
                AddPrevious(values, 1, fixture.PfxFile, fixture.PasswordFile);
                break;
            case "unknown-field":
                values[Prefix + "Current:Unexpected"] = SyntheticPassword;
                break;
            default:
                throw new InvalidOperationException("Unknown synthetic test case.");
        }

        var error = Assert.Throws<InvalidOperationException>(() =>
            DataProtectionCertificateConfiguration.Load(Configuration(values)));
        Assert.Equal(GenericError, error.Message);
        Assert.Null(error.InnerException);
        Assert.DoesNotContain(fixture.Root, error.ToString(), StringComparison.Ordinal);
        Assert.DoesNotContain(SyntheticPassword, error.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void PlaintextRingIsRejectedWithoutModification()
    {
        using var fixture = new Fixture();
        using (var provider = Provider(fixture.Ring, null))
        {
            provider.GetRequiredService<IKeyManager>().CreateNewKey(
                DateTimeOffset.UtcNow.AddMinutes(-5), DateTimeOffset.UtcNow.AddDays(30));
        }

        var file = Assert.Single(Directory.GetFiles(fixture.Ring, "key-*.xml"));
        var original = File.ReadAllBytes(file);
        var error = Assert.Throws<InvalidOperationException>(() =>
            DataProtectionCertificateConfiguration.Load(Configuration(fixture.Values())));
        Assert.Equal(GenericError, error.Message);
        Assert.Equal(original, File.ReadAllBytes(file));
        Assert.Single(Directory.GetFiles(fixture.Ring, "key-*.xml"));
    }

    [Fact]
    public void EncryptedRingSupportsRotationAndRejectsMissingPreviousCertificate()
    {
        using var fixture = new Fixture();
        var now = DateTimeOffset.UtcNow;
        string before;
        using (var configuration = Load(fixture.Values()))
        using (var provider = Provider(fixture.Ring, configuration))
        {
            configuration.ValidateExistingKeys(provider);
            provider.GetRequiredService<IKeyManager>().CreateNewKey(now.AddMinutes(-10), now.AddDays(30));
            before = Protector(provider).Protect("synthetic payload");
        }
        AssertEncryptedRing(fixture.Ring, 1);

        var nextPath = Path.Combine(fixture.Root, "next.pfx");
        using (var certificate = MakeCertificate())
            WritePrivate(nextPath, certificate.Export(X509ContentType.Pkcs12, SyntheticPassword));

        var rotated = fixture.Values();
        rotated[Prefix + "Current:PfxFile"] = nextPath;
        using (var missingPrevious = Load(rotated))
        using (var provider = Provider(fixture.Ring, missingPrevious))
        {
            var error = Assert.Throws<InvalidOperationException>(() => missingPrevious.ValidateExistingKeys(provider));
            Assert.Equal(GenericError, error.Message);
        }
        AssertEncryptedRing(fixture.Ring, 1);

        AddPrevious(rotated, 0, fixture.PfxFile, fixture.PasswordFile);
        string after;
        using (var configuration = Load(rotated))
        using (var provider = Provider(fixture.Ring, configuration))
        {
            configuration.ValidateExistingKeys(provider);
            Assert.Equal("synthetic payload", Protector(provider).Unprotect(before));
            provider.GetRequiredService<IKeyManager>().CreateNewKey(now.AddMinutes(-1), now.AddDays(60));
            after = Protector(provider).Protect("rotated payload");
        }
        AssertEncryptedRing(fixture.Ring, 2);

        using (var replacement = Load(rotated))
        using (var provider = Provider(fixture.Ring, replacement))
        {
            replacement.ValidateExistingKeys(provider);
            Assert.Equal("synthetic payload", Protector(provider).Unprotect(before));
            Assert.Equal("rotated payload", Protector(provider).Unprotect(after));
        }
    }

    [Fact]
    public void UnixGroupReadableCredentialIsRejected()
    {
        using var fixture = new Fixture();
        if (OperatingSystem.IsWindows())
        {
            using var configuration = Load(fixture.Values());
            Assert.NotNull(configuration);
            return;
        }

        File.SetUnixFileMode(fixture.PasswordFile, UnixFileMode.UserRead | UnixFileMode.GroupRead);
        var error = Assert.Throws<InvalidOperationException>(() =>
            DataProtectionCertificateConfiguration.Load(Configuration(fixture.Values())));
        Assert.Equal(GenericError, error.Message);
    }

    private static IConfiguration Configuration(Dictionary<string, string?> values) =>
        new ConfigurationBuilder().AddInMemoryCollection(values).Build();

    private static DataProtectionCertificateConfiguration Load(Dictionary<string, string?> values) =>
        DataProtectionCertificateConfiguration.Load(Configuration(values))
        ?? throw new InvalidOperationException("Expected certificate configuration.");

    private static ServiceProvider Provider(string ring, DataProtectionCertificateConfiguration? configuration)
    {
        var services = new ServiceCollection();
        services.AddLogging();
        var builder = services.AddDataProtection()
            .SetApplicationName("Coglatas.CertificateConfigurationTests")
            .PersistKeysToFileSystem(new DirectoryInfo(ring))
            .DisableAutomaticKeyGeneration();
        configuration?.Configure(builder);
        return services.BuildServiceProvider();
    }

    private static IDataProtector Protector(IServiceProvider provider) =>
        provider.GetRequiredService<IDataProtectionProvider>().CreateProtector("synthetic-certificate-test");

    private static void AssertEncryptedRing(string ring, int count)
    {
        var files = Directory.GetFiles(ring, "key-*.xml");
        Assert.Equal(count, files.Length);
        foreach (var file in files)
        {
            var xml = XDocument.Load(file);
            Assert.Single(xml.Descendants().Where(element => element.Name.LocalName == "encryptedSecret"));
            Assert.False(xml.Descendants().Any(element => element.Name.LocalName == "masterKey" &&
                element.Elements().Any(child => child.Name.LocalName == "value" && child.Value.Length > 0)));
        }
    }

    private static void AddPrevious(IDictionary<string, string?> values, int index, string pfx, string password)
    {
        values[$"{Prefix}Previous:{index}:PfxFile"] = pfx;
        values[$"{Prefix}Previous:{index}:PasswordFile"] = password;
    }

    private static X509Certificate2 MakeCertificate(bool expired = false)
    {
        using var rsa = RSA.Create(2048);
        var request = new CertificateRequest("CN=synthetic-keyring-test", rsa,
            HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        request.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.KeyEncipherment, true));
        var now = DateTimeOffset.UtcNow;
        return request.CreateSelfSigned(now.AddDays(-2), expired ? now.AddDays(-1) : now.AddDays(1));
    }

    private static void WritePrivate(string path, byte[] bytes)
    {
        try
        {
            File.WriteAllBytes(path, bytes);
            if (!OperatingSystem.IsWindows())
                File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(bytes);
        }
    }

    private sealed class Fixture : IDisposable
    {
        private readonly DirectoryInfo _directory = Directory.CreateTempSubdirectory("coglatas-certificate-test-");

        public Fixture()
        {
            Directory.CreateDirectory(Ring);
            using var certificate = MakeCertificate();
            WritePrivate(PfxFile, certificate.Export(X509ContentType.Pkcs12, SyntheticPassword));
            WritePrivate(PasswordFile, System.Text.Encoding.UTF8.GetBytes(SyntheticPassword + "\n"));
        }

        public string Root => _directory.FullName;
        public string Ring => Path.Combine(Root, "ring");
        public string PfxFile => Path.Combine(Root, "certificate.pfx");
        public string PasswordFile => Path.Combine(Root, "credential");

        public Dictionary<string, string?> Values() => new()
        {
            ["DataProtection:KeysPath"] = Ring,
            [Prefix + "Mode"] = "Certificate",
            [Prefix + "Current:PfxFile"] = PfxFile,
            [Prefix + "Current:PasswordFile"] = PasswordFile
        };

        public void Dispose() => _directory.Delete(recursive: true);
    }
}
