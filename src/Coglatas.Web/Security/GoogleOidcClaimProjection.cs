using System.Text.Json;
using Coglatas.Application.Auth;

namespace Coglatas.Web.Security;

/// <summary>
/// Projects the signed payload of a token already authenticated by the OIDC
/// handler. This is admission input only, never a token validator or HTTP DTO.
/// </summary>
public static class GoogleOidcClaimProjection
{
    public static VerifiedOidcIdentity? ProjectValidatedPayload(
        ReadOnlyMemory<byte> payload, Guid connectionId, Guid revision)
    {
        if (payload.Length is 0 or > 16384 || connectionId == Guid.Empty || revision == Guid.Empty)
            return null;

        try
        {
            using var document = JsonDocument.Parse(payload, new JsonDocumentOptions { MaxDepth = 16 });
            if (document.RootElement.ValueKind != JsonValueKind.Object) return null;

            var claims = new Dictionary<string, JsonElement>(StringComparer.Ordinal);
            foreach (var property in document.RootElement.EnumerateObject())
                if (!claims.TryAdd(property.Name, property.Value)) return null;

            if (!ReadString(claims, "iss", true, out var issuer) ||
                !ReadString(claims, "sub", true, out var subject) ||
                !ReadString(claims, "azp", false, out var authorizedParty) ||
                !ReadString(claims, "hd", true, out var domain) ||
                !ReadString(claims, "email", true, out var email) ||
                !ReadString(claims, "name", false, out var displayName) ||
                !claims.TryGetValue("email_verified", out var verified) ||
                verified.ValueKind != JsonValueKind.True ||
                !claims.TryGetValue("aud", out var audienceClaim))
                return null;

            var audience = audienceClaim.ValueKind switch
            {
                JsonValueKind.String => audienceClaim.GetString(),
                JsonValueKind.Array when audienceClaim.GetArrayLength() == 1 &&
                    audienceClaim[0].ValueKind == JsonValueKind.String => audienceClaim[0].GetString(),
                _ => null
            };

            if (string.IsNullOrWhiteSpace(audience) || issuer is null || subject is null)
                return null;

            return new VerifiedOidcIdentity(connectionId, issuer, subject, audience,
                authorizedParty, domain, email, true, displayName, revision);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private static bool ReadString(IReadOnlyDictionary<string, JsonElement> claims,
        string name, bool required, out string? value)
    {
        value = null;
        if (!claims.TryGetValue(name, out var claim)) return !required;
        if (claim.ValueKind != JsonValueKind.String) return false;
        value = claim.GetString();
        return !string.IsNullOrWhiteSpace(value);
    }
}
