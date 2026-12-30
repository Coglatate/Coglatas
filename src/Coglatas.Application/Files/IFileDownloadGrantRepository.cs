using Coglatas.Domain.Entities;

// Keep the existing CLR namespace for consumers of the relocated contract.
// ReSharper disable once CheckNamespace
namespace Coglatas.Application.Common.Interfaces;

public interface IFileDownloadGrantRepository
{
    Task<FileDownloadGrant?> GetAsync(Guid fileDownloadGrantId, CancellationToken cancellationToken = default);

    Task AddAsync(FileDownloadGrant grant, CancellationToken cancellationToken = default);

    /// <summary>
    /// Marks up to <paramref name="maxCount"/> grants that expired before
    /// <paramref name="expiredBeforeUtc"/> for deletion in the current unit of work
    /// and returns the number of grants marked.
    /// </summary>
    Task<int> DeleteExpiredAsync(
        DateTimeOffset expiredBeforeUtc,
        int maxCount,
        CancellationToken cancellationToken = default) => Task.FromResult(0);
}
