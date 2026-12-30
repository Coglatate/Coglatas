using Coglatas.Domain.Entities;

// Keep the existing CLR namespace for consumers of the relocated contract.
// ReSharper disable once CheckNamespace
namespace Coglatas.Application.Common.Interfaces;

public interface IStudentRecordRepository
{
    Task<StudentRecord?> GetByIdAsync(Guid studentRecordId, CancellationToken cancellationToken = default);
    Task AddAsync(StudentRecord studentRecord, CancellationToken cancellationToken = default);
}
