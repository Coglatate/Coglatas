using Coglatas.Application.Realtime;
using Coglatas.Web.Realtime;

namespace Coglatas.Tests.Realtime;

public sealed class HubSubscriptionRegistryTests
{
    [Fact]
    public void RegistrationRequiresTheExactConnectionAndResource()
    {
        var registry = new HubSubscriptionRegistry();
        var subscription = new HubSubscription(
            "connection",
            Guid.Parse("00000000-0000-0000-0000-000000000001"),
            Guid.Parse("00000000-0000-0000-0000-000000000002"),
            Guid.Parse("00000000-0000-0000-0000-000000000003"),
            RealtimeSubscriptionType.Workspace,
            Guid.Parse("00000000-0000-0000-0000-000000000004"),
            "workspace-group",
            DateTimeOffset.UnixEpoch);
        var otherResource = subscription with
        {
            ResourceId = Guid.Parse("00000000-0000-0000-0000-000000000005")
        };

        Assert.False(registry.IsRegistered(subscription));
        Assert.True(registry.TryAdd(subscription, maximumSubscriptions: 2));
        Assert.True(registry.IsRegistered(subscription));
        Assert.False(registry.IsRegistered(otherResource));
        Assert.False(registry.IsRegistered(subscription with { SessionId = Guid.Empty }));
    }
}
