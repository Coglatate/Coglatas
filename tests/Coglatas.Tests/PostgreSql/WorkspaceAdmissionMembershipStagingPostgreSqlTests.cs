using System.Text.Json;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.MembershipAdmission;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Domain.MembershipAdmission;
using Coglatas.Infrastructure.MembershipAdmission;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Infrastructure.Security;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;

namespace Coglatas.Tests.PostgreSql;

[Collection("PostgreSqlTaskV1")]
public sealed partial class WorkspaceAdmissionMembershipStagingPostgreSqlTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 14, 0, 0, 0, TimeSpan.Zero);

    [PostgreSqlFact]
    public Task CanonicalMembershipAuditAndOutboxFollowCallerCommitAndRollback() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async connectionString =>
            {
                var fixture = await SeedAsync(connectionString);
                foreach (var commit in new[] { false, true })
                {
                    var tenant = TenantContext(fixture.TenantId);
                    var actor = new FixedActor(fixture.ManagerId, fixture.SessionId);
                    await using (var db = Open(connectionString, tenant))
                    {
                        await using var transaction = await db.Database.BeginTransactionAsync();
                        var stager = new WorkspaceAdmissionMembershipStager(db, tenant, actor, new FixedClock(Now));
                        Assert.True(await stager.StageAsync(fixture.TenantId, fixture.WorkspaceId, fixture.Intents));
                        Assert.Same(transaction, db.Database.CurrentTransaction);

                        var members = db.ChangeTracker.Entries<WorkspaceMember>()
                            .Where(entry => entry.State == EntityState.Added).Select(entry => entry.Entity).ToList();
                        Assert.Equal(2, members.Count);
                        foreach (var member in members)
                        {
                            Assert.Equal(fixture.TenantId, member.TenantId);
                            Assert.Equal(fixture.WorkspaceId, member.WorkspaceId);
                            Assert.Equal(WorkspaceRole.Member, member.Role);
                            Assert.Equal(MembershipStatus.Active, member.Status);
                        }
                        Assert.Equal(2, db.ChangeTracker.Entries<ConversationMember>()
                            .Count(entry => entry.State == EntityState.Added));
                        Assert.Equal(2, db.ChangeTracker.Entries<AuditLog>()
                            .Count(entry => entry.State == EntityState.Added));
                        Assert.Equal(4, db.ChangeTracker.Entries<OutboxEvent>()
                            .Count(entry => entry.State == EntityState.Added));

                        // The stager must not save, even within the caller's transaction.
                        Assert.Equal(0, await db.WorkspaceMembers.AsNoTracking().CountAsync(member =>
                            member.WorkspaceId == fixture.WorkspaceId && member.UserId != fixture.ManagerId));
                        await AssertNoEffectsAsync(connectionString, fixture);
                        await db.SaveChangesAsync();
                        await AssertNoEffectsAsync(connectionString, fixture);

                        if (commit)
                            await transaction.CommitAsync();
                        else
                            await transaction.RollbackAsync();
                    }

                    if (commit)
                        await AssertCommittedEffectsAsync(connectionString, fixture);
                    else
                        await AssertNoEffectsAsync(connectionString, fixture);
                }
            });

    [PostgreSqlFact]
    public Task InvalidScopeSessionOrSelectionIsDeniedBeforeStagingAnything() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async connectionString =>
            {
                var fixture = await SeedAsync(connectionString);
                var tenant = TenantContext(fixture.TenantId);
                var actor = new FixedActor(fixture.ManagerId, fixture.SessionId);
                await using var db = Open(connectionString, tenant);
                var stager = new WorkspaceAdmissionMembershipStager(db, tenant, actor, new FixedClock(Now));
                Assert.False(await stager.StageAsync(fixture.TenantId, fixture.WorkspaceId, fixture.Intents));
                await using var transaction = await db.Database.BeginTransactionAsync();

                Assert.False(await stager.StageAsync(Guid.NewGuid(), fixture.WorkspaceId, fixture.Intents));
                Assert.False(await stager.StageAsync(fixture.TenantId, Guid.NewGuid(), fixture.Intents));
                Assert.False(await stager.StageAsync(fixture.TenantId, fixture.WorkspaceId, []));
                Assert.False(await stager.StageAsync(fixture.TenantId, fixture.WorkspaceId,
                    [fixture.Intents[0], null]));
                Assert.False(await stager.StageAsync(fixture.TenantId, fixture.WorkspaceId,
                    [fixture.Intents[0], fixture.Intents[0]]));
                Assert.False(await stager.StageAsync(fixture.TenantId, fixture.WorkspaceId,
                    [fixture.Intents[0], new(Guid.NewGuid(), fixture.Intents[0].ApplicantUserId)]));
                Assert.False(await stager.StageAsync(fixture.TenantId, fixture.WorkspaceId,
                    [new(Guid.NewGuid(), fixture.ManagerId)]));
                Assert.False(await stager.StageAsync(fixture.TenantId, fixture.WorkspaceId,
                    [fixture.Intents[0], new(Guid.NewGuid(), Guid.NewGuid())]));

                var missingSession = new WorkspaceAdmissionMembershipStager(db, tenant,
                    new FixedActor(fixture.ManagerId, Guid.NewGuid()), new FixedClock(Now));
                Assert.False(await missingSession.StageAsync(fixture.TenantId, fixture.WorkspaceId, fixture.Intents));

                var staleSession = new WorkspaceAdmissionMembershipStager(db, tenant, actor, new FixedClock(Now.AddDays(2)));
                Assert.False(await staleSession.StageAsync(fixture.TenantId, fixture.WorkspaceId, fixture.Intents));
                Assert.DoesNotContain(db.ChangeTracker.Entries(), entry => entry.State == EntityState.Added);
                await transaction.RollbackAsync();
                await AssertNoEffectsAsync(connectionString, fixture);
            });

    [PostgreSqlFact]
    public Task ExistingInactiveWorkspaceOrHistoricGeneralMembershipIsNotRestored() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async connectionString =>
            {
                var fixture = await SeedAsync(connectionString);
                await using (var setup = PostgreSqlMigrationTestDatabase.CreatePlatformContext(connectionString))
                {
                    setup.WorkspaceMembers.Add(new WorkspaceMember
                    {
                        TenantId = fixture.TenantId,
                        WorkspaceId = fixture.WorkspaceId,
                        UserId = fixture.Intents[0].ApplicantUserId,
                        Role = WorkspaceRole.Admin,
                        Status = MembershipStatus.Suspended
                    });
                    setup.ConversationMembers.Add(new ConversationMember
                    {
                        TenantId = fixture.TenantId,
                        ConversationId = fixture.GeneralId,
                        UserId = fixture.Intents[1].ApplicantUserId,
                        Role = ConversationMemberRole.Admin,
                        CanRead = false,
                        CanPost = false,
                        CanManageMembers = false,
                        CanCreateThread = false,
                        JoinedAt = Now.AddDays(-1),
                        RemovedAt = Now
                    });
                    await setup.SaveChangesAsync();
                }

                var tenant = TenantContext(fixture.TenantId);
                await using (var db = Open(connectionString, tenant))
                {
                    await using var transaction = await db.Database.BeginTransactionAsync();
                    var stager = new WorkspaceAdmissionMembershipStager(db, tenant,
                        new FixedActor(fixture.ManagerId, fixture.SessionId), new FixedClock(Now));
                    Assert.False(await stager.StageAsync(fixture.TenantId, fixture.WorkspaceId, [fixture.Intents[0]]));
                    Assert.False(await stager.StageAsync(fixture.TenantId, fixture.WorkspaceId, [fixture.Intents[1]]));
                    Assert.DoesNotContain(db.ChangeTracker.Entries(), entry => entry.State == EntityState.Added);
                    await transaction.RollbackAsync();
                }

                await using var observer = PostgreSqlMigrationTestDatabase.CreatePlatformContext(connectionString);
                var member = await observer.WorkspaceMembers.SingleAsync(row =>
                    row.WorkspaceId == fixture.WorkspaceId && row.UserId == fixture.Intents[0].ApplicantUserId);
                Assert.Equal(WorkspaceRole.Admin, member.Role);
                Assert.Equal(MembershipStatus.Suspended, member.Status);
                var participant = await observer.ConversationMembers.SingleAsync(row =>
                    row.ConversationId == fixture.GeneralId && row.UserId == fixture.Intents[1].ApplicantUserId);
                Assert.Equal(ConversationMemberRole.Admin, participant.Role);
                Assert.Equal(Now, participant.RemovedAt);
                Assert.False(participant.CanManageMembers);
                Assert.Empty(await observer.AuditLogs.Where(row => row.TenantId == fixture.TenantId).ToListAsync());
                Assert.Empty(await observer.OutboxEvents.Where(row => row.TenantId == fixture.TenantId).ToListAsync());
            });

    [PostgreSqlFact]
    public Task DatabaseFailureDuringRequiredAuditSaveRollsBackAllMembershipEffects() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async connectionString =>
            {
                var fixture = await SeedAsync(connectionString);
                await PostgreSqlMigrationTestDatabase.ExecuteAsync(connectionString, """
                    ALTER TABLE audit_logs ADD CONSTRAINT ck_admission_staging_test_audit CHECK (false) NOT VALID
                    """);
                var tenant = TenantContext(fixture.TenantId);
                await using (var db = Open(connectionString, tenant))
                {
                    await using var transaction = await db.Database.BeginTransactionAsync();
                    var stager = new WorkspaceAdmissionMembershipStager(db, tenant,
                        new FixedActor(fixture.ManagerId, fixture.SessionId), new FixedClock(Now));
                    Assert.True(await stager.StageAsync(fixture.TenantId, fixture.WorkspaceId, fixture.Intents));
                    var failure = await Assert.ThrowsAsync<DbUpdateException>(() => db.SaveChangesAsync());
                    var provider = Assert.IsType<PostgresException>(failure.InnerException);
                    Assert.Equal(PostgresErrorCodes.CheckViolation, provider.SqlState);
                    Assert.Equal("ck_admission_staging_test_audit", provider.ConstraintName);
                    await transaction.RollbackAsync();
                }
                await AssertNoEffectsAsync(connectionString, fixture);
            });

    [PostgreSqlFact]
    public Task ConnectedApprovalCommitsReviewAndCanonicalMembershipEffectsTogether() =>
        WithIntegratedAsync(async fixture =>
        {
            var pair = await fixture.SubmitPairAsync();
            await AssertNoEffectsAsync(fixture.ConnectionString, fixture.Graph);
            Assert.True(await fixture.ManagerCommands.ReviewBatchAsync(fixture.Graph.WorkspaceId, true, pair));
            Assert.False(await fixture.ManagerCommands.ReviewBatchAsync(fixture.Graph.WorkspaceId, true, pair));

            await using var db = fixture.Factory.CreateDbContext();
            var requests = await db.Set<WorkspaceAdmissionRequest>().AsNoTracking().ToListAsync();
            Assert.Equal(2, requests.Count);
            foreach (var request in requests)
            {
                Assert.Equal(WorkspaceAdmissionRequestStatus.Approved, request.Status);
                Assert.Equal(2L, request.VersionNo);
                Assert.Equal(fixture.Graph.ManagerId, request.ReviewedByUserId);
            }
            var members = await db.WorkspaceMembers.AsNoTracking().Where(member =>
                member.WorkspaceId == fixture.Graph.WorkspaceId && member.UserId != fixture.Graph.ManagerId).ToListAsync();
            Assert.Equal(fixture.Graph.Intents.Select(item => item.ApplicantUserId).Order().ToArray(),
                members.Select(member => member.UserId).Order().ToArray());
            foreach (var member in members)
            {
                Assert.Equal(WorkspaceRole.Member, member.Role);
                Assert.Equal(MembershipStatus.Active, member.Status);
            }
            var participants = await db.ConversationMembers.AsNoTracking()
                .Where(member => member.ConversationId == fixture.Graph.GeneralId).ToListAsync();
            Assert.Equal(members.Select(member => member.UserId).Order().ToArray(),
                participants.Select(member => member.UserId).Order().ToArray());
            foreach (var member in participants)
            {
                Assert.Equal(ConversationMemberRole.Member, member.Role);
                Assert.False(member.CanManageMembers);
                Assert.True(member.CanRead);
            }
            Assert.Equal(2, await db.AuditLogs.CountAsync(row =>
                row.Action == WorkspaceAdmissionMembershipStager.RequiredAuditAction));
            Assert.Equal(2, await db.AuditLogs.CountAsync(row =>
                row.Action == AppDbContextWorkspaceAdmissionReviewEffects.RequiredReviewAuditAction));
            Assert.Equal(4, await db.OutboxEvents.CountAsync(row =>
                row.EventType == "Security.AuthorizationStateChanged.v1"));
            Assert.Equal(3, await db.TenantUsers.CountAsync());
            Assert.Equal(3, await db.Sessions.CountAsync());
        });

    [PostgreSqlFact]
    public Task ConnectedApprovalFailureRollsBackReviewMembershipAuditAndOutbox() =>
        WithIntegratedAsync(async fixture =>
        {
            var pair = await fixture.SubmitPairAsync();
            await PostgreSqlMigrationTestDatabase.ExecuteAsync(fixture.ConnectionString, """
                ALTER TABLE audit_logs ADD CONSTRAINT ck_admission_integrated_audit_failure CHECK (false) NOT VALID
                """);

            var failure = await Assert.ThrowsAsync<DbUpdateException>(() =>
                fixture.ManagerCommands.ReviewBatchAsync(fixture.Graph.WorkspaceId, true, pair));
            var provider = Assert.IsType<PostgresException>(failure.InnerException);
            Assert.Equal(PostgresErrorCodes.CheckViolation, provider.SqlState);
            Assert.Equal("ck_admission_integrated_audit_failure", provider.ConstraintName);
            await AssertNoEffectsAsync(fixture.ConnectionString, fixture.Graph);
            await using (var db = fixture.Factory.CreateDbContext())
            {
                var requests = await db.Set<WorkspaceAdmissionRequest>().AsNoTracking().ToListAsync();
                Assert.Equal(2, requests.Count);
                Assert.All(requests, request =>
                {
                    Assert.Equal(WorkspaceAdmissionRequestStatus.Pending, request.Status);
                    Assert.Equal(1L, request.VersionNo);
                    Assert.Null(request.ReviewedByUserId);
                    Assert.Null(request.ReviewedAtUtc);
                });
            }

            await PostgreSqlMigrationTestDatabase.ExecuteAsync(fixture.ConnectionString,
                "ALTER TABLE audit_logs DROP CONSTRAINT ck_admission_integrated_audit_failure");
            Assert.True(await fixture.ManagerCommands.ReviewBatchAsync(fixture.Graph.WorkspaceId, true, pair));
        });

    [PostgreSqlFact]
    public Task CurrentIdentityRefusalAndRejectionDoNotProvisionMembership() =>
        WithIntegratedAsync(async fixture =>
        {
            var pair = await fixture.SubmitPairAsync();
            fixture.Verified.Remove(fixture.Graph.Intents[1].ApplicantUserId);
            Assert.False(await fixture.ManagerCommands.ReviewBatchAsync(fixture.Graph.WorkspaceId, true, pair));
            await AssertNoEffectsAsync(fixture.ConnectionString, fixture.Graph);

            // An ineligible applicant may still receive a negative decision.
            Assert.True(await fixture.ManagerCommands.ReviewBatchAsync(fixture.Graph.WorkspaceId, false, pair));
            await using (var db = fixture.Factory.CreateDbContext())
            {
                var requests = await db.Set<WorkspaceAdmissionRequest>().AsNoTracking().ToListAsync();
                Assert.Equal(2, requests.Count);
                Assert.All(requests, request => Assert.Equal(WorkspaceAdmissionRequestStatus.Rejected, request.Status));
                Assert.Equal(2, await db.AuditLogs.CountAsync(row =>
                    row.Action == AppDbContextWorkspaceAdmissionReviewEffects.RequiredReviewAuditAction));
                Assert.Empty(await db.OutboxEvents.ToListAsync());
                Assert.Equal(1, await db.WorkspaceMembers.CountAsync());
                Assert.Empty(await db.ConversationMembers.ToListAsync());
            }

            await using (var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(fixture.ConnectionString))
            {
                var session = await db.Sessions.SingleAsync(row => row.Id == fixture.Graph.SessionId);
                session.RevokedAt = Now;
                await db.SaveChangesAsync();
            }
            Assert.Null(await fixture.ManagerCommands.IssueAsync(fixture.Graph.WorkspaceId, 1, 7));
        });

    [PostgreSqlFact]
    public Task ManagerListsUseStableScopedKeysetPagesWithoutCredentialOrEmailDisclosure() =>
        WithIntegratedAsync(async fixture =>
        {
            var first = await fixture.ManagerCommands.IssueAsync(fixture.Graph.WorkspaceId, 2, 7);
            var second = await fixture.ManagerCommands.IssueAsync(fixture.Graph.WorkspaceId, 2, 7);
            Assert.NotNull(first);
            Assert.NotNull(second);

            var firstReceipt = await fixture.ApplicantCommands(0).SubmitAsync(first.Token);
            var secondReceipt = await fixture.ApplicantCommands(1).SubmitAsync(first.Token);
            var thirdReceipt = await fixture.ApplicantCommands(0).SubmitAsync(second.Token);
            Assert.NotNull(firstReceipt);
            Assert.NotNull(secondReceipt);
            Assert.NotNull(thirdReceipt);

            var queries = fixture.ManagerQueries;
            var workspace = fixture.Graph.WorkspaceId;
            var links1 = await queries.ListLinksAsync(workspace, 1);
            Assert.NotNull(links1);
            Assert.NotNull(links1.NextCursor);
            var links2 = await queries.ListLinksAsync(workspace, 1, links1.NextCursor);
            Assert.NotNull(links2);
            Assert.Null(links2.NextCursor);
            Assert.Equal(new[] { first.LinkId, second.LinkId }.Order().ToArray(),
                links1.Items.Concat(links2.Items).Select(row => row.LinkId).Order().ToArray());

            var requests1 = await queries.ListRequestsAsync(workspace, 1);
            Assert.NotNull(requests1);
            Assert.NotNull(requests1.NextCursor);
            var requests2 = await queries.ListRequestsAsync(workspace, 1, requests1.NextCursor);
            Assert.NotNull(requests2);
            Assert.NotNull(requests2.NextCursor);
            var requests3 = await queries.ListRequestsAsync(workspace, 1, requests2.NextCursor);
            Assert.NotNull(requests3);
            Assert.Null(requests3.NextCursor);
            var rows = requests1.Items.Concat(requests2.Items).Concat(requests3.Items).ToArray();
            Assert.Equal(3, rows.Length);
            Assert.Equal(new[] { firstReceipt.RequestId, secondReceipt.RequestId, thirdReceipt.RequestId }.Order().ToArray(),
                rows.Select(row => row.RequestId).Order().ToArray());
            foreach (var row in rows)
            {
                Assert.Equal(WorkspaceAdmissionRequestStatus.Pending, row.Status);
                Assert.True(row.ReviewAllowed);
                Assert.Equal(1L, row.RequestVersion);
                Assert.Equal(row.LinkId == first.LinkId ? 3L : 2L, row.LinkVersion);
                Assert.Contains("Synthetic", row.ApplicantName, StringComparison.Ordinal);
            }

            var serialized = JsonSerializer.Serialize(new { links1, links2, rows });
            Assert.DoesNotContain(first.Token, serialized, StringComparison.Ordinal);
            Assert.DoesNotContain(second.Token, serialized, StringComparison.Ordinal);
            Assert.DoesNotContain("TokenHash", serialized, StringComparison.Ordinal);
            Assert.DoesNotContain("@example.invalid", serialized, StringComparison.Ordinal);
            Assert.DoesNotContain("ApplicantUserId", serialized, StringComparison.Ordinal);

            Assert.Null(await queries.ListRequestsAsync(Guid.NewGuid(), 50));
            Assert.Null(await queries.ListRequestsAsync(workspace, 51));
            Assert.Null(await queries.ListLinksAsync(workspace, 0));
            Assert.Null(await queries.ListLinksAsync(workspace, 1, new WorkspaceAdmissionLinkCursor(Now, Guid.Empty)));
            Assert.Null(await fixture.ApplicantQueries(0).ListLinksAsync(workspace, 50));
            Assert.Null(await fixture.ApplicantQueries(0).ListRequestsAsync(workspace, 50));
        });

    [PostgreSqlFact]
    public Task OwnReceiptFollowsCurrentActorAndApprovalWithoutLeakingOtherRequests() =>
        WithIntegratedAsync(async fixture =>
        {
            var issued = await fixture.ManagerCommands.IssueAsync(fixture.Graph.WorkspaceId, 2, 7);
            Assert.NotNull(issued);

            var firstQueries = fixture.ApplicantQueries(0);
            var secondQueries = fixture.ApplicantQueries(1);
            var eligible = await firstQueries.ReadOwnAsync(issued.Token);
            Assert.NotNull(eligible);
            Assert.Equal("eligible", eligible.Status);
            Assert.Null(eligible.RequestId);

            var receipt = await fixture.ApplicantCommands(0).SubmitAsync(issued.Token);
            Assert.NotNull(receipt);
            var pending = await firstQueries.ReadOwnAsync(issued.Token);
            Assert.NotNull(pending);
            Assert.Equal("pending", pending.Status);
            Assert.Equal(receipt.RequestId, pending.RequestId);
            var other = await secondQueries.ReadOwnAsync(issued.Token);
            Assert.NotNull(other);
            Assert.Equal("eligible", other.Status);
            Assert.Null(other.RequestId);
            Assert.Null(await fixture.ManagerQueries.ReadOwnAsync(issued.Token));

            Assert.True(await fixture.ManagerCommands.ReviewBatchAsync(fixture.Graph.WorkspaceId, true,
                [new WorkspaceAdmissionReviewItem(issued.LinkId, receipt.RequestId, 1, 2)]));
            var approved = await firstQueries.ReadOwnAsync(issued.Token);
            Assert.NotNull(approved);
            Assert.Equal("approved", approved.Status);
            Assert.Equal(receipt.RequestId, approved.RequestId);
            Assert.True(await fixture.ManagerCommands.RevokeAsync(fixture.Graph.WorkspaceId, issued.LinkId, 2));
            Assert.Null(await secondQueries.ReadOwnAsync(issued.Token));
            var historical = await firstQueries.ReadOwnAsync(issued.Token);
            Assert.NotNull(historical);
            Assert.Equal("approved", historical.Status);

            await using (var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(fixture.ConnectionString))
            {
                var session = await db.Sessions.SingleAsync(row => row.UserId == fixture.Graph.Intents[0].ApplicantUserId);
                session.RevokedAt = Now;
                await db.SaveChangesAsync();
            }
            Assert.Null(await firstQueries.ReadOwnAsync(issued.Token));
        });

    [PostgreSqlFact]
    public Task OwnReadDeniesUnverifiedMalformedAndRevokedSessionWithoutWorkspaceDisclosure() =>
        WithIntegratedAsync(async fixture =>
        {
            var issued = await fixture.ManagerCommands.IssueAsync(fixture.Graph.WorkspaceId, 2, 7);
            Assert.NotNull(issued);
            var queries = fixture.ApplicantQueries(0);
            Assert.Null(await queries.ReadOwnAsync(null));
            Assert.Null(await queries.ReadOwnAsync(new string('a', 63)));
            Assert.Null(await queries.ReadOwnAsync(new string('z', 64)));
            fixture.Verified.Remove(fixture.Graph.Intents[0].ApplicantUserId);
            Assert.Null(await queries.ReadOwnAsync(issued.Token));
            Assert.NotNull(await fixture.ApplicantQueries(1).ReadOwnAsync(issued.Token));

            await using (var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(fixture.ConnectionString))
            {
                var session = await db.Sessions.SingleAsync(row => row.Id == fixture.Graph.SessionId);
                session.RevokedAt = Now;
                await db.SaveChangesAsync();
            }
            Assert.Null(await fixture.ManagerQueries.ListLinksAsync(fixture.Graph.WorkspaceId, 50));
            Assert.Null(await fixture.ManagerQueries.ListRequestsAsync(fixture.Graph.WorkspaceId, 50));
        });

    [PostgreSqlFact]
    public Task ConcurrentApprovalsOnDifferentLinksSerializeAtWorkspaceWriteFence() =>
        WithIntegratedAsync(async fixture =>
        {
            var workspace = fixture.Graph.WorkspaceId;
            var first = await fixture.ManagerCommands.IssueAsync(workspace, 1, 7);
            var second = await fixture.ManagerCommands.IssueAsync(workspace, 1, 7);
            Assert.NotNull(first);
            Assert.NotNull(second);
            var one = await fixture.ApplicantCommands(0).SubmitAsync(first.Token);
            var two = await fixture.ApplicantCommands(1).SubmitAsync(second.Token);
            Assert.NotNull(one);
            Assert.NotNull(two);

            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(30));
            await using var blocker = fixture.Factory.CreateDbContext();
            await using var held = await blocker.Database.BeginTransactionAsync(deadline.Token);
            await blocker.Database.ExecuteSqlInterpolatedAsync(
                $"SELECT 1 FROM workspaces WHERE \"Id\" = {workspace} FOR UPDATE", deadline.Token);
            var left = fixture.ManagerCommands.ReviewBatchAsync(workspace, true,
                [new WorkspaceAdmissionReviewItem(first.LinkId, one.RequestId, 1, 2)], deadline.Token);
            var right = fixture.ManagerCommands.ReviewBatchAsync(workspace, true,
                [new WorkspaceAdmissionReviewItem(second.LinkId, two.RequestId, 1, 2)], deadline.Token);
            var released = false;
            try
            {
                await WaitForBlockedApprovalsAsync(fixture.ConnectionString, 2, deadline.Token);
                await held.RollbackAsync(deadline.Token);
                released = true;
            }
            finally
            {
                if (!released)
                    await held.RollbackAsync(CancellationToken.None);
                await Task.WhenAll(left, right);
            }

            Assert.True(await left);
            Assert.True(await right);
            await using var observer = fixture.Factory.CreateDbContext();
            Assert.Equal(2, await observer.Set<WorkspaceAdmissionRequest>().CountAsync(
                row => row.Status == WorkspaceAdmissionRequestStatus.Approved, CancellationToken.None));
            Assert.Equal(3, await observer.WorkspaceMembers.CountAsync(CancellationToken.None));
            Assert.Equal(2, await observer.ConversationMembers.CountAsync(CancellationToken.None));
            Assert.Equal(4, await observer.OutboxEvents.CountAsync(CancellationToken.None));
        });

    [PostgreSqlFact]
    public Task ApprovalWaitsForExistingInviteAccountLockBeforeTakingWorkspaceFence() =>
        WithIntegratedAsync(async fixture =>
        {
            var workspace = fixture.Graph.WorkspaceId;
            var applicant = fixture.Graph.Intents[0].ApplicantUserId;
            var issued = await fixture.ManagerCommands.IssueAsync(workspace, 1, 7);
            Assert.NotNull(issued);
            var receipt = await fixture.ApplicantCommands(0).SubmitAsync(issued.Token);
            Assert.NotNull(receipt);

            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(30));
            await using var incumbent = fixture.Factory.CreateDbContext();
            await using var held = await incumbent.Database.BeginTransactionAsync(deadline.Token);
            // Mirror the existing invite acceptance account and membership
            // locks, then use the actual AppDbContext membership save fence.
            await incumbent.Database.ExecuteSqlInterpolatedAsync(
                $"SELECT 1 FROM users WHERE \"Id\" = {applicant} FOR NO KEY UPDATE", deadline.Token);
            await incumbent.Database.ExecuteSqlInterpolatedAsync(
                $"SELECT 1 FROM tenant_users WHERE \"TenantId\" = {fixture.Graph.TenantId} AND \"UserId\" = {applicant} FOR UPDATE",
                deadline.Token);
            var approval = fixture.ManagerCommands.ReviewBatchAsync(workspace, true,
                [new WorkspaceAdmissionReviewItem(issued.LinkId, receipt.RequestId, 1, 2)], deadline.Token);
            var committed = false;
            try
            {
                await WaitForBlockedApprovalsAsync(fixture.ConnectionString, 1, deadline.Token);
                incumbent.WorkspaceMembers.Add(new WorkspaceMember
                {
                    TenantId = fixture.Graph.TenantId, WorkspaceId = workspace, UserId = applicant,
                    Role = WorkspaceRole.Member, Status = MembershipStatus.Active, JoinedAt = Now
                });
                await incumbent.SaveChangesAsync(deadline.Token);
                await held.CommitAsync(deadline.Token);
                committed = true;
            }
            finally
            {
                if (!committed)
                    await held.RollbackAsync(CancellationToken.None);
                await approval;
            }

            Assert.False(await approval);
            await using var observer = fixture.Factory.CreateDbContext();
            var request = await observer.Set<WorkspaceAdmissionRequest>().SingleAsync(CancellationToken.None);
            Assert.Equal(WorkspaceAdmissionRequestStatus.Pending, request.Status);
            Assert.Equal(1L, request.VersionNo);
            Assert.Equal(1, await observer.WorkspaceMembers.CountAsync(row => row.UserId == applicant, CancellationToken.None));
            Assert.Empty(await observer.AuditLogs.ToListAsync(CancellationToken.None));
            Assert.Empty(await observer.OutboxEvents.ToListAsync(CancellationToken.None));
        });

    private static async Task WaitForBlockedApprovalsAsync(string connectionString, int expected,
        CancellationToken cancellationToken)
    {
        await using var observer = new NpgsqlConnection(connectionString);
        await observer.OpenAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            SELECT count(*) FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'
              AND cardinality(pg_blocking_pids(pid)) > 0
            """, observer);
        while (true)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (Convert.ToInt64(await command.ExecuteScalarAsync(cancellationToken)) >= expected)
                return;
            await Task.Delay(25, cancellationToken);
        }
    }

    private static Task WithIntegratedAsync(Func<IntegratedFixture, Task> scenario) =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async connectionString =>
            {
                var graph = await SeedAsync(connectionString);
                var applicantActors = new List<FixedActor>();
                await using (var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(connectionString))
                {
                    foreach (var intent in graph.Intents)
                    {
                        var user = await db.Users.SingleAsync(row => row.Id == intent.ApplicantUserId);
                        var session = new Session
                        {
                            UserId = user.Id, AccountGeneration = user.SessionGeneration,
                            SessionKeyHash = new string('B', 64), ExpiresAt = Now.AddDays(1)
                        };
                        db.Sessions.Add(session);
                        applicantActors.Add(new FixedActor(user.Id, session.Id));
                    }
                    await db.SaveChangesAsync();
                }

                // Create only the isolated admission tables, not another copy
                // of the migrated production model. No production migration is changed.
                await using (var schema = new AdmissionSchemaContext(
                    new DbContextOptionsBuilder<AdmissionSchemaContext>().UseNpgsql(connectionString).Options))
                    await PostgreSqlMigrationTestDatabase.ExecuteAsync(connectionString, schema.Database.GenerateCreateScript());

                await WorkspaceAdmissionSchemaQualification.AddParentConstraintsAsync(connectionString);
                var tenant = TenantContext(graph.TenantId);
                await using var services = new ServiceCollection()
                    .AddEntityFrameworkNpgsql()
                    .AddSingleton<IModelCustomizer>(provider =>
                        new AdmissionModelCustomizer(provider.GetRequiredService<ModelCustomizerDependencies>()))
                    .BuildServiceProvider();
                var options = new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(connectionString)
                    .UseInternalServiceProvider(services).Options;
                var factory = new IntegratedFactory(options, tenant);
                await scenario(new IntegratedFixture(connectionString, graph, factory, tenant, applicantActors));
            });

    // Test-only EF composition. The production AppDbContext and migration
    // snapshots remain untouched; all writes use one actual AppDbContext.
    public sealed class AdmissionModelCustomizer(ModelCustomizerDependencies dependencies) : ModelCustomizer(dependencies)
    {
        public override void Customize(ModelBuilder modelBuilder, DbContext context)
        {
            base.Customize(modelBuilder, context);
            WorkspaceAdmissionPersistenceModel.Configure(modelBuilder);
            WorkspaceAdmissionPersistenceModel.ConfigureExistingParents(modelBuilder);
        }
    }

    private sealed class AdmissionSchemaContext(DbContextOptions<AdmissionSchemaContext> options) : DbContext(options)
    {
        protected override void OnModelCreating(ModelBuilder modelBuilder) =>
            WorkspaceAdmissionPersistenceModel.Configure(modelBuilder);
    }

    private sealed class IntegratedFactory(DbContextOptions<AppDbContext> options, ICurrentTenant tenant) : IDbContextFactory<AppDbContext>
    {
        public AppDbContext CreateDbContext() => new(options, tenant);
    }

    private sealed class IntegratedFixture(string connectionString, Fixture graph, IntegratedFactory factory,
        ICurrentTenant tenant, IReadOnlyList<FixedActor> applicantActors)
    {
        public string ConnectionString { get; } = connectionString;
        public Fixture Graph { get; } = graph;
        public IntegratedFactory Factory { get; } = factory;
        public VerifiedIdentity Verified { get; } = new(graph.TenantId,
            graph.Intents.Select(item => item.ApplicantUserId));
        public WorkspaceAdmissionCommands ManagerCommands =>
            Commands(new FixedActor(Graph.ManagerId, Graph.SessionId));

        public ICurrentTenant Tenant => tenant;
        public FixedActor ApplicantActor(int index) => applicantActors[index];

        public WorkspaceAdmissionQueries ManagerQueries =>
            Queries(new FixedActor(Graph.ManagerId, Graph.SessionId));

        public WorkspaceAdmissionQueries ApplicantQueries(int index) => Queries(applicantActors[index]);
        public WorkspaceAdmissionCommands ApplicantCommands(int index) => Commands(applicantActors[index]);

        private WorkspaceAdmissionQueries Queries(FixedActor actor)
        {
            var clock = new FixedClock(Now);
            return new WorkspaceAdmissionQueries(actor, tenant, new WorkspaceAdmissionCredentials(new Sha256TokenHasher()),
                new AppDbContextWorkspaceAdmissionReadStore(Factory, clock,
                    new AppDbContextWorkspaceAdmissionAuthority(clock, Verified)));
        }

        private WorkspaceAdmissionCommands Commands(FixedActor actor)
        {
            var clock = new FixedClock(Now);
            return new WorkspaceAdmissionCommands(actor, tenant,
                new WorkspaceAdmissionCredentials(new Sha256TokenHasher()),
                new PostgreSqlWorkspaceAdmissionCommands<AppDbContext>(Factory, clock,
                    new AppDbContextWorkspaceAdmissionAuthority(clock, Verified),
                    new AppDbContextWorkspaceAdmissionReviewEffects(actor, tenant, clock)));
        }

        public async Task<WorkspaceAdmissionReviewItem[]> SubmitPairAsync()
        {
            var issued = await ManagerCommands.IssueAsync(Graph.WorkspaceId, 2, 7);
            Assert.NotNull(issued);
            var first = await Commands(applicantActors[0]).SubmitAsync(issued.Token);
            var second = await Commands(applicantActors[1]).SubmitAsync(issued.Token);
            Assert.NotNull(first);
            Assert.NotNull(second);
            return
            [
                new WorkspaceAdmissionReviewItem(issued.LinkId, first.RequestId, 1, 3),
                new WorkspaceAdmissionReviewItem(issued.LinkId, second.RequestId, 1, 3)
            ];
        }
    }

    // Only verified-identity evidence is synthetic in these combined tests;
    // all account, session, membership, lock and side-effect reads/writes use PostgreSQL.
    private sealed class VerifiedIdentity(Guid tenantId, IEnumerable<Guid> userIds) : IWorkspaceAdmissionVerifiedIdentitySource
    {
        private readonly HashSet<Guid> _verified = new(userIds);

        public void Remove(Guid userId) => _verified.Remove(userId);

        public async Task<bool> IsVerifiedLockedAsync(AppDbContext db, Guid requestedTenantId, Guid userId,
            CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Assert.NotNull(db.Database.CurrentTransaction);
            return tenantId == requestedTenantId && _verified.Contains(userId) &&
                await db.TenantUsers.AsNoTracking().AnyAsync(
                    member => member.TenantId == requestedTenantId && member.UserId == userId, cancellationToken);
        }
    }

    private static async Task<Fixture> SeedAsync(string connectionString)
    {
        await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(connectionString);
        var tenant = new Tenant(Guid.NewGuid())
        {
            Name = "Synthetic admission tenant",
            DisplayName = "Synthetic admission tenant",
            Slug = "admission-membership",
            Status = TenantStatus.Active
        };
        var manager = User("manager");
        var first = User("first");
        var second = User("second");
        db.Tenants.Add(tenant);
        db.Users.AddRange(manager, first, second);
        var workspace = new Workspace
        {
            TenantId = tenant.Id, Name = "Synthetic Workspace", Slug = "admission-workspace",
            Status = WorkspaceStatus.Active, CreatedByUserId = manager.Id
        };
        db.Workspaces.Add(workspace);
        foreach (var user in new[] { manager, first, second })
            db.TenantUsers.Add(new TenantUser
            {
                TenantId = tenant.Id, UserId = user.Id, Role = TenantUserRole.Member,
                Status = TenantUserStatus.Active, JoinedAt = Now
            });
        db.WorkspaceMembers.Add(new WorkspaceMember
        {
            TenantId = tenant.Id, WorkspaceId = workspace.Id, UserId = manager.Id,
            Role = WorkspaceRole.Owner, Status = MembershipStatus.Active, JoinedAt = Now
        });
        var general = new Conversation
        {
            TenantId = tenant.Id, WorkspaceId = workspace.Id, CreatedByUserId = manager.Id,
            Type = ConversationType.WorkspaceChannel, DefaultKind = ConversationDefaultKind.WorkspaceGeneral,
            Visibility = ConversationVisibility.PublicWithinScope, Title = "general"
        };
        db.Conversations.Add(general);
        var session = new Session
        {
            UserId = manager.Id, AccountGeneration = manager.SessionGeneration,
            SessionKeyHash = new string('A', 64), ExpiresAt = Now.AddDays(1)
        };
        db.Sessions.Add(session);
        await db.SaveChangesAsync();
        return new Fixture(tenant.Id, workspace.Id, manager.Id, session.Id, general.Id,
            [new(Guid.NewGuid(), first.Id), new(Guid.NewGuid(), second.Id)]);
    }

    private static User User(string suffix) => new()
    {
        DisplayName = "Synthetic " + suffix,
        Email = suffix + "@example.invalid",
        NormalizedEmail = (suffix + "@example.invalid").ToUpperInvariant(),
        SessionGeneration = Guid.NewGuid(),
        Status = UserStatus.Active
    };

    private static CurrentTenantService TenantContext(Guid tenantId)
    {
        var tenant = new CurrentTenantService();
        tenant.SetTenant(tenantId, "admission-membership");
        return tenant;
    }

    private static AppDbContext Open(string connectionString, ICurrentTenant tenant) =>
        new(new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(connectionString).Options, tenant);

    private static async Task AssertNoEffectsAsync(string connectionString, Fixture fixture)
    {
        await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(connectionString);
        Assert.Equal(0, await db.WorkspaceMembers.CountAsync(member =>
            member.WorkspaceId == fixture.WorkspaceId && member.UserId != fixture.ManagerId));
        Assert.Equal(0, await db.ConversationMembers.CountAsync(member => member.ConversationId == fixture.GeneralId));
        Assert.Equal(0, await db.AuditLogs.CountAsync(row => row.TenantId == fixture.TenantId));
        Assert.Equal(0, await db.OutboxEvents.CountAsync(row => row.TenantId == fixture.TenantId));
    }

    private static async Task AssertCommittedEffectsAsync(string connectionString, Fixture fixture)
    {
        await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(connectionString);
        var ids = fixture.Intents.Select(item => item.ApplicantUserId).Order().ToArray();
        var members = await db.WorkspaceMembers.AsNoTracking().Where(member =>
            member.TenantId == fixture.TenantId && member.WorkspaceId == fixture.WorkspaceId &&
            member.UserId != fixture.ManagerId).ToListAsync();
        Assert.Equal(ids, members.Select(member => member.UserId).Order().ToArray());
        foreach (var member in members)
        {
            Assert.Equal(WorkspaceRole.Member, member.Role);
            Assert.Equal(MembershipStatus.Active, member.Status);
            Assert.Equal(Now, member.JoinedAt);
        }
        var participants = await db.ConversationMembers.AsNoTracking()
            .Where(member => member.ConversationId == fixture.GeneralId).ToListAsync();
        Assert.Equal(ids, participants.Select(member => member.UserId).Order().ToArray());
        foreach (var member in participants)
        {
            Assert.Equal(ConversationMemberRole.Member, member.Role);
            Assert.True(member.CanRead);
            Assert.True(member.CanPost);
            Assert.True(member.CanCreateThread);
            Assert.False(member.CanManageMembers);
        }
        var audits = await db.AuditLogs.AsNoTracking().Where(row => row.TenantId == fixture.TenantId).ToListAsync();
        Assert.Equal(2, audits.Count);
        foreach (var audit in audits)
        {
            Assert.Equal(WorkspaceAdmissionMembershipStager.RequiredAuditAction, audit.Action);
            Assert.Equal(fixture.ManagerId, audit.ActorUserId);
            Assert.Equal(fixture.WorkspaceId, audit.WorkspaceId);
            Assert.NotNull(audit.MetadataJson);
        }
        var events = await db.OutboxEvents.AsNoTracking().Where(row => row.TenantId == fixture.TenantId).ToListAsync();
        Assert.Equal(4, events.Count);
        Assert.All(events, item => Assert.Equal("Security.AuthorizationStateChanged.v1", item.EventType));
        foreach (var id in ids)
            Assert.Equal(2, events.Count(item => item.AggregateId == id));
        Assert.Equal(3, await db.TenantUsers.CountAsync(row => row.TenantId == fixture.TenantId));
        Assert.Equal(1, await db.Sessions.CountAsync(row => row.UserId == fixture.ManagerId));
    }

    private sealed record Fixture(Guid TenantId, Guid WorkspaceId, Guid ManagerId, Guid SessionId,
        Guid GeneralId, IReadOnlyList<WorkspaceAdmissionMembershipIntent> Intents);
    private sealed record FixedClock(DateTimeOffset UtcNow) : IClock;
    private sealed record FixedActor(Guid ActorId, Guid ActorSessionId) : ICurrentUser
    {
        public Guid? UserId => ActorId;
        public Guid? SessionId => ActorSessionId;
        public string? Email => null;
        public SystemRole? SystemRole => null;
        public bool IsAuthenticated => true;
    }
}
