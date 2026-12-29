using System.Text.Json;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.Groups;
using Coglatas.Application.Realtime;
using Coglatas.Application.Workspaces;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.Groups;

public sealed partial class GroupServiceUpdateValidationTests
{
    private static async Task AssertMembershipInvalidationsAsync(Fixture fixture, Guid recipient)
    {
        var rows = await fixture.Context.OutboxEvents.AsNoTracking().ToListAsync();
        Assert.Equal(3, rows.Count);
        var changes = new List<string>();
        foreach (var row in rows)
        {
            Assert.Equal("Security.AuthorizationStateChanged.v1", row.EventType);
            Assert.Equal(recipient, row.AggregateId);
            Assert.Equal(fixture.Tenant.TenantId, row.TenantId);
            var routes = JsonSerializer.Deserialize<RealtimeRoutingTarget[]>(row.RoutingJson, JsonSerializerOptions.Web);
            Assert.NotNull(routes);
            Assert.Equal(new RealtimeRoutingTarget(RealtimeSubscriptionType.User, recipient), Assert.Single(routes));
            var envelope = JsonSerializer.Deserialize<DurableEventEnvelope>(row.PayloadJson, JsonSerializerOptions.Web);
            Assert.NotNull(envelope);
            Assert.Equal(RealtimeActor.System(), envelope.Actor);
            Assert.Equal(recipient, envelope.AggregateId);
            var payload = envelope.Payload;
            string[] expected = ["affectedUserId", "authorizationVersion", "change", "scopeId", "scopeType"];
            Assert.Equal(expected, payload.EnumerateObject().Select(property => property.Name).Order(StringComparer.Ordinal));
            Assert.Equal(recipient, payload.GetProperty("affectedUserId").GetGuid());
            Assert.Equal("group", payload.GetProperty("scopeType").GetString());
            Assert.Equal(JsonValueKind.Null, payload.GetProperty("scopeId").ValueKind);
            Assert.Equal(envelope.AggregateVersion, payload.GetProperty("authorizationVersion").GetInt64());
            changes.Add(payload.GetProperty("change").GetString()!);
        }

        string[] expectedChanges = ["granted", "membershipChanged", "revoked"];
        Assert.Equal(expectedChanges, changes.Order(StringComparer.Ordinal));
    }

    [Theory]
    [InlineData("denied")]
    [InlineData("mismatched-tenant")]
    [InlineData("staging-failed")]
    public async Task GroupMembershipInvalidationFailureCannotLeakChangesIntoCallerSave(string scenario)
    {
        await using var fixture = await Fixture.CreateAsync(null);
        var db = fixture.Context;
        var actor = fixture.User.Id;
        var workspace = fixture.Workspace.Id;
        var group = fixture.Subject.Id;
        db.WorkspaceMembers.Add(new WorkspaceMember
        {
            WorkspaceId = workspace, UserId = actor, Role = WorkspaceRole.Owner, Status = MembershipStatus.Active
        });
        await db.SaveChangesAsync();

        var publisher = new FailingPublisher();
        var tenant = new CurrentTenantService();
        tenant.SetTenant(scenario == "mismatched-tenant" ? Guid.NewGuid() : fixture.Tenant.TenantId, "group");
        var users = new UserRepository(db);
        var workspaces = new WorkspaceRepository(db);
        fixture.Authorization.Allowed = scenario != "denied";
        var service = new GroupService(new GroupRepository(db), workspaces, users, fixture.Authorization,
            new WorkspaceAuthorizationService(users, workspaces), fixture.Actor, new FixedClock(), fixture.Audit,
            fixture.Unit, tenant, publisher);
        var add = await service.AddMemberAsync(group, new AddGroupMemberRequest(actor, GroupRole.Admin));
        Assert.False(add.IsSuccess);
        await db.SaveChangesAsync();
        Assert.False(await db.GroupMembers.AnyAsync(m => m.GroupId == group));

        db.GroupMembers.Add(new GroupMember
        {
            GroupId = group, UserId = actor, Role = GroupRole.Member, JoinedAt = new FixedClock().UtcNow
        });
        await db.SaveChangesAsync();
        var update = await service.UpdateMemberAsync(group, actor, new UpdateGroupMemberRequest(GroupRole.Admin));
        var remove = await service.RemoveMemberAsync(group, actor);
        Assert.False(update.IsSuccess);
        Assert.False(remove.IsSuccess);
        if (scenario != "denied")
        {
            Assert.Equal("DependencyUnavailable", add.ErrorDetail?.Code);
            Assert.Equal("DependencyUnavailable", update.ErrorDetail?.Code);
            Assert.Equal("DependencyUnavailable", remove.ErrorDetail?.Code);
        }
        Assert.Equal(scenario == "staging-failed" ? 3 : 0, publisher.Calls);
        Assert.Equal(0, fixture.Unit.SaveCalls);
        Assert.Empty(fixture.Audit.Entries);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        Assert.Equal(GroupRole.Member, (await db.GroupMembers.SingleAsync(m => m.GroupId == group)).Role);
        Assert.False(await db.OutboxEvents.AnyAsync());
    }

    private sealed class FailingPublisher : IAuthorizationStateChangePublisher
    {
        public int Calls { get; private set; }

        public Task PublishAsync(Guid tenantId, Guid affectedUserId, string scopeType,
            Guid? scopeId, string change, CancellationToken cancellationToken = default)
        {
            Calls++;
            throw new RequiredOutboxStagingException();
        }
    }
}
