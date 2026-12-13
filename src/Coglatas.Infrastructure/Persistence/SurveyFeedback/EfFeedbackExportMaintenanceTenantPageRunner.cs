using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Enums;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Infrastructure.Persistence.SurveyFeedback;

/// <summary>
/// Trusted host boundary. Independently authorize the exact tenant for
/// discovery and the exact tenant/requester for maintenance. Return a fresh,
/// non-pooled, tenant-bound context owned by the caller, or null for a known
/// unavailable authority. Never return a platform context, a context from
/// the request pipeline, or a previously supplied context. Unknown failures
/// must propagate. A context is not permission to read feedback sources.
/// </summary>
public interface IFeedbackExportMaintenanceContextFactory
{
    Task<AppDbContext?> TryOpenTenantAsync(Guid tenantId, CancellationToken token);
    Task<AppDbContext?> TryOpenRequesterAsync(FeedbackExportMaintenanceScopePosition position, CancellationToken token);
}

/// <summary>
/// Compose the native PostgreSQL maintenance adapters and dispatcher for an
/// explicitly authorized tenant page. A host must supply actual maintenance
/// authority and the trusted claim-storage provider. No production service
/// registration or unattended feedback source authority is provided here.
/// </summary>
public sealed class EfFeedbackExportMaintenanceTenantPageRunner(
    IFeedbackExportMaintenanceContextFactory contexts, IClock clock, IFeedbackExportClaimStorage storage)
    : IFeedbackExportMaintenanceTenantPageRunner
{
    public async Task<FeedbackExportMaintenanceDispatchResult?> TryRunPageAsync(
        FeedbackExportMaintenanceCyclePolicy policy, FeedbackExportMaintenanceDispatchPosition? after,
        CancellationToken token)
    {
        ArgumentNullException.ThrowIfNull(policy);
        ArgumentOutOfRangeException.ThrowIfLessThan(policy.MaximumAttempts, 1);
        ValidateLimit(policy.ScopeLimit);
        ValidateLimit(policy.ReconciliationLimit);
        ValidateLimit(policy.CleanupLimit);
        ValidateLimit(policy.PagesPerCycle);
        if (policy.TenantId == Guid.Empty)
            throw new ArgumentException("The maintenance page requires an explicit tenant.", nameof(policy));
        if (after is { } position &&
            (position.Scope.TenantId != policy.TenantId || position.Scope.RequesterId == Guid.Empty ||
             position.Scope.MaximumAttempts != policy.MaximumAttempts ||
             (position.CleanupAfter is { } claim &&
                (claim.Key is not { } key || key.TenantId != policy.TenantId ||
                 key.RequesterId != position.Scope.RequesterId || key.ExportRequestId == Guid.Empty ||
                 claim.ClaimToken == Guid.Empty))))
            throw new ArgumentException("The maintenance continuation does not match the page policy.", nameof(after));

        token.ThrowIfCancellationRequested();
        if (System.Transactions.Transaction.Current is not null)
            throw new InvalidOperationException("Maintenance requires an isolated unit of work.");

        await using var reader = await contexts.TryOpenTenantAsync(policy.TenantId, token);
        token.ThrowIfCancellationRequested();
        if (reader is null)
            return null;
        RequireFreshContext(reader, policy.TenantId);
        if (!await IsActiveTenantAsync(reader, policy.TenantId, token))
            return null;

        var scopeFactory = new RequesterScopes(contexts, clock, storage, reader, policy);
        var dispatch = new FeedbackExportMaintenanceDispatch(new EfFeedbackExportMaintenanceScopes(reader, clock), scopeFactory);
        var page = await dispatch.RunPageAsync(policy.TenantId, policy.MaximumAttempts,
            policy.ScopeLimit, policy.ReconciliationLimit, policy.CleanupLimit, after, token);
        token.ThrowIfCancellationRequested();

        // Tenant state may change during the page. An unavailable tenant
        // after dispatch is not an empty successful page or a rollback claim.
        var active = await IsActiveTenantAsync(reader, policy.TenantId, token);
        token.ThrowIfCancellationRequested();
        return active ? page : null;
    }

    private static Task<bool> IsActiveTenantAsync(AppDbContext db, Guid tenantId, CancellationToken token) =>
        db.Tenants.AsNoTracking().AnyAsync(tenant =>
            tenant.Id == tenantId && tenant.Status == TenantStatus.Active && tenant.DeletedAt == null, token);

    private static void RequireFreshContext(AppDbContext db, Guid tenantId)
    {
        if (db.ActiveTenantId != tenantId || !db.Database.IsNpgsql() ||
            db.Database.CurrentTransaction is not null || db.ChangeTracker.Entries().Any() ||
            System.Transactions.Transaction.Current is not null)
            throw new InvalidOperationException("The maintenance context must be a fresh isolated PostgreSQL tenant context.");
    }

    private static void ValidateLimit(int value)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(value, 1);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(value, 100);
    }

    private sealed class RequesterScopes(IFeedbackExportMaintenanceContextFactory contexts, IClock clock,
        IFeedbackExportClaimStorage storage, AppDbContext reader, FeedbackExportMaintenanceCyclePolicy policy)
        : IFeedbackExportMaintenanceScopeFactory
    {
        private readonly HashSet<Guid> _opened = [reader.ContextId.InstanceId];

        public async Task<IFeedbackExportMaintenanceScope?> TryOpenAsync(
            FeedbackExportMaintenanceScopePosition position, CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            if (position.TenantId != policy.TenantId || position.RequesterId == Guid.Empty ||
                position.MaximumAttempts != policy.MaximumAttempts)
                throw new InvalidOperationException("The requester scope does not match the maintenance page.");

            var db = await contexts.TryOpenRequesterAsync(position, token);
            if (db is null)
            {
                token.ThrowIfCancellationRequested();
                return null;
            }

            // The discovery reader is still owned by the outer page. Never
            // dispose it from a requester scope, even for a malformed factory.
            if (ReferenceEquals(db, reader))
                throw new InvalidOperationException("The discovery context cannot be reused for maintenance.");

            try
            {
                token.ThrowIfCancellationRequested();
                if (!_opened.Add(db.ContextId.InstanceId))
                    throw new InvalidOperationException("A maintenance context cannot be reused within a page.");
                RequireFreshContext(db, position.TenantId);
                if (await IsActiveTenantAsync(db, position.TenantId, token))
                {
                    token.ThrowIfCancellationRequested();
                    var pass = new FeedbackExportMaintenancePass(new EfFeedbackExportWorkReconciliation(db, clock),
                        new FeedbackExportCleanupSweep(new EfFeedbackExportRetiredClaims(db),
                            new FeedbackExportClaimCleanup(new EfFeedbackExportCleanupInventory(db, clock), storage)),
                        new EfFeedbackExportQueueHealth(db, clock));
                    return new Scope(db, pass, position);
                }
            }
            catch
            {
                await db.DisposeAsync();
                throw;
            }

            await db.DisposeAsync();
            token.ThrowIfCancellationRequested();
            return null;
        }
    }

    private sealed class Scope(AppDbContext db, FeedbackExportMaintenancePass pass,
        FeedbackExportMaintenanceScopePosition position) : IFeedbackExportMaintenanceScope
    {
        public Task<FeedbackExportMaintenancePassResult> RunAsync(int maximumAttempts, int reconciliationLimit,
            int cleanupLimit, FeedbackExportRetiredClaim? cleanupAfter, CancellationToken token)
        {
            if (maximumAttempts != position.MaximumAttempts)
                throw new InvalidOperationException("The maintenance scope retry policy changed.");
            return pass.RunAsync(position.TenantId, position.RequesterId, maximumAttempts, reconciliationLimit,
                cleanupLimit, cleanupAfter, token);
        }

        public ValueTask DisposeAsync() => db.DisposeAsync();
    }
}
