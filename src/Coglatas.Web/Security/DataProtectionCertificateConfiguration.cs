using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Xml;
using System.Xml.Linq;
using Microsoft.AspNetCore.DataProtection;

namespace Coglatas.Web.Security;

/// <summary>
/// Optional operator-controlled certificate wrapping for persisted Data Protection
/// keys. Legacy deployments retain their existing configuration when not selected.
/// </summary>
internal sealed class DataProtectionCertificateConfiguration : IDisposable
{
    private const string Section = "DataProtection:KeyEncryption";
    private const int MaxCertificateBytes = 1024 * 1024;
    private const int MaxPasswordBytes = 4096;
    private const int MaxPreviousCertificates = 4;
    private readonly X509Certificate2[] _certificates;

    private DataProtectionCertificateConfiguration(X509Certificate2[] certificates) =>
        _certificates = certificates;

    internal static DataProtectionCertificateConfiguration? Load(IConfiguration configuration)
    {
        var section = configuration.GetSection(Section);
        var mode = section["Mode"];
        if (string.IsNullOrEmpty(mode) || string.Equals(mode, "None", StringComparison.Ordinal))
        {
            if (section.GetChildren().Any(child => child.Key != "Mode"))
                throw InvalidConfiguration();
            return null;
        }

        if (!string.Equals(mode, "Certificate", StringComparison.Ordinal))
            throw InvalidConfiguration();

        var loaded = new List<X509Certificate2>();
        try
        {
            var keysPath = configuration["DataProtection:KeysPath"];
            if (string.IsNullOrWhiteSpace(keysPath) || !Path.IsPathFullyQualified(keysPath))
                throw InvalidConfiguration();
            var ring = Path.GetFullPath(keysPath);
            RequireEncryptedExistingRing(ring);

            if (section.GetChildren().Any(child => child.Key is not ("Mode" or "Current" or "Previous")))
                throw InvalidConfiguration();

            loaded.Add(LoadCertificate(section.GetSection("Current"), ring, current: true));
            var previous = section.GetSection("Previous").GetChildren().ToArray();
            if (previous.Length > MaxPreviousCertificates ||
                previous.Where((child, index) => child.Key != index.ToString(System.Globalization.CultureInfo.InvariantCulture)).Any())
                throw InvalidConfiguration();

            foreach (var source in previous)
                loaded.Add(LoadCertificate(source, ring, current: false));

            if (loaded.Select(certificate => certificate.Thumbprint).Distinct(StringComparer.OrdinalIgnoreCase).Count() != loaded.Count)
                throw InvalidConfiguration();

            return new DataProtectionCertificateConfiguration(loaded.ToArray());
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or
                                           CryptographicException or ArgumentException or NotSupportedException or
                                           System.Security.SecurityException or XmlException or InvalidOperationException)
        {
            foreach (var certificate in loaded)
                certificate.Dispose();
            // Configuration diagnostics never contain secret values, paths,
            // certificate identifiers, key XML or nested exception messages.
            throw InvalidConfiguration();
        }
    }

    internal void Configure(IDataProtectionBuilder builder) =>
        builder.ProtectKeysWithCertificate(_certificates[0])
            .UnprotectKeysWithAnyCertificate(_certificates);

    public void Dispose()
    {
        foreach (var certificate in _certificates)
            certificate.Dispose();
    }

    private static X509Certificate2 LoadCertificate(IConfigurationSection source, string ring, bool current)
    {
        if (source.GetChildren().Any(child => child.Key is not ("PfxFile" or "PasswordFile")))
            throw InvalidConfiguration();

        var pfxPath = ValidateSource(source["PfxFile"], ring);
        var passwordPath = ValidateSource(source["PasswordFile"], ring);
        if (string.Equals(pfxPath, passwordPath, OperatingSystem.IsWindows()
                ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal))
            throw InvalidConfiguration();

        var pfx = ReadBounded(pfxPath, MaxCertificateBytes);
        try
        {
            var passwordBytes = ReadBounded(passwordPath, MaxPasswordBytes);
            try
            {
                var password = new UTF8Encoding(false, true).GetString(passwordBytes);
                if (password.EndsWith("\r\n", StringComparison.Ordinal))
                    password = password[..^2];
                else if (password.EndsWith('\n'))
                    password = password[..^1];
                if (password.Length == 0 || password.Any(character => char.IsControl(character) || character == '\uFEFF'))
                    throw InvalidConfiguration();

                var certificates = X509CertificateLoader.LoadPkcs12Collection(
                    pfx, password, X509KeyStorageFlags.EphemeralKeySet);
                try
                {
                    if (certificates.Count != 1)
                        throw InvalidConfiguration();
                    var certificate = certificates[0];
                    using var rsa = certificate.GetRSAPrivateKey();
                    if (rsa is null || rsa.KeySize < 2048)
                        throw InvalidConfiguration();
                    var now = DateTime.UtcNow;
                    if (current && (certificate.NotBefore.ToUniversalTime() > now ||
                                    certificate.NotAfter.ToUniversalTime() <= now))
                        throw InvalidConfiguration();
                    var usage = certificate.Extensions.OfType<X509KeyUsageExtension>().SingleOrDefault();
                    if (usage is not null && !usage.KeyUsages.HasFlag(X509KeyUsageFlags.KeyEncipherment))
                        throw InvalidConfiguration();
                    return certificate;
                }
                catch
                {
                    foreach (var certificate in certificates)
                        certificate.Dispose();
                    throw;
                }
            }
            finally
            {
                CryptographicOperations.ZeroMemory(passwordBytes);
            }
        }
        finally
        {
            CryptographicOperations.ZeroMemory(pfx);
        }
    }

    private static string ValidateSource(string? value, string ring)
    {
        if (string.IsNullOrWhiteSpace(value) || !Path.IsPathFullyQualified(value))
            throw InvalidConfiguration();
        var path = Path.GetFullPath(value);
        var relative = Path.GetRelativePath(ring, path);
        if (!Path.IsPathFullyQualified(relative) && relative != ".." &&
            !relative.StartsWith(".." + Path.DirectorySeparatorChar, StringComparison.Ordinal))
            throw InvalidConfiguration();

        var attributes = File.GetAttributes(path);
        if ((attributes & (FileAttributes.Directory | FileAttributes.ReparsePoint | FileAttributes.Device)) != 0)
            throw InvalidConfiguration();
        if (!OperatingSystem.IsWindows() &&
            (File.GetUnixFileMode(path) & (UnixFileMode.GroupRead | UnixFileMode.GroupWrite |
                UnixFileMode.GroupExecute | UnixFileMode.OtherRead | UnixFileMode.OtherWrite |
                UnixFileMode.OtherExecute)) != 0)
            throw InvalidConfiguration();
        return path;
    }

    private static byte[] ReadBounded(string path, int limit)
    {
        var length = new FileInfo(path).Length;
        if (length <= 0 || length > limit)
            throw InvalidConfiguration();
        var buffer = new byte[limit + 1];
        try
        {
            using var stream = File.OpenRead(path);
            var count = stream.ReadAtLeast(buffer, buffer.Length, throwOnEndOfStream: false);
            if (count <= 0 || count > limit)
                throw InvalidConfiguration();
            return buffer.AsSpan(0, count).ToArray();
        }
        finally
        {
            CryptographicOperations.ZeroMemory(buffer);
        }
    }

    private static void RequireEncryptedExistingRing(string ring)
    {
        if (!Directory.Exists(ring))
            return;
        // Do not silently mix an existing plaintext key ring with encrypted
        // future keys. A school-authorized migration is a separate operation.
        foreach (var path in Directory.EnumerateFiles(ring, "*.xml", SearchOption.TopDirectoryOnly))
        {
            using var reader = XmlReader.Create(path, new XmlReaderSettings
            {
                DtdProcessing = DtdProcessing.Prohibit,
                XmlResolver = null,
                MaxCharactersInDocument = 1024 * 1024
            });
            var document = XDocument.Load(reader);
            if (document.Root?.Name.LocalName == "revocation")
                continue;
            if (document.Root?.Name.LocalName != "key" ||
                !document.Descendants().Any(element => element.Name.LocalName == "encryptedSecret") ||
                document.Descendants().Any(element => element.Name.LocalName == "masterKey"))
                throw InvalidConfiguration();
        }
    }

    private static InvalidOperationException InvalidConfiguration() =>
        new("Data Protection certificate encryption configuration is invalid.");
}
