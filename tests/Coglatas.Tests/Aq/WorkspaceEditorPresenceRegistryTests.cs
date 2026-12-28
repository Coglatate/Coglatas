using Coglatas.Application.Realtime;
using Coglatas.Web.Realtime;

namespace Coglatas.Tests.Aq;

public sealed class WorkspaceEditorPresenceRegistryTests
{
    private static readonly DateTimeOffset StartedAt = new(2026, 12, 14, 0, 0, 0, TimeSpan.Zero);

    [Fact]
    public void KeepsTabsIndependentAndScopesReadsToTenantWorkspaceAndForm()
    {
        var registry = new WorkspaceEditorPresenceRegistry();
        var first = Subscription();
        var second = first with { ConnectionId = "tab-two" };
        var formId = Guid.NewGuid();
        var otherForm = Guid.NewGuid();
        Record(registry, first, formId, 1, "idle", StartedAt);
        Record(registry, second, formId, 1, "editing", StartedAt);
        Record(registry, second, otherForm, 1, "saving", StartedAt);

        var initial = registry.Read(first.TenantId, first.ResourceId, formId, StartedAt);
        Assert.Equal(2, initial.Count);
        Assert.Empty(registry.Read(Guid.NewGuid(), first.ResourceId, formId, StartedAt));
        Assert.Empty(registry.Read(first.TenantId, Guid.NewGuid(), formId, StartedAt));

        Record(registry, first, formId, 2, "left", StartedAt.AddSeconds(1));
        Assert.Equal(second, Assert.Single(registry.Read(first.TenantId, first.ResourceId, formId, StartedAt.AddSeconds(1))).Subscription);
        Assert.Equal(second, Assert.Single(registry.Read(first.TenantId, first.ResourceId, otherForm, StartedAt.AddSeconds(1))).Subscription);
    }

    [Fact]
    public void SupplementalAndCommonDraftsWithTheSameIdHaveIndependentLeases()
    {
        var registry = new WorkspaceEditorPresenceRegistry();
        var editor = Subscription();
        var ownerId = Guid.NewGuid();
        Record(registry, editor, ownerId, 1, "editing", StartedAt);
        Assert.True(registry.TryRecord(editor, ownerId, new(editor.ConnectionId, 1, "saving"),
            StartedAt, StartedAt, forTarget: true));

        var common = Assert.Single(registry.Read(editor.TenantId, editor.ResourceId, ownerId, StartedAt));
        var supplemental = Assert.Single(registry.Read(editor.TenantId, editor.ResourceId, ownerId, StartedAt, forTarget: true));
        Assert.Equal("editing", common.SaveState);
        Assert.Equal("saving", supplemental.SaveState);
        Assert.True(registry.IsCurrent(common, StartedAt));
        Assert.True(registry.IsCurrent(supplemental, StartedAt));
    }

    [Fact]
    public void DuplicatesAndLateRequestsCannotExtendAHeartbeatOrUndoDeparture()
    {
        var registry = new WorkspaceEditorPresenceRegistry();
        var editor = Subscription();
        var formId = Guid.NewGuid();
        Record(registry, editor, formId, 3, "saving", StartedAt);
        var original = Assert.Single(registry.Read(editor.TenantId, editor.ResourceId, formId, StartedAt));
        Record(registry, editor, formId, 3, "idle", StartedAt.AddSeconds(30));
        Assert.Equal(original, Assert.Single(registry.Read(editor.TenantId, editor.ResourceId, formId, StartedAt.AddSeconds(30))));
        Assert.Empty(registry.Read(editor.TenantId, editor.ResourceId, formId, StartedAt.AddSeconds(45)));

        Record(registry, editor, formId, 4, "left", StartedAt.AddSeconds(50));
        Record(registry, editor, formId, 3, "saving", StartedAt.AddSeconds(51));
        Assert.Empty(registry.Read(editor.TenantId, editor.ResourceId, formId, StartedAt.AddSeconds(51)));
        Assert.False(registry.TryRecord(editor, formId, new(editor.ConnectionId, 3, "saving"),
            StartedAt.AddSeconds(49), StartedAt.AddSeconds(96)));
    }

    [Fact]
    public void ANewSubscriptionOnTheSameConnectionCanStartAnIndependentSequence()
    {
        var registry = new WorkspaceEditorPresenceRegistry();
        var first = Subscription();
        var replacement = first with { JoinedAt = StartedAt.AddSeconds(2) };
        var formId = Guid.NewGuid();
        Record(registry, first, formId, 20, "editing", StartedAt);
        var previous = Assert.Single(registry.Read(first.TenantId, first.ResourceId, formId, StartedAt));
        Record(registry, replacement, formId, 1, "idle", StartedAt.AddSeconds(2));

        Assert.False(registry.IsCurrent(previous, StartedAt.AddSeconds(2)));
        Assert.False(registry.TryRecord(first, formId, new(first.ConnectionId, 21, "saving"),
            StartedAt.AddSeconds(1), StartedAt.AddSeconds(3)));
        Assert.Equal(replacement, Assert.Single(registry.Read(first.TenantId, first.ResourceId, formId, StartedAt.AddSeconds(3))).Subscription);
    }

    private static void Record(WorkspaceEditorPresenceRegistry registry, HubSubscription subscription, Guid formId,
        long sequence, string state, DateTimeOffset time) =>
        Assert.True(registry.TryRecord(subscription, formId, new(subscription.ConnectionId, sequence, state), time, time));

    private static HubSubscription Subscription() =>
        new("tab-one", Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), RealtimeSubscriptionType.Workspace,
            Guid.NewGuid(), "workspace", StartedAt);
}
