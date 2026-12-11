using System.Security.Cryptography;
using System.Text;

namespace Coglatas.Web.Security;

/// <summary>
/// Resolves one operator-owned confidential-client secret at host startup.
/// The caller must check the feature gate before resolving either source.
/// </summary>
internal static class GoogleOidcClientSecret
{
    internal const string ValueKey = "Authentication:Google:ClientSecret";
    internal const string FileKey = "Authentication:Google:ClientSecretFile";
    private const int MaxFileBytes = 4096;

    internal static string? Resolve(IConfiguration configuration)
    {
        var direct = configuration[ValueKey];
        var path = configuration[FileKey];
        if (string.IsNullOrEmpty(path))
            return direct; // Preserve existing protected configuration providers.

        // Never silently choose between two sources or fall back on file error.
        if (!string.IsNullOrEmpty(direct) || !Path.IsPathFullyQualified(path))
            throw InvalidConfiguration();

        var bytes = new byte[MaxFileBytes + 1];
        try
        {
            // The length check also rejects empty/nonregular file sources in the
            // supported deployment. Bound the subsequent read independently.
            var length = new FileInfo(path).Length;
            if (length is <= 0 or > MaxFileBytes)
                throw InvalidConfiguration();
            using var stream = File.OpenRead(path);
            var count = stream.ReadAtLeast(bytes, bytes.Length, throwOnEndOfStream: false);
            if (count is <= 0 or > MaxFileBytes)
                throw InvalidConfiguration();
            var value = new UTF8Encoding(false, true).GetString(bytes, 0, count);
            // Permit a single conventional file terminator, not arbitrary
            // trimming or multiline content that changes credential bytes.
            if (value.EndsWith("\r\n", StringComparison.Ordinal))
                value = value[..^2];
            else if (value.EndsWith('\n'))
                value = value[..^1];
            if (value.Length == 0 || value.Any(c => char.IsWhiteSpace(c) || char.IsControl(c) || c == '\uFEFF'))
                throw InvalidConfiguration();
            return value;
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException
                                           or ArgumentException or NotSupportedException or System.Security.SecurityException)
        {
            // Never retain provider data, filesystem paths or original error text.
            throw InvalidConfiguration();
        }
        finally
        {
            CryptographicOperations.ZeroMemory(bytes);
        }
    }

    private static InvalidOperationException InvalidConfiguration() =>
        new("Google OIDC client secret configuration is invalid.");
}
