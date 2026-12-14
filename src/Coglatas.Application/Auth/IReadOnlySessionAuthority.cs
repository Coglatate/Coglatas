namespace Coglatas.Application.Auth;

/// <summary>
/// Internal authority observation, not a session use or a resource grant.
/// Resolve in a fresh scope for each observation; do not retain tracked
/// membership snapshots. An invalid result exposes no session metadata.
/// </summary>
public interface IReadOnlySessionAuthority
{
    Task<SessionAuthorityObservation> InspectAsync(
        Guid userId,
        Guid sessionId,
        Guid tenantId,
        CancellationToken cancellationToken = default);
}

public sealed record SessionAuthorityObservation(
    SessionValidationResult Validation,
    DateTimeOffset? ExpiresAt = null,
    bool IsFederated = false);
