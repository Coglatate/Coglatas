using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

namespace Coglatas.Web.SurveyFeedback;

/// <summary>
/// Executes a bounded page of a requester's existing durable exports within
/// the actual authenticated HTTP request. This is a host composition, not
/// a background identity provider, public route, or enrollment mechanism.
/// </summary>
public sealed class FeedbackExportSessionWorkRunner(FeedbackCsvService exports,
    AppDbContext discoveryContext, CurrentTenantService tenant, ICurrentUser caller,
    IHttpContextAccessor http, IServiceScopeFactory scopes, IClock clock)
{
    private int _running;

    public async Task<Result<FeedbackExportWorkPageResult>> RunPageAsync(Guid anchorId,
        TimeSpan lease, int maximumAttempts, FeedbackExportPendingWorkPosition? after,
        int limit, CancellationToken cancellationToken)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(lease, TimeSpan.FromTicks(10));
        ArgumentOutOfRangeException.ThrowIfLessThan(maximumAttempts, 1);
        ArgumentOutOfRangeException.ThrowIfLessThan(limit, 1);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(limit, 100);
        cancellationToken.ThrowIfCancellationRequested();

        if (http.HttpContext is not { } request || !caller.IsAuthenticated ||
            caller.UserId is not { } requester || requester == Guid.Empty ||
            caller.SessionId is not { } session || session == Guid.Empty ||
            !tenant.IsAvailable || tenant.IsPlatformScope || tenant.TenantId == Guid.Empty ||
            tenant.TenantSlug is not { Length: > 0 } slug || anchorId == Guid.Empty)
            return Unavailable();

        var tenantId = tenant.TenantId;
        bool IsBound() => ReferenceEquals(http.HttpContext, request) &&
            caller.IsAuthenticated && caller.UserId == requester && caller.SessionId == session &&
            tenant.IsAvailable && !tenant.IsPlatformScope && tenant.TenantId == tenantId &&
            string.Equals(tenant.TenantSlug, slug, StringComparison.Ordinal);

        if (Interlocked.Exchange(ref _running, 1) != 0)
            throw new InvalidOperationException("The export work runner already has an active page.");

        try
        {
            using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken,
                request.RequestAborted);
            var token = lifetime.Token;
            token.ThrowIfCancellationRequested();

            // Derive authority from the protected anchor and the real caller,
            // never from a posted tenant, requester, session, or continuation.
            var anchor = await exports.FindStoredKeyAsync(anchorId, token);
            token.ThrowIfCancellationRequested();
            if (!IsBound() || !anchor.IsSuccess || anchor.Value is not { } key ||
                key.TenantId != tenantId || key.RequesterId != requester || key.ExportRequestId != anchorId)
                return Unavailable();

            var factory = new SessionAttemptFactory(scopes, IsBound, tenantId, slug,
                requester, session, discoveryContext.ContextId.InstanceId);
            var page = new FeedbackExportWorkPage(new EfFeedbackExportPendingWork(discoveryContext, clock), factory);
            var receipt = await page.RunPageAsync(tenantId, requester, lease, maximumAttempts,
                after, limit, token);
            token.ThrowIfCancellationRequested();

            // The anchor's current persisted authority must still hold before
            // the host receives a receipt. Earlier durable work is not undone.
            var final = await exports.FindStoredKeyAsync(anchorId, token);
            token.ThrowIfCancellationRequested();
            return IsBound() && final.IsSuccess && final.Value == key
                ? Result<FeedbackExportWorkPageResult>.Success(receipt)
                : Unavailable();
        }
        finally
        {
            Volatile.Write(ref _running, 0);
        }
    }

    private static Result<FeedbackExportWorkPageResult> Unavailable() =>
        Result<FeedbackExportWorkPageResult>.Failure(
            new ApplicationErrorDetail("NotFound", "The export is no longer available."));

    private sealed class SessionAttemptFactory(IServiceScopeFactory scopes, Func<bool> isBound,
        Guid tenantId, string slug, Guid requester, Guid session, Guid discoveryContextId)
        : IFeedbackExportWorkAttemptScopeFactory
    {
        private readonly HashSet<Guid> _contexts = [];

        public async Task<IFeedbackExportWorkAttemptScope> OpenAsync(FeedbackExportExecutionKey key,
            CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            if (!isBound() || key.TenantId != tenantId || key.RequesterId != requester)
                throw new InvalidOperationException("The export attempt does not belong to the live request.");

            var scope = scopes.CreateAsyncScope();
            try
            {
                var services = scope.ServiceProvider;
                var actualCaller = services.GetRequiredService<ICurrentUser>();
                if (!actualCaller.IsAuthenticated || actualCaller.UserId != requester ||
                    actualCaller.SessionId != session || !isBound())
                    throw new InvalidOperationException("The export attempt caller changed.");

                // Bind only the validated tenant. Do not create an identity or
                // replace the ambient principal/session. The executor rechecks
                // persisted membership, capability, session and source.
                services.GetRequiredService<CurrentTenantService>().SetTenant(tenantId, slug);
                var context = services.GetRequiredService<AppDbContext>().ContextId.InstanceId;
                if (context == discoveryContextId || !_contexts.Add(context))
                    throw new InvalidOperationException("The export attempt requires a fresh database context.");

                var executor = services.GetRequiredService<FeedbackExportWorkExecutor>();
                return new SessionAttempt(scope, executor, key);
            }
            catch
            {
                await scope.DisposeAsync();
                throw;
            }
        }
    }

    private sealed class SessionAttempt(AsyncServiceScope scope, FeedbackExportWorkExecutor executor,
        FeedbackExportExecutionKey key) : IFeedbackExportWorkAttemptScope
    {
        public Task<FeedbackExportAttemptOutcome> RunOnceAsync(TimeSpan lease, int maximumAttempts,
            CancellationToken token) => executor.RunOnceAsync(key, lease, maximumAttempts, token);

        public ValueTask DisposeAsync() => scope.DisposeAsync();
    }
}
