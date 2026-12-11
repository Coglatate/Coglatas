using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Auth;

public sealed class UserSessionService(
    ISessionRepository sessions,
    ITenantRepository tenants,
    IAuditLogger auditLogger,
    IClock clock,
    IUnitOfWork unitOfWork,
    IFederatedIdentityRepository? federatedIdentities = null) : IUserSessionService, IReadOnlySessionAuthority
{
    private static readonly TimeSpan LastSeenUpdateInterval = TimeSpan.FromMinutes(5);

    public async Task<SessionValidationResult> ValidateSessionAsync(
        Guid userId,
        Guid sessionId,
        Guid? tenantId,
        bool requireActiveTenantMembership,
        CancellationToken cancellationToken = default)
    {
        var now = clock.UtcNow;
        var (session, validation) = await ReadAuthorityCoreAsync(
            userId, sessionId, tenantId, requireActiveTenantMembership, now, cancellationToken);
        if (session is null)
        {
            return await FailAsync(userId, validation.FailureReason ?? "SessionInvalid", cancellationToken);
        }

        if (!session.LastSeenAt.HasValue || now - session.LastSeenAt.Value >= LastSeenUpdateInterval)
        {
            var trackedSession = await sessions.GetByIdWithUserAsync(sessionId, cancellationToken);
            if (trackedSession is null)
            {
                return await FailAsync(userId, "SessionNotFound", cancellationToken);
            }

            trackedSession.LastSeenAt = now;
            await unitOfWork.SaveChangesAsync(cancellationToken);
        }

        return validation;
    }

    public async Task<SessionAuthorityObservation> InspectAsync(
        Guid userId, Guid sessionId, Guid tenantId, CancellationToken cancellationToken = default)
    {
        // Observation is deliberately not session activity. In particular it
        // does not touch LastSeenAt, save tracked entities or emit denial audits
        // on every polling cycle. Existing request/invocation validation
        // retains its original activity and audit contract.
        var (session, validation) = await ReadAuthorityCoreAsync(
            userId, sessionId, tenantId, true, clock.UtcNow, cancellationToken);
        return session is null
            ? new SessionAuthorityObservation(validation)
            : new SessionAuthorityObservation(validation, session.ExpiresAt, HasFederatedBinding(session));
    }

    private async Task<(Session? Session, SessionValidationResult Validation)> ReadAuthorityCoreAsync(
        Guid userId, Guid sessionId, Guid? tenantId, bool requireActiveTenantMembership,
        DateTimeOffset now, CancellationToken cancellationToken)
    {
        var session = await sessions.GetCurrentByIdWithUserAsync(sessionId, cancellationToken);
        if (session is null || session.UserId != userId)
        {
            return (null, SessionValidationResult.Failure("SessionNotFound"));
        }

        if (session.RevokedAt.HasValue)
        {
            return (null, SessionValidationResult.Failure("SessionRevoked"));
        }

        if (session.ExpiresAt <= now)
        {
            return (null, SessionValidationResult.Failure("SessionExpired"));
        }

        if (session.User is null || session.User.DeletedAt.HasValue || session.User.Status != UserStatus.Active)
        {
            return (null, SessionValidationResult.Failure("UserInactive"));
        }

        if (!session.MatchesAccountGeneration())
        {
            return (null, SessionValidationResult.Failure("SessionGenerationChanged"));
        }

        if (HasFederatedBinding(session) &&
            (federatedIdentities is null ||
             !await federatedIdentities.IsFederatedSessionCurrentAsync(sessionId, userId, cancellationToken)))
        {
            return (null, SessionValidationResult.Failure("FederatedSessionAuthorityChanged"));
        }

        if (requireActiveTenantMembership && tenantId.HasValue)
        {
            var membership = await tenants.GetTenantUserAsync(tenantId.Value, userId, cancellationToken);
            if (membership is null ||
                membership.Status != TenantUserStatus.Active ||
                membership.Tenant is null ||
                membership.Tenant.DeletedAt.HasValue ||
                membership.Tenant.Status != TenantStatus.Active)
            {
                return (null, SessionValidationResult.Failure("TenantMembershipInactive"));
            }
        }

        return (session, SessionValidationResult.Success(session.User.SystemRole));
    }

    private static bool HasFederatedBinding(Session session) =>
        session.FederatedConnectionId.HasValue || session.FederatedConnectionRevision.HasValue ||
        session.FederatedIssuer is not null || session.FederatedSubject is not null;

    public async Task<Result> RevokeSessionAsync(
        Guid sessionId,
        Guid? actorUserId,
        string reason,
        CancellationToken cancellationToken = default)
    {
        var targetSession = await sessions.GetByIdWithUserAsync(sessionId, cancellationToken);
        var revoked = await sessions.RevokeAsync(sessionId, clock.UtcNow, cancellationToken);
        if (revoked)
        {
            await LogRevocationAsync(
                actorUserId,
                targetSession?.UserId,
                sessionId,
                reason,
                1,
                cancellationToken);
            await unitOfWork.SaveChangesAsync(cancellationToken);
        }

        return Result.Success();
    }

    public async Task<Result<int>> RevokeUserSessionsAsync(
        Guid userId,
        Guid? actorUserId,
        string reason,
        Guid? exceptSessionId = null,
        CancellationToken cancellationToken = default)
    {
        var count = await sessions.RevokeUserSessionsAsync(userId, clock.UtcNow, exceptSessionId, cancellationToken);
        if (count > 0)
        {
            await LogRevocationAsync(
                actorUserId,
                userId,
                null,
                reason,
                count,
                cancellationToken);
        }

        await unitOfWork.SaveChangesAsync(cancellationToken);
        return Result<int>.Success(count);
    }

    private async Task<SessionValidationResult> FailAsync(
        Guid userId,
        string reason,
        CancellationToken cancellationToken)
    {
        await auditLogger.LogSecurityAsync(
            "SessionValidationFailure",
            "Session validation failed.",
            new Dictionary<string, object?>
            {
                ["userId"] = userId,
                ["reason"] = reason
            },
            SecurityEventSeverity.Warning,
            cancellationToken);
        await unitOfWork.SaveChangesAsync(cancellationToken);
        return SessionValidationResult.Failure(reason);
    }

    private async Task LogRevocationAsync(
        Guid? actorUserId,
        Guid? targetUserId,
        Guid? sessionId,
        string reason,
        int count,
        CancellationToken cancellationToken)
    {
        var metadata = new Dictionary<string, object?>
        {
            ["targetUserId"] = targetUserId,
            ["sessionId"] = sessionId,
            ["reason"] = reason,
            ["count"] = count
        };

        await auditLogger.LogAsync(new AuditLogEntry(
            actorUserId,
            "SessionRevoked",
            "Session",
            sessionId,
            "User session revoked.",
            Metadata: metadata), cancellationToken);
        await auditLogger.LogSecurityAsync(
            "SessionRevoked",
            "User session revoked.",
            metadata,
            cancellationToken: cancellationToken);
    }
}
