// Keep the existing CLR namespace for consumers of the relocated contract.
// ReSharper disable once CheckNamespace
namespace Coglatas.Application.Common.Interfaces;

public interface IFileUploadPolicy
{
    long MaxFileSizeBytes { get; }

    IReadOnlyCollection<string> AllowedExtensions { get; }

    IReadOnlyCollection<string> AllowedContentTypes { get; }
}
