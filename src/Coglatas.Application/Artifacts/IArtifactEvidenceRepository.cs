using Coglatas.Domain.Entities;

// Keep the existing CLR namespace for consumers of the relocated contract.
// ReSharper disable once CheckNamespace
namespace Coglatas.Application.Common.Interfaces;

public interface IArtifactEvidenceRepository
{
    Task<bool> HasClaimsAsync(Guid artifactVersionId, CancellationToken cancellationToken = default);

    Task<IReadOnlyList<ArtifactClaim>> ListClaimsAsync(Guid artifactVersionId, CancellationToken cancellationToken = default);

    Task AddClaimsAsync(IReadOnlyCollection<ArtifactClaim> claims, CancellationToken cancellationToken = default);
}
