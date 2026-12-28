using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Web.Notifications;

public sealed class AqReceptionStopNoticeWorker(
    AqReceptionStopNoticePolicy policy,
    IServiceScopeFactory scopes,
    ILogger<AqReceptionStopNoticeWorker> logger) : BackgroundService
{
    private const int TenantPageSize = 25;
    private static readonly TimeSpan PollInterval = TimeSpan.FromSeconds(10);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!policy.Enabled)
            return;

        using var timer = new PeriodicTimer(PollInterval);
        do
        {
            try
            {
                await RunOnceAsync(stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                return;
            }
            catch (Exception exception)
            {
                logger.LogWarning("AQ reception notice cycle failed with {ErrorType}.", exception.GetType().Name);
            }
        }
        while (await timer.WaitForNextTickAsync(stoppingToken));
    }

    public async Task RunOnceAsync(CancellationToken cancellationToken)
    {
        if (!policy.Enabled)
            return;

        Guid? cursor = null;
        while (!cancellationToken.IsCancellationRequested)
        {
            var tenants = await ReadTenantsAsync(cursor, cancellationToken);
            foreach (var tenantId in tenants)
            {
                try
                {
                    await ProcessTenantAsync(tenantId, cancellationToken);
                }
                catch (Exception exception) when (exception is not OperationCanceledException)
                {
                    logger.LogWarning("AQ reception notice tenant cycle failed with {ErrorType}.", exception.GetType().Name);
                }
            }

            if (tenants.Count < TenantPageSize)
                return;
            cursor = tenants[^1];
        }
    }

    private async Task<IReadOnlyList<Guid>> ReadTenantsAsync(Guid? cursor, CancellationToken cancellationToken)
    {
        await using var scope = scopes.CreateAsyncScope();
        var services = scope.ServiceProvider;
        services.GetRequiredService<ICurrentTenantAccessor>().SetPlatformScope();
        var query = services.GetRequiredService<AppDbContext>().Tenants.AsNoTracking()
            .Where(row => row.Status == TenantStatus.Active && row.DeletedAt == null);
        if (cursor is { } last)
            query = query.Where(row => row.Id.CompareTo(last) > 0);
        return await query.OrderBy(row => row.Id).Take(TenantPageSize).Select(row => row.Id).ToListAsync(cancellationToken);
    }

    private async Task ProcessTenantAsync(Guid tenantId, CancellationToken cancellationToken)
    {
        AqReceptionStopNoticeClaim? claim;
        await using (var scope = scopes.CreateAsyncScope())
        {
            var result = await Processor(scope, tenantId).ClaimNextAsync(cancellationToken);
            if (!result.IsSuccess)
                return;
            claim = result.Value;
        }

        if (claim is null)
            return;

        await using var processingScope = scopes.CreateAsyncScope();
        var outcome = await Processor(processingScope, tenantId).ProcessPageAsync(claim, cancellationToken);
        if (!outcome.IsSuccess)
            logger.LogDebug("AQ reception notice page will retry after claim expiry.");
    }

    private static AqReceptionStopNoticeProcessor Processor(AsyncServiceScope scope, Guid tenantId)
    {
        var services = scope.ServiceProvider;
        services.GetRequiredService<ICurrentTenantAccessor>().SetTenant(tenantId, "aq-reception-notices");
        return services.GetRequiredService<AqReceptionStopNoticeProcessor>();
    }
}
