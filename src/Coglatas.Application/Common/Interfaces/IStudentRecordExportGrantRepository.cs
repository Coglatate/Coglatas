using Coglatas.Domain.Entities;

namespace Coglatas.Application.Common.Interfaces;

public interface IStudentRecordExportGrantRepository
{
    /// <summary>Reject pending writes and caller-owned transactions before releasing export data.</summary>
    void RequireIndependentRequest();

    /// <summary>
    /// Lock the current session, tenant, account, membership and resource scope through commit.
    /// Return the UTC decision time after any lock waits, or null when the scope cannot be retained.
    /// The caller must still authorize the requested fields under the retained scope.
    /// </summary>
    Task<DateTimeOffset?> LockExportScopeAsync(Guid studentRecordId, ICurrentUser actor, CancellationToken cancellationToken = default);

    /// <summary>Lock and refresh the tenant-scoped grant inside the export transaction.</summary>
    Task<ExportPackageGrant?> GetAsync(Guid exportPackageGrantId, CancellationToken cancellationToken = default);

    Task AddAsync(ExportPackageGrant grant, CancellationToken cancellationToken = default);
}
