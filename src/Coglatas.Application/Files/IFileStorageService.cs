
// Keep the existing CLR namespace for consumers of the relocated contract.
// ReSharper disable once CheckNamespace
namespace Coglatas.Application.Common.Interfaces;

public interface IFileStorageService
{
    Task<Result> SaveAsync(
        string storageKey,
        Stream stream,
        string contentType,
        CancellationToken cancellationToken = default);

    Task<Stream> OpenReadAsync(string storageKey, CancellationToken cancellationToken = default);

    Task DeleteAsync(string storageKey, CancellationToken cancellationToken = default);

    Task<bool> ExistsAsync(string storageKey, CancellationToken cancellationToken = default);

    Task<string?> CreateSignedReadUrlAsync(string storageKey, TimeSpan expiresIn, CancellationToken cancellationToken = default);
}
