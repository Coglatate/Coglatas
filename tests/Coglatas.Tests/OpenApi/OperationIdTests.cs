using Coglatas.Web.OpenApi;
using Microsoft.OpenApi;

namespace Coglatas.Tests.OpenApi;

public sealed class OperationIdTests
{
    [Theory]
    [InlineData("/api/tasks/{taskId}", "PATCH", "V1TasksByIdPatch")]
    [InlineData("/api/tasks/{renamedParameter}", "PATCH", "V1TasksByIdPatch")]
    [InlineData("/api/tasks/{taskId}", "GET", "V1TasksByIdGet")]
    [InlineData("/api/v2/tasks/{taskId}", "PATCH", "V2TasksByIdPatch")]
    [InlineData("/api/tasks/{taskId}/activity", "GET", "V1TasksByIdActivityGet")]
    public void DefaultsDependOnPublicRouteAndMethod(string route, string method, string expected)
    {
        Assert.Equal(expected, OperationIds.DefaultId(route, method));
    }

    [Fact]
    public void ReorderedRegistrationsAndImplementationMetadataLeaveIdsStable()
    {
        var before = Document(
            ("/api/tasks", new OpenApiOperation { Summary = "Original handler" }),
            ("/api/workspaces", new OpenApiOperation()));
        var after = Document(
            ("/api/workspaces", new OpenApiOperation()),
            ("/api/tasks", new OpenApiOperation { Summary = "Renamed handler in another group" }),
            ("/api/tasks/activity", new OpenApiOperation()));

        OperationIds.Assign(before);
        OperationIds.Assign(after);
        foreach (var (path, item) in before.Paths!)
            Assert.Equal(item.Operations![HttpMethod.Get].OperationId, after.Paths![path].Operations![HttpMethod.Get].OperationId);
    }

    [Fact]
    public void ExplicitIdSurvivesRelocationAndCollisionsFailCaseInsensitively()
    {
        var moved = new OpenApiOperation { OperationId = "V1TasksGet" };
        var document = Document(("/api/work/items", moved));
        OperationIds.Assign(document);
        Assert.Equal("V1TasksGet", moved.OperationId);

        var collision = Document(
            ("/api/tasks", new OpenApiOperation()),
            ("/api/work/items", new OpenApiOperation { OperationId = "v1tasksget" }));
        Assert.Throws<InvalidOperationException>(() => OperationIds.Assign(collision));

        var ambiguous = Document(
            ("/api/task-items", new OpenApiOperation()),
            ("/api/task/items", new OpenApiOperation()));
        Assert.Throws<InvalidOperationException>(() => OperationIds.Assign(ambiguous));
    }

    private static OpenApiDocument Document(params (string Path, OpenApiOperation Operation)[] operations)
    {
        var paths = new OpenApiPaths();
        foreach (var (path, operation) in operations)
        {
            var item = new OpenApiPathItem();
            item.AddOperation(HttpMethod.Get, operation);
            paths.Add(path, item);
        }
        return new OpenApiDocument { Paths = paths };
    }
}
