using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;

namespace Coglatas.Web.SurveyFeedback;

/// <summary>
/// Executes an exact attempt or bounded page of a requester's durable exports within
/// the actual authenticated HTTP request. This is a host composition, not
/// a background identity provider, public route, or enrollment mechanism.
/// </summary>
public sealed class FeedbackExportSessionWorkRunner(FeedbackCsvService exports,
    AppDbContext discoveryContext, CurrentTenantService tenant, ICurrentUser caller,
    IHttpContextAccessor http, IServiceScopeFactory scopes, IClock clock,
    IFeedbackExportRequestObservations? observations = null)
{
    private int _running;

    public Task<Result<FeedbackExportWorkPageResult>> RunPageAsync(Guid anchorId,
        TimeSpan lease, int maximumAttempts, FeedbackExportPendingWorkPosition? after,
        int limit, CancellationToken cancellationToken)
    {
        ValidatePolicy(lease, maximumAttempts);
        ArgumentOutOfRangeException.ThrowIfLessThan(limit, 1);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(limit, 100);
        return RunAuthorizedAsync(anchorId, token => exports.FindStoredKeyAsync(anchorId, token), (factory, key, token) =>
            new FeedbackExportWorkPage(new EfFeedbackExportPendingWork(discoveryContext, clock), factory)
                .RunPageAsync(key.TenantId, key.RequesterId, lease, maximumAttempts, after, limit, token),
            cancellationToken, receipt => observations?.RecordWorkPage(receipt with { Continuation = null }));
    }

    /// <summary>
    /// Attempt only the exact authorized stored export. Do not discover or
    /// process other requests, even for the same requester. An attempt
    /// observation is not a download grant or proof of current delivery rights.
    /// </summary>
    public Task<Result<FeedbackExportAttemptOutcome>> RunSingleAsync(Guid id, TimeSpan lease,
        int maximumAttempts, CancellationToken cancellationToken)
    {
        ValidatePolicy(lease, maximumAttempts);
        return RunAuthorizedAsync(id, token => exports.FindStoredKeyAsync(id, token), (factory, key, token) =>
            RunSingleAttemptAsync(factory, key, lease, maximumAttempts, token),
            cancellationToken, observations is null ? null : observations.RecordAttempt);
    }

    public Task<Result<FeedbackExportAttemptOutcome>> RunWorkspaceAsync(Guid formId, Guid id, TimeSpan lease,
        int maximumAttempts, CancellationToken cancellationToken)
    {
        ValidatePolicy(lease, maximumAttempts);
        return RunAuthorizedAsync(id, async token =>
        {
            var scope = await exports.FindWorkspaceStoredKeyAsync(formId, id, token);
            return scope.IsSuccess
                ? Result<FeedbackExportExecutionKey?>.Success(scope.Value)
                : Result<FeedbackExportExecutionKey?>.Failure(scope.ErrorDetail!);
        }, (factory, key, token) => RunSingleAttemptAsync(factory, key, lease, maximumAttempts, token),
            cancellationToken, observations is null ? null : observations.RecordAttempt);
    }

    private static void ValidatePolicy(TimeSpan lease, int maximumAttempts)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(lease, TimeSpan.FromTicks(10));
        ArgumentOutOfRangeException.ThrowIfLessThan(maximumAttempts, 1);
    }

    private static async Task<FeedbackExportAttemptOutcome> RunSingleAttemptAsync(
        IFeedbackExportWorkAttemptScopeFactory factory, FeedbackExportExecutionKey key, TimeSpan lease,
        int maximumAttempts, CancellationToken token)
    {
        FeedbackExportAttemptOutcome outcome;
        await using (var attempt = await factory.OpenAsync(key, token))
        {
            token.ThrowIfCancellationRequested();
            outcome = await attempt.RunOnceAsync(lease, maximumAttempts, token);
            token.ThrowIfCancellationRequested();
        }

        token.ThrowIfCancellationRequested();
        if (!Enum.IsDefined(outcome))
            throw new InvalidOperationException("The work attempt returned an unknown outcome.");
        return outcome;
    }

    private async Task<Result<T>> RunAuthorizedAsync<T>(Guid anchorId,
        Func<CancellationToken, Task<Result<FeedbackExportExecutionKey?>>> find,
        Func<SessionAttemptFactory, FeedbackExportExecutionKey, CancellationToken, Task<T>> execute,
        CancellationToken cancellationToken, Action<T>? observe)
    {
        cancellationToken.ThrowIfCancellationRequested();

        if (http.HttpContext is not { } request || !caller.IsAuthenticated ||
            caller.UserId is not { } requester || requester == Guid.Empty ||
            caller.SessionId is not { } session || session == Guid.Empty ||
            !tenant.IsAvailable || tenant.IsPlatformScope || tenant.TenantId == Guid.Empty ||
            tenant.TenantSlug is not { Length: > 0 } slug || anchorId == Guid.Empty)
            return Unavailable<T>();

        var tenantId = tenant.TenantId;
        bool IsBound() => ReferenceEquals(http.HttpContext, request) &&
            caller.IsAuthenticated && caller.UserId == requester && caller.SessionId == session &&
            tenant is { IsAvailable: true, IsPlatformScope: false } && tenant.TenantId == tenantId &&
            string.Equals(tenant.TenantSlug, slug, StringComparison.Ordinal);

        if (Interlocked.Exchange(ref _running, 1) != 0)
            throw new InvalidOperationException("The export work runner already has active work.");

        try
        {
            using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken,
                request.RequestAborted);
            var token = lifetime.Token;
            token.ThrowIfCancellationRequested();

            // Derive authority from the protected anchor and the real caller,
            // never from a posted tenant, requester, session, or continuation.
            var anchor = await find(token);
            token.ThrowIfCancellationRequested();
            if (!IsBound() || !anchor.IsSuccess || anchor.Value is not { } key ||
                key.TenantId != tenantId || key.RequesterId != requester || key.ExportRequestId != anchorId)
                return Unavailable<T>();

            var factory = new SessionAttemptFactory(scopes, IsBound, tenantId, slug,
                requester, session, discoveryContext.ContextId.InstanceId);
            var receipt = await execute(factory, key, token);
            token.ThrowIfCancellationRequested();

            // The anchor's current persisted authority must still hold before
            // the host receives a receipt. Earlier durable work is not undone.
            var final = await find(token);
            token.ThrowIfCancellationRequested();
            if (!IsBound() || !final.IsSuccess || final.Value != key)
                return Unavailable<T>();

            // Record the acknowledged receipt only, never a denied anchor,
            // detached scope, cancelled page or unknown execution outcome.
            // Instrumentation cannot undo previously committed attempts.
            observe?.Invoke(receipt);
            return Result<T>.Success(receipt);
        }
        finally
        {
            Volatile.Write(ref _running, 0);
        }
    }

    private static Result<T> Unavailable<T>() =>
        Result<T>.Failure(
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
