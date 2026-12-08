using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;

namespace Coglatas.Web.Security;

/// <summary>
/// Google-specific validation policy on the original token, before the framework
/// converts it to JwtSecurityToken. Retains the standard discovery/JWKS validator.
/// </summary>
internal sealed class GoogleSignedIdTokenHandler : JsonWebTokenHandler
{
    public GoogleSignedIdTokenHandler()
    {
        MapInboundClaims = false;
    }

    public override async Task<TokenValidationResult> ValidateTokenAsync(
        string token, TokenValidationParameters validationParameters)
    {
        // The OIDC handler permits unsigned ID tokens redeemed over its TLS
        // backchannel by default. The school pilot requires signed RS256 tokens
        // even in this flow. Do not mutate framework-owned validation settings.
        var strict = validationParameters.Clone();
        strict.RequireSignedTokens = true;
        strict.ValidateIssuerSigningKey = true;
        strict.ValidAlgorithms = [SecurityAlgorithms.RsaSha256];

        var result = await base.ValidateTokenAsync(token, strict);
        if (!result.IsValid)
            return result;

        if (result.SecurityToken is not JsonWebToken jwt ||
            jwt.SigningKey is null ||
            jwt.InnerToken is not null ||
            !string.Equals(jwt.Alg, SecurityAlgorithms.RsaSha256, StringComparison.Ordinal))
        {
            return new TokenValidationResult
            {
                IsValid = false,
                Exception = new SecurityTokenValidationException("External identity signature rejected.")
            };
        }

        return result;
    }
}
