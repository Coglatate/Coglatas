using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;

namespace Coglatas.Application.Projects;

/// <summary>Retain the authority behind a Task details PATCH through its save and commit.</summary>
public interface ITaskDetailsTransaction
{
    Task<Result<CanonicalTaskResponse>> ExecuteAsync(
        Guid taskId,
        ICurrentUser actor,
        Func<CancellationToken, Task<Result<CanonicalTaskResponse>>> operation,
        CancellationToken cancellationToken);
}
