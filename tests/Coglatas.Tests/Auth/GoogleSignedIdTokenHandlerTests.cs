using System.IdentityModel.Tokens.Jwt;
using System.Security.Cryptography;
using Coglatas.Application.Auth;
using Coglatas.Web.Security;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;

namespace Coglatas.Tests.Auth;

public sealed class GoogleSignedIdTokenHandlerTests
{
    [Theory]
    [InlineData("valid", true)]
    [InlineData("unsigned", false)]
    [InlineData("wrong-key", false)]
    [InlineData("wrong-algorithm", false)]
    public async Task CodeFlowRequiresVerifiedRs256EvenWhenFrameworkAllowsUnsignedTokens(
        string scenario, bool expected)
    {
        using var signingRsa = RSA.Create(2048);
        using var wrongRsa = RSA.Create(2048);
        var trustedKey = new RsaSecurityKey(signingRsa) { KeyId = "synthetic-google-key" };
        var wrongKey = new RsaSecurityKey(wrongRsa) { KeyId = trustedKey.KeyId };
        var now = DateTimeOffset.UtcNow;
        var payload = new JwtPayload
        {
            ["iss"] = FederatedIdentityAdmission.GoogleIssuer,
            ["sub"] = "synthetic-subject",
            ["aud"] = "synthetic-client",
            ["iat"] = now.ToUnixTimeSeconds(),
            ["nbf"] = now.AddSeconds(-10).ToUnixTimeSeconds(),
            ["exp"] = now.AddMinutes(5).ToUnixTimeSeconds()
        };
        var jwt = scenario == "unsigned"
            ? Base64UrlEncoder.Encode("""{"alg":"none","typ":"JWT"}""") + "." + payload.Base64UrlEncode() + "."
            : new JwtSecurityTokenHandler().WriteToken(new JwtSecurityToken(
                new JwtHeader(new SigningCredentials(
                    scenario == "wrong-key" ? wrongKey : trustedKey,
                    scenario == "wrong-algorithm" ? SecurityAlgorithms.RsaSha384 : SecurityAlgorithms.RsaSha256)),
                payload));
        var parameters = new TokenValidationParameters
        {
            RequireSignedTokens = false,
            ValidateIssuerSigningKey = true,
            IssuerSigningKey = trustedKey,
            ValidateIssuer = true,
            ValidIssuer = FederatedIdentityAdmission.GoogleIssuer,
            ValidateAudience = true,
            ValidAudience = "synthetic-client",
            ValidateLifetime = true,
            RequireExpirationTime = true
        };

        var result = await new GoogleSignedIdTokenHandler().ValidateTokenAsync(jwt, parameters);

        Assert.Equal(expected, result.IsValid);
        Assert.False(parameters.RequireSignedTokens);
        if (expected)
        {
            var validated = Assert.IsType<JsonWebToken>(result.SecurityToken);
            Assert.NotNull(validated.SigningKey);
            Assert.Equal(SecurityAlgorithms.RsaSha256, validated.Alg);
        }
        else
        {
            Assert.NotNull(result.Exception);
        }
    }
}
