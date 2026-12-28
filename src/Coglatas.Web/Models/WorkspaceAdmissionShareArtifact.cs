using Net.Codecrete.QrCodeGenerator;

namespace Coglatas.Web.Models;

/// <summary>
/// Candidate share artifact from a previously committed, authorized issuance.
/// This helper must not be exposed as an arbitrary URL-to-QR endpoint.
/// The origin must come from trusted deployment configuration, not a request header.
/// </summary>
public sealed class WorkspaceAdmissionShareArtifact
{
    private WorkspaceAdmissionShareArtifact(string url, string pngBase64)
    {
        Url = url;
        PngBase64 = pngBase64;
    }

    public string Url { get; }
    public string PngBase64 { get; }

    public override string ToString() => nameof(WorkspaceAdmissionShareArtifact);

    public static WorkspaceAdmissionShareArtifact Create(Uri trustedOrigin, string token)
    {
        ValidateTrustedOrigin(trustedOrigin);

        // Provisional wire format, independent of the credential implementation PR.
        if (token is not { Length: 64 } || !token.All(character =>
                character is >= '0' and <= '9' or >= 'a' and <= 'f'))
        {
            throw new ArgumentException("The admission credential is invalid.");
        }

        // The fragment is not transmitted in the initial HTTP request. The
        // eventual landing page must consume and remove it, and submit the
        // credential only in the qualified no-store admission command.
        var url = new Uri(trustedOrigin, "/app/join/workspace#token=" + token).AbsoluteUri;
        var png = QrCode.EncodeText(url, QrCode.Ecc.Medium)
            .ToPngBitmap(4, 8, QrCode.RgbColor(0, 0, 0), QrCode.RgbColor(255, 255, 255));
        return new WorkspaceAdmissionShareArtifact(url, Convert.ToBase64String(png));
    }

    public static void ValidateTrustedOrigin(Uri trustedOrigin)
    {
        ArgumentNullException.ThrowIfNull(trustedOrigin);
        if (!trustedOrigin.IsAbsoluteUri ||
            (trustedOrigin.Scheme != Uri.UriSchemeHttps &&
             !(trustedOrigin.Scheme == Uri.UriSchemeHttp && trustedOrigin.IsLoopback)) ||
            string.IsNullOrEmpty(trustedOrigin.Host) || trustedOrigin.UserInfo.Length != 0 ||
            trustedOrigin.AbsolutePath != "/" || trustedOrigin.Query.Length != 0 ||
            trustedOrigin.Fragment.Length != 0 || trustedOrigin.AbsoluteUri.Length > 256)
        {
            throw new ArgumentException("A trusted admission origin is required.");
        }
    }
}
