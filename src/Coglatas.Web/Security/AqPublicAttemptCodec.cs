using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using Coglatas.Application.Forms.PublicSurveys;
using Microsoft.AspNetCore.DataProtection;

namespace Coglatas.Web.Security;

public sealed class AqPublicAttemptCodec(IDataProtectionProvider provider) : IAqPublicAttemptCodec
{
    private static readonly JsonSerializerOptions BindingJson = new()
    {
        AllowDuplicateProperties = false,
        RespectRequiredConstructorParameters = true,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow
    };

    private readonly IDataProtector _protector = provider.CreateProtector("Coglatas.Aq.PublicAttempt.v1");

    public string Protect(AqPublicAttemptBinding binding) => _protector.Protect(JsonSerializer.Serialize(binding, BindingJson));

    public AqPublicAttemptBinding? Unprotect(string reference)
    {
        if (reference.Length is < 1 or > AqPublicSurveyService.MaximumAttemptReferenceLength)
            return null;
        try
        {
            return JsonSerializer.Deserialize<AqPublicAttemptBinding>(_protector.Unprotect(reference), BindingJson);
        }
        catch (Exception exception) when (exception is CryptographicException or FormatException or JsonException)
        {
            return null;
        }
    }
}
