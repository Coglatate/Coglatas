using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Serialization;
using Coglatas.Application.Common.Interfaces;

namespace Coglatas.Application.MembershipAdmission;

/// <summary>
/// A one-time issuance result. The raw value may be returned only to the
/// authorized issuing operation after durable commit. Neither value is a log field.
/// </summary>
public sealed class WorkspaceAdmissionCredential
{
    internal WorkspaceAdmissionCredential(string token, string hash)
    {
        Token = token;
        Hash = hash;
    }

    [JsonIgnore]
    public string Token { get; }

    [JsonIgnore]
    public string Hash { get; }

    public override string ToString() => nameof(WorkspaceAdmissionCredential);
}

/// <summary>
/// Separate namespace from recipient-bound Invite credentials. Candidate utility,
/// not a token lookup, session, rate limit or authorization implementation.
/// </summary>
public sealed class WorkspaceAdmissionCredentials(ITokenHasher tokenHasher)
{
    private const string HashContext = "workspace-admission:v1:";
    private const int TokenLength = 64;

    public WorkspaceAdmissionCredential Issue()
    {
        var token = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32));
        return new WorkspaceAdmissionCredential(token, tokenHasher.HashToken(HashContext + token));
    }

    public string? HashForLookup(string? token) =>
        IsCanonicalToken(token) ? tokenHasher.HashToken(HashContext + token) : null;

    public bool Matches(string? token, string? storedHash)
    {
        if (!IsCanonicalHash(storedHash))
            return false;

        var candidate = HashForLookup(token);
        return candidate is not null && CryptographicOperations.FixedTimeEquals(
            Encoding.UTF8.GetBytes(candidate), Encoding.UTF8.GetBytes(storedHash!));
    }

    public static bool IsCanonicalToken(string? token) =>
        token is { Length: TokenLength } && token.All(character =>
            character is >= '0' and <= '9' or >= 'a' and <= 'f');

    public static bool IsCanonicalHash(string? value) =>
        value is { Length: TokenLength } && value.All(IsUpperHex);

    private static bool IsUpperHex(char character) =>
        character is >= '0' and <= '9' or >= 'A' and <= 'F';
}
