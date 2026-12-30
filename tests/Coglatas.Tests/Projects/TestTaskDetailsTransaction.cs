using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Projects;

namespace Coglatas.Tests.Projects;

internal sealed class TestTaskDetailsTransaction : ITaskDetailsTransaction
{
    public Task<Result<CanonicalTaskResponse>> ExecuteAsync(
        Guid taskId,
        ICurrentUser actor,
        Func<CancellationToken, Task<Result<CanonicalTaskResponse>>> operation,
        CancellationToken cancellationToken) => operation(cancellationToken);
}
