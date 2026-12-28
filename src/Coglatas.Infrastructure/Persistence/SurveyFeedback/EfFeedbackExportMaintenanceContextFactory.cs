using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.SurveyFeedback.Csv;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Infrastructure.Persistence.SurveyFeedback;

/// <summary>
/// An exact maintenance operation. A null requester and retry policy denote
/// tenant discovery only. A requester operation binds both values. This
/// value describes an authorization request; it does not grant authority.
/// </summary>
public readonly record struct FeedbackExportMaintenanceAuthorityTarget(
    Guid TenantId, Guid? RequesterId, int? MaximumAttempts);

/// <summary>
/// An affirmative decision from the trusted host authority. TenantSlug is
/// host-resolved metadata, not an alternate tenant identity.
/// </summary>
public sealed record FeedbackExportMaintenanceAuthorization(
    FeedbackExportMaintenanceAuthorityTarget Target, string TenantSlug);

/// <summary>
/// Evaluate current maintenance authority for the exact requested operation.
/// Null denotes known unavailable authority. Implementations must not infer
/// authority from the requester ID, retry policy, tenant state or discovery
/// results. Unknown failures propagate. No source access or user session
/// can be established by this maintenance-only decision.
/// </summary>
public interface IFeedbackExportMaintenanceAuthority
{
    Task<FeedbackExportMaintenanceAuthorization?> AuthorizeAsync(
        FeedbackExportMaintenanceAuthorityTarget target, CancellationToken token);
}

/// <summary>
/// Convert explicit, independently evaluated host authority into a fresh,
/// immutable tenant-bound context. The host supplies dedicated PostgreSQL
/// options and the authority evaluator. This factory is inactive until
/// explicitly composed; it never resolves a request-scoped context or
/// constructs a platform scope, user identity or session.
/// </summary>
public sealed class EfFeedbackExportMaintenanceContextFactory(
    DbContextOptions<AppDbContext> options, IFeedbackExportMaintenanceAuthority authority)
    : IFeedbackExportMaintenanceContextFactory
{
    public Task<AppDbContext?> TryOpenTenantAsync(Guid tenantId, CancellationToken token) =>
        TryOpenAsync(new FeedbackExportMaintenanceAuthorityTarget(tenantId, null, null), token);

    public Task<AppDbContext?> TryOpenRequesterAsync(FeedbackExportMaintenanceScopePosition position,
        CancellationToken token)
    {
        if (position.RequesterId == Guid.Empty)
            throw new ArgumentException("A maintenance requester must be explicit.", nameof(position));
        ArgumentOutOfRangeException.ThrowIfLessThan(position.MaximumAttempts, 1);
        return TryOpenAsync(new FeedbackExportMaintenanceAuthorityTarget(
            position.TenantId, position.RequesterId, position.MaximumAttempts), token);
    }

    private async Task<AppDbContext?> TryOpenAsync(FeedbackExportMaintenanceAuthorityTarget target,
        CancellationToken token)
    {
        if (target.TenantId == Guid.Empty)
            throw new ArgumentException("A maintenance tenant must be explicit.", nameof(target));
        token.ThrowIfCancellationRequested();
        RequireNoAmbientTransaction();

        var decision = await authority.AuthorizeAsync(target, token);
        token.ThrowIfCancellationRequested();
        RequireNoAmbientTransaction();
        if (decision is null)
            return null;
        if (decision.Target != target || string.IsNullOrWhiteSpace(decision.TenantSlug))
            throw new InvalidOperationException("Maintenance authority returned an invalid scope binding.");

        // Create rather than resolve or pool a context. The tenant binding
        // cannot be changed through ICurrentTenantAccessor. Database state
        // and source rights are still checked at their existing boundaries.
        var db = new AppDbContext(options, new MaintenanceTenant(target.TenantId, decision.TenantSlug));
        try
        {
            if (!db.Database.IsNpgsql())
                throw new InvalidOperationException("Maintenance requires dedicated PostgreSQL context options.");
            token.ThrowIfCancellationRequested();
            return db;
        }
        catch
        {
            await db.DisposeAsync();
            throw;
        }
    }

    private static void RequireNoAmbientTransaction()
    {
        if (System.Transactions.Transaction.Current is not null)
            throw new InvalidOperationException("Maintenance requires an isolated unit of work.");
    }

    private sealed record MaintenanceTenant(Guid TenantId, string TenantSlug) : ICurrentTenant
    {
        public bool IsAvailable => true;
        public bool IsPlatformScope => false;
    }
}
