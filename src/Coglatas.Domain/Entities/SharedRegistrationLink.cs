using System.Text.Json.Serialization;
using Coglatas.Domain.Common;

namespace Coglatas.Domain.Entities;

/// <summary>Bounded, reusable enrollment for new ordinary accounts, not a recipient-bound Invite.</summary>
public sealed class SharedRegistrationLink : AuditableEntity, ITenantEntity
{
    public const int MaximumRegistrations = 500;
    public const int MaximumValidityDays = 30;

    private SharedRegistrationLink(Guid tenantId, Guid workspaceId, Guid issuedByUserId, string tokenHash,
        int registrationLimit, DateTimeOffset issuedAtUtc, DateTimeOffset expiresAtUtc)
    {
        TenantId = tenantId;
        WorkspaceId = workspaceId;
        IssuedByUserId = issuedByUserId;
        TokenHash = tokenHash;
        RegistrationLimit = registrationLimit;
        IssuedAtUtc = issuedAtUtc;
        ExpiresAtUtc = expiresAtUtc;
    }

    public Guid TenantId { get; set; }
    public Guid WorkspaceId { get; private set; }
    public Guid IssuedByUserId { get; private set; }
    [JsonIgnore]
    public string TokenHash { get; private set; }
    public DateTimeOffset IssuedAtUtc { get; private set; }
    public DateTimeOffset ExpiresAtUtc { get; private set; }
    public DateTimeOffset? RevokedAtUtc { get; private set; }
    public int RegistrationLimit { get; private set; }
    public int RegistrationCount { get; private set; }
    public bool EnableOwnSurveyAuthoring { get; private set; }
    public long VersionNo { get; private set; } = 1;

    public static bool AreValidSettings(int registrationLimit, int validForDays) =>
        registrationLimit is >= 1 and <= MaximumRegistrations &&
        validForDays is >= 1 and <= MaximumValidityDays;

    public static SharedRegistrationLink? Create(Guid tenantId, Guid workspaceId, Guid issuedByUserId,
        string tokenHash, int registrationLimit, int validForDays, DateTimeOffset now,
        bool enableOwnSurveyAuthoring = false)
    {
        if (tenantId == Guid.Empty || workspaceId == Guid.Empty || issuedByUserId == Guid.Empty ||
            tokenHash is not { Length: 64 } ||
            !tokenHash.All(character => character is >= '0' and <= '9' or >= 'A' and <= 'F') ||
            !AreValidSettings(registrationLimit, validForDays))
            return null;

        var utc = now.ToUniversalTime();
        return new SharedRegistrationLink(tenantId, workspaceId, issuedByUserId, tokenHash,
            registrationLimit, utc, utc.AddDays(validForDays))
        {
            EnableOwnSurveyAuthoring = enableOwnSurveyAuthoring
        };
    }

    private bool IsOpen(DateTimeOffset now) =>
        RevokedAtUtc is null && now >= IssuedAtUtc && now < ExpiresAtUtc;

    public bool CanRegister(DateTimeOffset now) => IsOpen(now) && RegistrationCount < RegistrationLimit;

    public bool TryConsume(DateTimeOffset now)
    {
        if (!CanRegister(now) || VersionNo == long.MaxValue) return false;
        RegistrationCount++;
        VersionNo++;
        return true;
    }

    /// <summary>Settings are relative to edit time; never discard consumed capacity or reopen a closed link.</summary>
    public bool TryChangeSettings(long expectedVersionNo, int registrationLimit, int validForDays, DateTimeOffset now,
        bool? enableOwnSurveyAuthoring = null)
    {
        if (VersionNo != expectedVersionNo || VersionNo == long.MaxValue || !IsOpen(now) ||
            !AreValidSettings(registrationLimit, validForDays) || registrationLimit < RegistrationCount)
            return false;

        RegistrationLimit = registrationLimit;
        ExpiresAtUtc = now.ToUniversalTime().AddDays(validForDays);
        if (enableOwnSurveyAuthoring.HasValue)
            EnableOwnSurveyAuthoring = enableOwnSurveyAuthoring.Value;
        VersionNo++;
        return true;
    }

    public bool TryRevoke(long expectedVersionNo, DateTimeOffset now)
    {
        if (VersionNo != expectedVersionNo || VersionNo == long.MaxValue ||
            RevokedAtUtc.HasValue || now < IssuedAtUtc)
            return false;

        RevokedAtUtc = now.ToUniversalTime();
        VersionNo++;
        return true;
    }
}
