using System.Net.Mail;
using Coglatas.Application.Common;

namespace Coglatas.Application.Auth;

/// <summary>
/// Server-owned, tenant-scoped configuration snapshot. Secret material belongs
/// to the host's protected configuration, never to this application contract.
/// </summary>
public sealed record FederatedConnection(
    Guid Id,
    Guid TenantId,
    string Issuer,
    string ClientId,
    IReadOnlyList<string>? AllowedHostedDomains,
    bool Enabled,
    Guid Revision);

/// <summary>
/// Internal adapter input, not an HTTP request DTO. The OIDC handler must first
/// verify signature, issuer, audience, expiry, nonce, state, PKCE and correlation,
/// bind the connection to the original challenge, and reject ambiguous claims.
/// Audience represents exactly one validated client ID.
/// </summary>
public sealed record VerifiedOidcIdentity(
    Guid ConnectionId,
    string Issuer,
    string Subject,
    string Audience,
    string? AuthorizedParty,
    string? HostedDomain,
    string? Email,
    bool EmailVerified,
    string? DisplayName,
    Guid ConnectionRevision);

/// <summary>
/// Provider-neutral global identity key. Subject is opaque and case-sensitive;
/// neither email nor a client ID is an account identifier.
/// </summary>
public sealed record FederatedIdentityKey(string Issuer, string Subject);

public sealed record FederatedIdentityLink(FederatedIdentityKey Key, Guid UserId);

/// <summary>
/// Transactional persistence boundary. The production implementation must read
/// current enabled connection configuration under a lock, serialize concurrent
/// resolution/creation of the same key including absent rows, and enforce a
/// unique (Issuer, Subject) constraint with ordinal subject semantics. All
/// changes participate in the caller's IUnitOfWork; Add must not commit.
/// </summary>
public interface IFederatedIdentityRepository
{
    /// <summary>
    /// Whether the sign-in use case can own its complete transaction and rollback.
    /// Reject caller-owned/ambient transactions and unrelated pending writes before any admission mutations.
    /// </summary>
    bool CanOwnSignInTransaction();

    Task<FederatedConnection?> GetConnectionForUpdateAsync(
        Guid connectionId, CancellationToken cancellationToken = default);

    Task<FederatedIdentityLink?> GetLinkForUpdateAsync(
        FederatedIdentityKey key, CancellationToken cancellationToken = default);

    Task AddLinkAsync(FederatedIdentityLink link, CancellationToken cancellationToken = default);

    /// <summary>Lock the exact current active membership until session issuance completes.</summary>
    Task<bool> HasActiveTenantMembershipForUpdateAsync(
        Guid tenantId, Guid userId, CancellationToken cancellationToken = default);

    /// <summary>Recognize only identity/email uniqueness conflicts, not unrelated database failures.</summary>
    bool IsIdentityConflict(Exception exception);

    /// <summary>Read the current persisted connection, link, account and originating Tenant authority for a bound session.</summary>
    Task<bool> IsFederatedSessionCurrentAsync(Guid sessionId, Guid userId, CancellationToken cancellationToken = default);
}

/// <summary>
/// Separate application use case: never expose it as an endpoint accepting
/// client-supplied claims. The host invokes it only after successful OIDC.
/// </summary>
public interface IFederatedAuthService
{
    Task<Result<LoginResponse>> SignInFederatedAsync(
        VerifiedOidcIdentity identity,
        string? inviteToken = null,
        CancellationToken cancellationToken = default);
}

/// <summary>
/// Admission checks in addition to, not in place of, protocol validation.
/// The first implementation deliberately admits only school Google connections.
/// Future providers require explicit provider-specific admission policies.
/// </summary>
public static class FederatedIdentityAdmission
{
    public const string GoogleIssuer = "https://accounts.google.com";

    public static FederatedIdentityKey? ResolveGoogleKey(
        FederatedConnection connection, VerifiedOidcIdentity identity)
    {
        if (!connection.Enabled ||
            connection.Id == Guid.Empty ||
            connection.TenantId == Guid.Empty ||
            connection.Id != identity.ConnectionId ||
            connection.Revision == Guid.Empty ||
            connection.Revision != identity.ConnectionRevision ||
            !string.Equals(connection.Issuer, GoogleIssuer, StringComparison.Ordinal) ||
            !IsGoogleIssuer(identity.Issuer) ||
            string.IsNullOrWhiteSpace(connection.ClientId) ||
            !string.Equals(connection.ClientId, identity.Audience, StringComparison.Ordinal) ||
            (identity.AuthorizedParty is not null &&
             !string.Equals(connection.ClientId, identity.AuthorizedParty, StringComparison.Ordinal)) ||
            string.IsNullOrEmpty(identity.Subject) ||
            identity.Subject.Length > 255 ||
            identity.Subject.Any(character => character < '!' || character > '~') ||
            string.IsNullOrWhiteSpace(identity.HostedDomain) ||
            Uri.CheckHostName(identity.HostedDomain) != UriHostNameType.Dns ||
            connection.AllowedHostedDomains is null ||
            !connection.AllowedHostedDomains.Any(domain =>
                !string.IsNullOrWhiteSpace(domain) &&
                string.Equals(domain, identity.HostedDomain, StringComparison.OrdinalIgnoreCase)) ||
            !identity.EmailVerified ||
            !IsValidEmail(identity.Email))
        {
            return null;
        }

        return new FederatedIdentityKey(GoogleIssuer, identity.Subject);
    }

    private static bool IsGoogleIssuer(string issuer) =>
        string.Equals(issuer, GoogleIssuer, StringComparison.Ordinal) ||
        string.Equals(issuer, "accounts.google.com", StringComparison.Ordinal);

    private static bool IsValidEmail(string? email)
    {
        if (string.IsNullOrWhiteSpace(email) || email.Length > 320)
        {
            return false;
        }

        return MailAddress.TryCreate(email, out var parsed) &&
            string.Equals(parsed.Address, email, StringComparison.OrdinalIgnoreCase);
    }
}
