using Coglatas.Application.Auth;

namespace Coglatas.Web.Models;

/// <summary>Share material returned only for a committed, authorized issuance.</summary>
public sealed class SharedRegistrationShareArtifact
{
    private SharedRegistrationShareArtifact(string url, string pngBase64)
    {
        Url = url;
        PngBase64 = pngBase64;
    }

    public string Url { get; }
    public string PngBase64 { get; }

    public override string ToString() => nameof(SharedRegistrationShareArtifact);

    public static SharedRegistrationShareArtifact? TryCreate(Uri? origin, string? allowedHosts, string token)
    {
        if (origin is null || !origin.IsAbsoluteUri) return null;
        var approved = (allowedHosts ?? string.Empty)
            .Split(';', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries)
            .Contains(origin.IdnHost, StringComparer.OrdinalIgnoreCase);
        if (!approved && !origin.IsLoopback) return null;

        try { WorkspaceAdmissionShareArtifact.ValidateTrustedOrigin(origin); }
        catch (ArgumentException) { return null; }

        if (token is not { Length: 64 } ||
            !token.All(character => character is >= '0' and <= '9' or >= 'a' and <= 'f'))
            return null;

        var url = new Uri(origin, "/app/register/invite#shared=" + token).AbsoluteUri;
        return new SharedRegistrationShareArtifact(url, Convert.ToBase64String(AqQrDocuments.Png(url)));
    }
}

/// <summary>Never include this creation-only response in metadata reads.</summary>
public sealed class SharedRegistrationIssuedResponse(SharedRegistrationLinkIssued issued,
    SharedRegistrationShareArtifact? share)
{
    public SharedRegistrationLinkMetadata Link { get; } = issued.Link;
    public string Token { get; } = issued.Token;
    public SharedRegistrationShareArtifact? Share { get; } = share;

    public override string ToString() => nameof(SharedRegistrationIssuedResponse);
}
