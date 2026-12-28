using System.Security.Cryptography;
using System.Text.Json;
using Coglatas.Application.Forms.SurveyManagement;
using Microsoft.AspNetCore.DataProtection;

namespace Coglatas.Web.Security;

public sealed class AqHeaderReviewCodec(IDataProtectionProvider provider) : IAqHeaderReviewCodec
{
    private readonly IDataProtector _protector = provider.CreateProtector("Coglatas.Aq.WorkspaceHeaderReview.v1");

    public string Protect(string reviewDigest, DateTimeOffset expiresUtc) =>
        _protector.Protect(JsonSerializer.Serialize(new Review(reviewDigest, expiresUtc)));

    public string? Unprotect(string protectedReview, DateTimeOffset now)
    {
        if (protectedReview.Length is < 32 or > 1024)
            return null;
        try
        {
            var review = JsonSerializer.Deserialize<Review>(_protector.Unprotect(protectedReview));
            return review is not null && review.ExpiresUtc > now ? review.Digest : null;
        }
        catch (Exception error) when (error is CryptographicException or FormatException or JsonException)
        {
            return null;
        }
    }

    private sealed record Review(string Digest, DateTimeOffset ExpiresUtc);
}
