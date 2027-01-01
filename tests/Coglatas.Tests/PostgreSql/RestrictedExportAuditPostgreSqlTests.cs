using System.Text;
using System.Text.Json;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.StudentRecords;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Audit;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Infrastructure.Security;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Npgsql;

namespace Coglatas.Tests.PostgreSql;

[Collection("PostgreSqlTaskV1")]
[Trait("Category", "PostgreSQLIntegration")]
[Trait("Scope", "Issue3932")]
public sealed class RestrictedExportAuditPostgreSqlTests
{
    [PostgreSqlFact]
    public Task DisposedRequestsPersistOnlyMetadataWithEachGrantTransitionAndRepeat() =>
        WithFixture(async f =>
        {
            var id = await f.IssueAsync();
            await f.AssertStateAsync(id, built: false, downloads: 0);
            await using (var foreign = f.Open(f.OtherTenant))
            {
                var service = f.Service(foreign, f.OtherTenant);
                Assert.False((await service.RequestRestrictedExportAsync(f.Record.Id, Request)).IsSuccess);
                Assert.False((await service.BuildRestrictedExportAsync(id)).IsSuccess);
                Assert.False((await service.DownloadRestrictedExportAsync(id)).IsSuccess);
                Assert.Empty(await foreign.ExportPackageGrants.ToListAsync());
                Assert.Empty(await foreign.AuditLogs.ToListAsync());
            }
            await f.BuildAsync(id);
            await f.AssertStateAsync(id, built: true, downloads: 0);
            for (var count = 1; count <= 2; ++count)
            {
                await using (var db = f.Open())
                {
                    var download = await f.Service(db).DownloadRestrictedExportAsync(id);
                    Assert.True(download.IsSuccess);
                    AssertPayload(download.Value!);
                }
                await f.AssertStateAsync(id, built: true, downloads: count);
            }
        });

    [PostgreSqlFact]
    public Task StagingFailureCancellationAndLateAuditRejectionLeaveNoPartialEffects() =>
        WithFixture(async f =>
        {
            await using (var db = f.Open())
            {
                db.ChangeTracker.Tracked += (_, args) =>
                {
                    if (args.Entry.Entity is AuditLog { Action: "export_package.grant_issued" })
                        throw new InvalidOperationException("Synthetic second audit staging failure.");
                };
                await Assert.ThrowsAsync<InvalidOperationException>(() =>
                    f.Service(db).RequestRestrictedExportAsync(f.Record.Id, Request));
            }
            await using (var reader = f.Open())
            {
                Assert.Empty(await reader.ExportPackageGrants.ToListAsync());
                Assert.Empty(await reader.AuditLogs.ToListAsync());
            }

            var id = await f.IssueAsync();
            using var cancellation = new CancellationTokenSource();
            await using (var db = f.Open())
            {
                CancelOnAuditStaging(db, cancellation);
                await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
                    f.Service(db).BuildRestrictedExportAsync(id, cancellation.Token));
            }
            await f.AssertStateAsync(id, built: false, downloads: 0);
            await f.BuildAsync(id);

            await using (var db = f.Open())
            {
                await db.Database.ExecuteSqlRawAsync("""
                    CREATE FUNCTION reject_use() RETURNS trigger LANGUAGE plpgsql AS $$
                    BEGIN
                        RAISE EXCEPTION 'Synthetic audit commit failure';
                    END; $$;
                    CREATE CONSTRAINT TRIGGER reject_use_after_save
                    AFTER INSERT ON audit_logs DEFERRABLE INITIALLY DEFERRED
                    FOR EACH ROW WHEN (NEW."Action" = 'export_package.grant_used')
                    EXECUTE FUNCTION reject_use();
                    """);
                var failure = await Assert.ThrowsAsync<PostgresException>(() =>
                    f.Service(db).DownloadRestrictedExportAsync(id));
                Assert.Equal(PostgresErrorCodes.RaiseException, failure.SqlState);
                Assert.Empty(db.ChangeTracker.Entries());
            }
            await f.AssertStateAsync(id, built: true, downloads: 0);
            await using (var retry = f.Open())
            {
                await retry.Database.ExecuteSqlRawAsync("DROP TRIGGER reject_use_after_save ON audit_logs");
                Assert.True((await f.Service(retry).DownloadRestrictedExportAsync(id)).IsSuccess);
            }
            await f.AssertStateAsync(id, built: true, downloads: 1);
        });

    [PostgreSqlFact]
    public Task MissingWorkspaceMembershipConcealsEvenAnInvalidReasonAndAuditsDenial() =>
        WithFixture(async f =>
        {
            await using (var db = f.Open())
            {
                db.WorkspaceMembers.Remove(await db.WorkspaceMembers.SingleAsync());
                await db.SaveChangesAsync();
                var service = f.Service(db);
                var invalid = Request with { Reason = null };
                var missing = await service.RequestRestrictedExportAsync(Guid.NewGuid(), invalid);
                var denied = await service.RequestRestrictedExportAsync(f.Record.Id, invalid);
                Assert.False(denied.IsSuccess);
                Assert.Equal(missing.Error, denied.Error);
            }
            await using var reader = f.Open();
            Assert.False(await reader.ExportPackageGrants.AnyAsync());
            Assert.True(await reader.AuditLogs.AnyAsync(a => a.Action == "export_package.grant_issue_denied"));
        });

    [PostgreSqlFact]
    public Task RejectedIssueAuditFailureAndCallerRollbackCannotLeakPartialEffects() =>
        WithFixture(async f =>
        {
            await using (var db = f.Open())
            {
                db.ChangeTracker.Tracked += (_, args) =>
                {
                    if (args.Entry.Entity is AuditLog { Action: "export_package.grant_issue_denied" })
                        throw new InvalidOperationException("Synthetic denial audit staging failure.");
                };
                await Assert.ThrowsAsync<InvalidOperationException>(() =>
                    f.Service(db).RequestRestrictedExportAsync(f.Record.Id, Request with { Reason = null }));
            }
            await using (var db = f.Open())
            await using (var caller = await db.Database.BeginTransactionAsync())
            {
                await Assert.ThrowsAsync<InvalidOperationException>(async () =>
                    await f.Service(db).RequestRestrictedExportAsync(f.Record.Id, Request));
                Assert.Same(caller, db.Database.CurrentTransaction);
                await caller.RollbackAsync();
            }
            await using var reader = f.Open();
            Assert.False(await reader.ExportPackageGrants.AnyAsync());
            Assert.False(await reader.AuditLogs.AnyAsync());
            Assert.False(await reader.SecurityEvents.AnyAsync());
        });

    [PostgreSqlFact]
    public Task RecheckPreviouslyTrackedSessionAndGrantAfterCommittedRevocation() =>
        WithFixture(async f =>
        {
            var id = await f.IssueAsync();
            await f.BuildAsync(id);
            await using var export = f.Open();
            await export.ExportPackageGrants.LoadAsync();
            await export.Sessions.LoadAsync();
            await using (var revoke = f.Open())
            {
                var session = await revoke.Sessions.SingleAsync();
                session.RevokedAt = DateTimeOffset.UtcNow;
                await revoke.SaveChangesAsync();
                Assert.False((await f.Service(export).DownloadRestrictedExportAsync(id)).IsSuccess);

                session.RevokedAt = null;
                var grant = await revoke.ExportPackageGrants.SingleAsync();
                grant.RevokedAt = DateTimeOffset.UtcNow;
                await revoke.SaveChangesAsync();
                Assert.False((await f.Service(export).DownloadRestrictedExportAsync(id)).IsSuccess);
            }
            await using var reader = f.Open();
            Assert.Null((await reader.ExportPackageGrants.SingleAsync()).DownloadedAt);
            Assert.False(await reader.AuditLogs.AnyAsync(a => a.Action == "export_package.grant_used"));
            Assert.True(await reader.AuditLogs.AnyAsync(a => a.EntityId == id && a.Action == "export_package.grant_revoked"));
        });

    [PostgreSqlFact]
    public Task CommittedFieldRevocationWinsAgainstWaitingDownloadEvenWithTrackedAuthority() =>
        WithFixture(async f =>
        {
            var id = await f.IssueAsync();
            await f.BuildAsync(id);
            await using (var export = f.Open())
            await using (var revoke = f.Open())
            {
                await export.Database.OpenConnectionAsync();
                await export.WorkspaceMembers.LoadAsync();
                await export.ExportPackageGrants.LoadAsync();
                await using var transaction = await revoke.Database.BeginTransactionAsync();
                await DemoteAsync(revoke);
                using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
                var request = f.Service(export).DownloadRestrictedExportAsync(id, timeout.Token);
                try
                {
                    await WaitForBlockAsync(f, revoke, export, timeout.Token);
                }
                finally
                {
                    await transaction.CommitAsync();
                }
                var result = await request;
                Assert.False(result.IsSuccess);
                Assert.Null(result.Value);
            }
            await using var reader = f.Open();
            Assert.Null((await reader.ExportPackageGrants.SingleAsync()).DownloadedAt);
            Assert.False(await reader.AuditLogs.AnyAsync(a => a.Action == "export_package.grant_used"));
            Assert.True(await reader.AuditLogs.AnyAsync(a =>
                a.EntityId == id && a.Action == "export_package.reauthorization_failed"));
        });

    [PostgreSqlFact]
    public Task ReleaseHoldsAuthorityUntilCommitAndTheNextAttemptSeesRevocation() =>
        WithFixture(async f =>
        {
            var id = await f.IssueAsync();
            await f.BuildAsync(id);
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
            var gate = new CommitGate();
            await using (var export = f.Open(interceptor: gate))
            await using (var revoke = f.Open())
            {
                await revoke.Database.OpenConnectionAsync();
                var request = f.Service(export).DownloadRestrictedExportAsync(id, timeout.Token);
                await gate.Reached.Task.WaitAsync(timeout.Token);
                var change = DemoteAsync(revoke, timeout.Token);
                try
                {
                    await WaitForBlockAsync(f, export, revoke, timeout.Token);
                }
                finally
                {
                    gate.Release.TrySetResult();
                }
                Assert.True((await request).IsSuccess);
                await change;
            }
            await f.AssertStateAsync(id, built: true, downloads: 1);
            await using var denied = f.Open();
            Assert.False((await f.Service(denied).DownloadRestrictedExportAsync(id)).IsSuccess);
        });

    private static void CancelOnAuditStaging(AppDbContext db, CancellationTokenSource cancellation)
    {
        db.ChangeTracker.Tracked += (_, args) =>
        {
            if (args.Entry.Entity is AuditLog { Action: "export_package.reauthorization_passed" })
                cancellation.Cancel();
        };
    }

    private static async Task WaitForBlockAsync(Fixture f, AppDbContext holder, AppDbContext waiter, CancellationToken token)
    {
        var holdingPid = ((NpgsqlConnection)holder.Database.GetDbConnection()).ProcessID;
        var waitingPid = ((NpgsqlConnection)waiter.Database.GetDbConnection()).ProcessID;
        await using var reader = f.Open();
        while (!await reader.Database.SqlQuery<bool>(
            $"SELECT {holdingPid} = ANY(pg_blocking_pids({waitingPid})) AS \"Value\"").SingleAsync(token))
        {
            await Task.Delay(20, token);
        }
    }

    private static async Task DemoteAsync(AppDbContext db, CancellationToken token = default)
    {
        var member = await db.WorkspaceMembers.SingleAsync(token);
        member.Role = WorkspaceRole.Adviser;
        await db.SaveChangesAsync(token);
    }

    private sealed class CommitGate : DbTransactionInterceptor
    {
        public TaskCompletionSource Reached { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public override async ValueTask<InterceptionResult> TransactionCommittingAsync(
            System.Data.Common.DbTransaction transaction,
            TransactionEventData eventData,
            InterceptionResult result,
            CancellationToken cancellationToken = default)
        {
            Reached.TrySetResult();
            await Release.Task.WaitAsync(cancellationToken);
            return result;
        }
    }

    private const string FieldMarker = "synthetic-permitted-marker";
    private const string HiddenMarker = "synthetic-unrequested-marker";
    private static readonly StudentRecordExportRequest Request =
        new([StudentRecordDataPolicy.HealthNotes], "Synthetic review purpose");

    private static void AssertPayload(StudentRecordExportPackageResponse package)
    {
        using var json = JsonDocument.Parse(package.Content);
        var fields = json.RootElement.GetProperty("studentRecord").GetProperty("restrictedFields");
        Assert.Single(fields.EnumerateObject().Select(field => field.Name));
        Assert.True(fields.GetProperty(StudentRecordDataPolicy.HealthNotes).GetString() == FieldMarker);
        Assert.False(Encoding.UTF8.GetString(package.Content).Contains(HiddenMarker, StringComparison.Ordinal));
    }

    private static Task WithFixture(Func<Fixture, Task> scenario) =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                var f = new Fixture(database);
                await f.SeedAsync();
                await scenario(f);
            });

    private sealed record Actor(Guid Id, Guid Session) : ICurrentUser
    {
        public Guid? UserId => Id;
        public Guid? SessionId => Session;
        public string Email => "synthetic@example.test";
        public SystemRole? SystemRole => global::Coglatas.Domain.Enums.SystemRole.User;
        public bool IsAuthenticated => true;
    }

    private sealed class Fixture(string database)
    {
        private readonly Actor _actor = new(Guid.NewGuid(), Guid.NewGuid());
        private readonly CurrentTenantService _tenant = new();
        public CurrentTenantService OtherTenant { get; } = new();
        public StudentRecord Record { get; } = new() { HealthNotes = FieldMarker, GuardianContact = HiddenMarker };

        public async Task SeedAsync()
        {
            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var home = new Tenant { Name = "Home", Slug = "home", DisplayName = "Home" };
            var other = new Tenant { Name = "Other", Slug = "other", DisplayName = "Other" };
            _tenant.SetTenant(home.Id, home.Slug);
            OtherTenant.SetTenant(other.Id, other.Slug);
            var user = new User
            {
                Id = _actor.Id, DisplayName = "Synthetic", Email = _actor.Email,
                NormalizedEmail = _actor.Email.ToUpperInvariant(), SessionGeneration = Guid.NewGuid()
            };
            var workspace = new Workspace { TenantId = home.Id, Name = "Test", Slug = "test", CreatedByUserId = _actor.Id };
            Record.TenantId = home.Id;
            Record.WorkspaceId = workspace.Id;
            db.AddRange(home, other, user, workspace, Record,
                new Session
                {
                    Id = _actor.Session, UserId = _actor.Id, AccountGeneration = user.SessionGeneration,
                    ExpiresAt = DateTimeOffset.UtcNow.AddHours(1), SessionKeyHash = Guid.NewGuid().ToString("N")
                },
                new TenantUser
                {
                    TenantId = home.Id, UserId = _actor.Id, Status = TenantUserStatus.Active, JoinedAt = DateTimeOffset.UtcNow
                },
                new WorkspaceMember
                {
                    TenantId = home.Id, WorkspaceId = workspace.Id, UserId = _actor.Id,
                    Role = WorkspaceRole.Admin, Status = MembershipStatus.Active
                });
            await db.SaveChangesAsync();
        }

        public AppDbContext Open(CurrentTenantService? scope = null, IInterceptor? interceptor = null)
        {
            var options = new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(database);
            if (interceptor is not null) options.AddInterceptors(interceptor);
            return new AppDbContext(options.Options, scope ?? _tenant);
        }

        public StudentRecordService Service(AppDbContext db, CurrentTenantService? scope = null)
        {
            var workspaces = new WorkspaceRepository(db);
            var clock = new SystemClock();
            return new StudentRecordService(new StudentRecordRepository(db), new StudentRecordExportGrantRepository(db),
                new StudentRecordAuthorizationService(workspaces, new WorkspaceSchoolAccessContextProvider(workspaces)),
                _actor, scope ?? _tenant, clock, new EfUnitOfWork(db), new DbAuditLogger(db, clock, _actor, scope ?? _tenant));
        }

        public async Task<Guid> IssueAsync()
        {
            await using var db = Open();
            var result = await Service(db).RequestRestrictedExportAsync(Record.Id, Request);
            Assert.True(result.IsSuccess);
            return result.Value!.ExportPackageGrantId;
        }

        public async Task BuildAsync(Guid id)
        {
            await using var db = Open();
            var result = await Service(db).BuildRestrictedExportAsync(id);
            Assert.True(result.IsSuccess);
            AssertPayload(result.Value!);
        }

        public async Task AssertStateAsync(Guid id, bool built, int downloads)
        {
            await using var reader = Open();
            var grant = await reader.ExportPackageGrants.SingleAsync();
            Assert.Equal(id, grant.Id);
            Assert.Equal(built, grant.BuiltAt.HasValue);
            Assert.Equal(downloads > 0, grant.DownloadedAt.HasValue);
            var logs = await reader.AuditLogs.Where(a => a.EntityType == "ExportPackageGrant").ToListAsync();
            Assert.Equal(2 + (built ? 1 : 0) + 2 * downloads, logs.Count);
            Assert.Single(logs, a => a.Action == "export_package.grant_issued");
            Assert.Equal(downloads, logs.Count(a => a.Action == "export_package.grant_used"));
            Assert.All(logs, a =>
            {
                Assert.Equal(_actor.Id, a.ActorUserId);
                Assert.Equal(id, a.EntityId);
                Assert.Equal(_tenant.TenantId, a.TenantId);
                Assert.Equal(Record.WorkspaceId, a.WorkspaceId);
                var text = a.Summary + a.MetadataJson;
                Assert.False(text.Contains(FieldMarker, StringComparison.Ordinal));
                Assert.False(text.Contains(HiddenMarker, StringComparison.Ordinal));
                Assert.False(text.Contains(Request.Reason!, StringComparison.Ordinal));
                using var metadata = JsonDocument.Parse(a.MetadataJson!);
                Assert.Equal(id, metadata.RootElement.GetProperty("grantId").GetGuid());
                Assert.True(metadata.RootElement.GetProperty("decision").GetString() == "allow");
            });
        }
    }
}
