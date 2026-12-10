using System.Data.Common;
using System.Text.Json;
using System.Text.Json.Nodes;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.ProjectIde.Runtime;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Domain.ProjectIde;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Npgsql;
using static Coglatas.Tests.ProjectIde.CompilerContractFixtures;

namespace Coglatas.Tests.ProjectIde;

public sealed class ProjectHistoryRuntimeTests
{
    private static readonly DateTimeOffset Now = new(2026, 11, 26, 0, 0, 0, TimeSpan.Zero);
    private static readonly ProjectHistoryOperations Operations = new(new("fixture.history.query"), new("fixture.history.read"),
        new("fixture.history.compare"), new("fixture.history.navigate"), new("fixture.history.export"), new("fixture.history.revert"),
        new SecurityOperationRef("fixture.history.delete"));

    [Fact]
    public void HistoryIdentityRejectsDigestEnvelopeMembersThatCannotBeStored()
    {
        var history = new HistoryFixture();
        ContentDigest Extended(ContentDigest original) => ContentDigest.Parse(Json(Obj(new
        {
            algorithm = ContentDigest.Algorithm, value = original.Value, extension = "opaque"
        })));
        Assert.Equal(history.After, new ProjectHistorySource(history.After.Context, history.After.SourceDigest, history.After.InputDigest));
        Assert.Throws<ArgumentException>("sourceDigest", () =>
            new ProjectHistorySource(history.After.Context, Extended(history.After.SourceDigest), history.After.InputDigest));
        Assert.Throws<ArgumentException>("inputDigest", () =>
            new ProjectHistorySource(history.After.Context, history.After.SourceDigest, Extended(history.After.InputDigest)));
    }

    [Fact]
    public async Task QueryAndNavigationUseExactAuthorizedLineageWhileExportRequiresItsOwnOperation()
    {
        var history = new HistoryFixture();
        var tenant = new TenantFixture(history.Before.Context.Branch.TenantId.Value);
        await using var db = tenant.CreateMemoryContext();
        var service = await tenant.CreateServiceAsync(db, history);
        var deniedRevision = history.Before.Revision.RevisionId.Value;
        history.Allowed = (_, source) => source.RevisionId != deniedRevision;

        var foreignBranch = new BranchRef(TenantId.New(), history.After.Revision.Branch.ProjectId, history.After.Revision.Branch.BranchId);
        var foreign = new ProjectHistorySource(SourceRevisionContext.Committed(new(foreignBranch, history.After.Revision.RevisionId)),
            history.After.SourceDigest, history.After.InputDigest);
        Assert.Equal(ProjectHistoryAccessState.NotFoundOrDenied, (await service.QueryAsync(foreign)).State);
        var metadataOnly = await service.QueryAsync(history.After);
        Assert.Equal(ProjectHistoryAccessState.Ready, metadataOnly.State);
        Assert.Equal(new[] { history.After.Revision }, metadataOnly.Value);
        history.UseDeltaAnchor = true;
        Assert.Equal(ProjectHistoryAccessState.NotFoundOrDenied, (await service.MaterializeAsync(history.After)).State);
        Assert.Equal(0, history.Loads);
        history.UseDeltaAnchor = false;

        history.Allowed = (operation, _) => operation != Operations.Export;
        var query = await service.QueryAsync(history.After);
        Assert.Equal(ProjectHistoryAccessState.Ready, query.State);
        Assert.Equal(new[] { history.After.Revision }, query.Value);
        Assert.Equal(0, history.Loads);
        var document = await service.NavigateAsync(history.After, history.AfterSource.Documents[0].DocumentId);
        Assert.Equal(history.AfterSource.Documents[0].Data, document.Value?.Data);
        Assert.Equal(ProjectHistoryAccessState.NotFoundOrDenied, (await service.ExportAsync(history.After)).State);

        history.Allowed = (_, _) => true;
        Assert.Equal(history.AfterSource.Data, (await service.ExportAsync(history.After)).Value);
    }

    [Fact]
    public async Task ComparisonUsesCommittedInputDigestAndWithholdsDeletedWindows()
    {
        var history = new HistoryFixture();
        var tenant = new TenantFixture(history.Before.Context.Branch.TenantId.Value);
        await using var db = tenant.CreateMemoryContext();
        var service = await tenant.CreateServiceAsync(db, history);

        var compared = await service.CompareAsync(history.Before, history.After);
        Assert.Equal(ProjectHistoryAccessState.Ready, compared.State);
        Assert.Equal(SemanticDiffState.Complete, compared.Value?.State);
        Assert.NotEmpty(compared.Value!.Changes);

        history.ReplaceInputs = true;
        var corrupt = await service.CompareAsync(history.Before, history.After);
        Assert.Equal(ProjectHistoryAccessState.Unavailable, corrupt.State);
        Assert.Null(corrupt.Value);
        history.ReplaceInputs = false;

        var settings = Settings();
        var snapshot = Obj(new
        {
            snapshotId = Id(70), version = "1", digest = history.After.SourceDigest.Data.Value,
            context = history.After.Context.Data.Value, coverage = "coglatas.complete", asOf = (string?)null
        });
        settings["authorizedExternalSnapshots"] = new JsonArray(snapshot);
        var valid = Input(settings, history.AfterSource);
        Assert.Equal(JsonValueKind.Null, valid.Settings.Value.GetProperty("authorizedExternalSnapshots")[0].GetProperty("asOf").ValueKind);
        var malformed = JsonNode.Parse(valid.ToEnvelope().CanonicalText)!.AsObject();
        Assert.True(malformed["manifest"]!["settings"]!["authorizedExternalSnapshots"]![0]!.AsObject().Remove("asOf"));
        var malformedEnvelope = Json(malformed);
        Assert.Throws<FormatException>(() => CompilerInputManifest.ReadEnvelope(history.AfterSource, malformedEnvelope));
        history.AfterInputOverride = malformedEnvelope;
        var malformedComparison = await service.CompareAsync(history.Before, history.After);
        Assert.Equal(ProjectHistoryAccessState.Unavailable, malformedComparison.State);
        Assert.Null(malformedComparison.Value);
        history.AfterInputOverride = null;

        history.AfterLoad = () => { history.Retained = false; return Task.CompletedTask; };
        var tombstoned = await service.MaterializeAsync(history.After);
        Assert.Equal(ProjectHistoryAccessState.NotFoundOrDenied, tombstoned.State);
        Assert.Null(tombstoned.Value);
    }

    [Fact]
    public async Task RevertPreviewsAnInverseAgainstTheExactRetainedHeadAndWithholdsAfterHeadMovement()
    {
        var history = new HistoryFixture();
        var tenant = new TenantFixture(history.Before.Context.Branch.TenantId.Value);
        await using var db = tenant.CreateMemoryContext();
        var service = await tenant.CreateServiceAsync(db, history);
        var proposal = DraftRenameTests.Proposal(Input(source: history.HeadSource), 80);
        var preview = await service.PreviewRevertAsync(history.Before, history.After, history.Head, proposal);
        Assert.Equal(ProjectHistoryAccessState.Ready, preview.State);
        var plan = Assert.IsType<ProjectDraftRevertPlan>(preview.Value?.Plan);
        Assert.Equal(history.Head.Revision, plan.After.Source.Context.Proposal?.CapturedTargetHead);
        Assert.Equal(history.After.Revision, plan.RevertedRevision);
        Assert.Equal(history.BeforeSource.Documents[0].LogicalName, plan.After.Source.Documents[0].LogicalName);

        history.AfterLoad = () => { history.Latest = history.After.Revision; return Task.CompletedTask; };
        var stale = await service.PreviewRevertAsync(history.Before, history.After, history.Head, proposal);
        Assert.Equal(ProjectHistoryAccessState.NotFoundOrDenied, stale.State);
        Assert.Null(stale.Value);
    }

    [PostgreSqlFact]
    [Trait("Category", "PostgreSQLIntegration")]
    public Task PersistedSessionRevocationDuringHistoryLoadWithholdsThePendingDisclosure() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(PostgreSqlTestEnvironment.RequireConnectionString(), async connection =>
        {
            var history = new HistoryFixture();
            var tenant = new TenantFixture(history.Before.Context.Branch.TenantId.Value);
            await using var seed = PostgreSqlMigrationTestDatabase.CreatePlatformContext(connection);
            await using var requestDb = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(connection).Options, tenant.CurrentTenant);
            await tenant.SeedAsync(seed);
            var service = tenant.Service(requestDb, history);
            Assert.Equal(ProjectHistoryAccessState.Ready, (await service.MaterializeAsync(history.After)).State);
            var sessionId = tenant.Session.Id;
            history.AfterLoad = () => SetSessionRevocationAsync(connection, sessionId, Now);

            var result = await service.ExportAsync(history.After);
            Assert.Equal(ProjectHistoryAccessState.NotFoundOrDenied, result.State);
            Assert.Null(result.Value);

            history.AfterLoad = null;
            await SetSessionRevocationAsync(connection, sessionId, null);
            var publishCheck = history.CurrentChecks + 2;
            history.DuringCurrentCheck = check => check == publishCheck ? SetSessionRevocationAsync(connection, sessionId, Now) : Task.CompletedTask;
            var late = await service.ExportAsync(history.After);
            Assert.Equal(ProjectHistoryAccessState.NotFoundOrDenied, late.State);
            Assert.Null(late.Value);
        });

    private static async Task SetSessionRevocationAsync(string connection, Guid sessionId, DateTimeOffset? revokedAt)
    {
        await using var writer = PostgreSqlMigrationTestDatabase.CreatePlatformContext(connection);
        var session = await writer.Sessions.SingleAsync(item => item.Id == sessionId);
        session.RevokedAt = revokedAt;
        await writer.SaveChangesAsync();
    }

    [PostgreSqlFact]
    [Trait("Category", "PostgreSQLIntegration")]
    public Task PostgreSqlCheckpointsSurviveReconnectAndACommittedTombstoneInvalidatesCapturedViews() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(PostgreSqlTestEnvironment.RequireConnectionString(), async connection =>
        {
            var history = new HistoryFixture();
            var tenant = new TenantFixture(history.Before.Context.Branch.TenantId.Value);
            await using var seed = PostgreSqlMigrationTestDatabase.CreatePlatformContext(connection);
            Assert.True(await seed.Database.SqlQuery<bool>($"""
                SELECT to_regclass('projectide_development.projectide_history_checkpoints') IS NULL
                   AND to_regclass('public.projectide_history_checkpoints') IS NULL AS "Value"
                """).SingleAsync());
            await ProjectHistoryCheckpointDevelopmentSchema.ProvisionAsync(seed);
            await tenant.SeedAsync(seed);
            await InsertCheckpointAsync(seed, history.BeforeSource, 0);
            await InsertCheckpointAsync(seed, history.AfterSource, 1, history.Before.Revision);
            await InsertCheckpointAsync(seed, history.HiddenSource, 2, history.After.Revision);
            await InsertCheckpointAsync(seed, history.HeadSource, 3, history.Hidden.Revision);
            var oversizedParents = JsonSerializer.Serialize(new[]
            {
                new { BranchId = history.Before.Revision.Branch.BranchId.Value, RevisionId = history.Before.Revision.RevisionId.Value,
                    Extra = new string('x', 2048) }
            });
            var oversized = await Assert.ThrowsAsync<PostgresException>(() =>
                InsertCheckpointWithParentsAsync(seed, Source(64), 4, oversizedParents));
            Assert.Equal(PostgresErrorCodes.CheckViolation, oversized.SqlState);

            var options = new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(connection).Options;
            var heads = new FixtureHeads(history.Head.Revision);
            await using (var first = new AppDbContext(options, tenant.CurrentTenant))
            {
                var service = tenant.Service(first, history, new ProjectHistoryCheckpointStore(first, heads));
                Assert.Equal(history.AfterSource.Data, (await service.ExportAsync(history.After)).Value);
            }

            await using var reconnected = new AppDbContext(options, tenant.CurrentTenant);
            var store = new ProjectHistoryCheckpointStore(reconnected, heads);
            var reader = tenant.Service(reconnected, history, store);
            var compare = await reader.CompareAsync(history.Before, history.After);
            Assert.Equal(ProjectHistoryAccessState.Ready, compare.State);
            Assert.Equal(SemanticDiffState.Complete, compare.Value?.State);

            history.Allowed = (_, source) => source.RevisionId != history.Before.Revision.RevisionId.Value;
            var metadata = await reader.QueryAsync(history.After);
            Assert.Equal(ProjectHistoryAccessState.Ready, metadata.State);
            Assert.Equal(new[] { history.After.Revision }, metadata.Value);
            Assert.Equal(ProjectHistoryAccessState.NotFoundOrDenied, (await reader.CompareAsync(history.Before, history.After)).State);
            history.Allowed = (_, _) => true;

            var proposal = DraftRenameTests.Proposal(Input(source: history.HeadSource), 90);
            var inverse = await reader.PreviewRevertAsync(history.Before, history.After, history.Head, proposal);
            Assert.Equal(DraftRevertState.Ready, inverse.Value?.State);
            history.Allowed = (_, source) => source.RevisionId != history.Hidden.Revision.RevisionId.Value;
            var deniedLineage = await reader.PreviewRevertAsync(history.Before, history.After, history.Head, proposal);
            Assert.Equal(ProjectHistoryAccessState.NotFoundOrDenied, deniedLineage.State);
            Assert.Null(deniedLineage.Value);
            history.Allowed = (_, _) => true;
            Assert.True(await reader.DeleteAsync(history.Hidden));
            var missingLineage = await reader.PreviewRevertAsync(history.Before, history.After, history.Head, proposal);
            Assert.Equal(deniedLineage.State, missingLineage.State);
            Assert.Null(missingLineage.Value);

            var captured = Assert.IsType<ProjectHistoryWindow>(await store.CaptureAsync([history.Before, history.After], null, default));
            Assert.True(await store.IsCurrentAsync(captured, null, default));

            var revisionId = history.After.Revision.RevisionId.Value;
            var editing = await Assert.ThrowsAsync<PostgresException>(() => ExecuteHistorySqlAsync(connection, $"""
                UPDATE projectide_development.projectide_history_checkpoints
                SET "SourceBytes" = {history.BeforeSource.Data.ToCanonicalBytes()}
                WHERE "RevisionId" = {revisionId}
                """));
            Assert.Equal(PostgresErrorCodes.CheckViolation, editing.SqlState);
            history.Allowed = (operation, _) => operation != Operations.Delete;
            Assert.False(await reader.DeleteAsync(history.After));
            Assert.Equal(history.AfterSource.Data, (await reader.ExportAsync(history.After)).Value);

            var rollbackDeleteDecisions = 0;
            history.Allowed = (operation, _) => operation != Operations.Delete || ++rollbackDeleteDecisions == 1;
            Assert.False(await reader.DeleteAsync(history.After));
            Assert.Equal(2, rollbackDeleteDecisions);
            Assert.True(await store.IsCurrentAsync(captured, null, default));

            history.Allowed = (_, _) => true;
            var changedInput = new ProjectHistorySource(history.After.Context, history.After.SourceDigest, history.Before.InputDigest);
            Assert.False(await reader.DeleteAsync(changedInput));
            var committedDeleteDecisions = 0;
            history.Allowed = (operation, _) => operation != Operations.Delete || ++committedDeleteDecisions <= 2;
            Assert.True(await reader.DeleteAsync(history.After));
            Assert.Equal(2, committedDeleteDecisions);
            history.Allowed = (_, _) => true;
            Assert.False(await reader.DeleteAsync(history.After));
            Assert.Equal(history.BeforeSource.Data, (await reader.ExportAsync(history.Before)).Value);
            Assert.Null(await store.LoadAsync(captured, default));
            Assert.False(await store.IsCurrentAsync(captured, null, default));
            Assert.Null((await reader.ExportAsync(history.After)).Value);
            Assert.Null((await reader.CompareAsync(history.Before, history.After)).Value);
            Assert.Null((await reader.PreviewRevertAsync(history.Before, history.After, history.Head, proposal)).Value);
            Assert.Equal(1, await seed.Database.SqlQuery<int>($"""
                SELECT count(*)::integer AS "Value" FROM projectide_development.projectide_history_checkpoints
                WHERE "RevisionId" = {revisionId} AND "DeletedAtUtc" IS NOT NULL
                  AND "SourceBytes" IS NULL AND "InputBytes" IS NULL
                """).SingleAsync());
            var restoration = await Assert.ThrowsAsync<PostgresException>(() => ExecuteHistorySqlAsync(connection, $"""
                UPDATE projectide_development.projectide_history_checkpoints
                SET "SourceBytes" = {history.AfterSource.Data.ToCanonicalBytes()}, "DeletedAtUtc" = NULL
                WHERE "RevisionId" = {revisionId}
                """));
            Assert.Equal(PostgresErrorCodes.CheckViolation, restoration.SqlState);
            var physicalRemoval = await Assert.ThrowsAsync<PostgresException>(() => ExecuteHistorySqlAsync(connection, $"""
                DELETE FROM projectide_development.projectide_history_checkpoints WHERE "RevisionId" = {revisionId}
                """));
            Assert.Equal(PostgresErrorCodes.CheckViolation, physicalRemoval.SqlState);
            var truncate = await Assert.ThrowsAsync<PostgresException>(() => ExecuteHistorySqlAsync(connection, $"""
                TRUNCATE TABLE projectide_development.projectide_history_checkpoints
                """));
            Assert.Equal(PostgresErrorCodes.CheckViolation, truncate.SqlState);
            var reinsertion = await Assert.ThrowsAsync<PostgresException>(() =>
                InsertCheckpointAsync(seed, history.AfterSource, 1, history.Before.Revision));
            Assert.Equal(PostgresErrorCodes.UniqueViolation, reinsertion.SqlState);
        });

    [PostgreSqlFact]
    [Trait("Category", "PostgreSQLIntegration")]
    public Task CommittedTombstoneDuringFinalAuthorizationWithholdsHistoryExport() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(PostgreSqlTestEnvironment.RequireConnectionString(), async connection =>
        {
            var history = new HistoryFixture();
            var tenant = new TenantFixture(history.Before.Context.Branch.TenantId.Value);
            await using var seed = PostgreSqlMigrationTestDatabase.CreatePlatformContext(connection);
            await ProjectHistoryCheckpointDevelopmentSchema.ProvisionAsync(seed);
            await tenant.SeedAsync(seed);
            await InsertCheckpointAsync(seed, history.BeforeSource, 0);
            await InsertCheckpointAsync(seed, history.AfterSource, 1, history.Before.Revision);
            var options = new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(connection).Options;
            await using var readDb = new AppDbContext(options, tenant.CurrentTenant);
            await using var deleteDb = new AppDbContext(options, tenant.CurrentTenant);
            var heads = new FixtureHeads(history.Head.Revision);
            var store = new ProjectHistoryCheckpointStore(readDb, heads);
            var reader = tenant.Service(readDb, history, store);
            var deleter = tenant.Service(deleteDb, history, new ProjectHistoryCheckpointStore(deleteDb, heads));
            Assert.Equal(history.AfterSource.Data, (await reader.ExportAsync(history.After)).Value);

            var exportDecisions = 0;
            history.BeforeDecision = async (operation, token) =>
            {
                if (operation == Operations.Export && ++exportDecisions == 3)
                    Assert.True(await deleter.DeleteAsync(history.After, token));
            };
            var result = await reader.ExportAsync(history.After);
            Assert.Equal(3, exportDecisions);
            Assert.Equal(ProjectHistoryAccessState.NotFoundOrDenied, result.State);
            Assert.Null(result.Value);
            history.BeforeDecision = null;
            Assert.Null(await store.CaptureAsync([history.After], null, default));
        });

    [PostgreSqlFact]
    [Trait("Category", "PostgreSQLIntegration")]
    public Task DirectLoadRefusesTombstoneCommittedBetweenBodyQueries() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(PostgreSqlTestEnvironment.RequireConnectionString(), async connection =>
        {
            var history = new HistoryFixture();
            var tenant = new TenantFixture(history.Before.Context.Branch.TenantId.Value);
            await using var seed = PostgreSqlMigrationTestDatabase.CreatePlatformContext(connection);
            await ProjectHistoryCheckpointDevelopmentSchema.ProvisionAsync(seed);
            await tenant.SeedAsync(seed);
            await InsertCheckpointAsync(seed, history.BeforeSource, 0);
            await InsertCheckpointAsync(seed, history.AfterSource, 1, history.Before.Revision);
            var options = new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(connection).Options;
            await using var deleteDb = new AppDbContext(options, tenant.CurrentTenant);
            var heads = new FixtureHeads(history.Head.Revision);
            var deleteStore = new ProjectHistoryCheckpointStore(deleteDb, heads);
            var deleter = tenant.Service(deleteDb, history, deleteStore);
            var window = Assert.IsType<ProjectHistoryWindow>(await deleteStore.CaptureAsync([history.Before, history.After], null, default));
            var initial = await deleteStore.LoadAsync(window, default);
            Assert.NotNull(initial);
            Assert.Equal(2, initial.Count);

            var interceptor = new BetweenHistoryBodyReads(async token =>
            {
                Assert.True(await deleter.DeleteAsync(history.Before, token));
            });
            var readOptions = new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(connection).AddInterceptors(interceptor).Options;
            await using var readDb = new AppDbContext(readOptions, tenant.CurrentTenant);
            var reader = new ProjectHistoryCheckpointStore(readDb, heads);
            Assert.Null(await reader.LoadAsync(window, default));
            Assert.Equal(2, interceptor.BodyReads);
            Assert.False(await reader.IsCurrentAsync(window, null, default));
            Assert.NotNull(await reader.CaptureAsync([history.After], null, default));
        });

    [PostgreSqlFact]
    [Trait("Category", "PostgreSQLIntegration")]
    public Task SameBranchMergeAboveSelectionRequiresCompleteAuthorizedLineage() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(PostgreSqlTestEnvironment.RequireConnectionString(), async connection =>
        {
            var history = new HistoryFixture();
            var tenant = new TenantFixture(history.Before.Context.Branch.TenantId.Value);
            await using var seed = PostgreSqlMigrationTestDatabase.CreatePlatformContext(connection);
            await ProjectHistoryCheckpointDevelopmentSchema.ProvisionAsync(seed);
            await tenant.SeedAsync(seed);
            await InsertCheckpointAsync(seed, history.BeforeSource, 0);
            await InsertCheckpointAsync(seed, history.AfterSource, 1, history.Before.Revision);
            await InsertCheckpointAsync(seed, history.HiddenSource, 2, history.After.Revision);
            await InsertCheckpointAsync(seed, history.HeadSource, 3, history.After.Revision, history.Hidden.Revision);
            var options = new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(connection).Options;
            await using var db = new AppDbContext(options, tenant.CurrentTenant);
            var store = new ProjectHistoryCheckpointStore(db, new FixtureHeads(history.Head.Revision));
            var service = tenant.Service(db, history, store);
            var proposal = DraftRenameTests.Proposal(Input(source: history.HeadSource), 91);
            var captured = Assert.IsType<ProjectHistoryWindow>(await store.CaptureAsync([history.Before, history.After, history.Head], history.Head.Revision, default));
            Assert.Equal(4, captured.Sources.Count);
            Assert.Contains(history.Hidden, captured.Sources);
            var inverse = await service.PreviewRevertAsync(history.Before, history.After, history.Head, proposal);
            var plan = Assert.IsType<ProjectDraftRevertPlan>(inverse.Value?.Plan);
            Assert.Equal(ProjectHistoryAccessState.Ready, inverse.State);
            Assert.Equal(DraftRevertState.Ready, inverse.Value?.State);
            Assert.Equal(history.BeforeSource.Documents[0].LogicalName, plan.After.Source.Documents[0].LogicalName);

            history.Allowed = (_, source) => source.RevisionId != history.Hidden.Revision.RevisionId.Value;
            var denied = await service.PreviewRevertAsync(history.Before, history.After, history.Head, proposal);
            Assert.Equal(ProjectHistoryAccessState.NotFoundOrDenied, denied.State);
            Assert.Null(denied.Value);
            history.Allowed = (_, _) => true;
            Assert.True(await service.DeleteAsync(history.Hidden));
            var missing = await service.PreviewRevertAsync(history.Before, history.After, history.Head, proposal);
            Assert.Equal(denied.State, missing.State);
            Assert.Null(missing.Value);

            ProjectHistorySource Identity(ProjectSource source) => new(source.Context, source.Digest, Input(source: source).InputDigest);
            var cycleHead = Identity(Source(65));
            var cycleParent = Identity(Source(66));
            await InsertCheckpointAsync(seed, Source(65), 5, history.After.Revision, cycleParent.Revision);
            await InsertCheckpointAsync(seed, Source(66), 4, cycleHead.Revision);
            var cycleStore = new ProjectHistoryCheckpointStore(db, new FixtureHeads(cycleHead.Revision));
            Assert.Null(await cycleStore.CaptureAsync([history.Before, history.After, cycleHead], cycleHead.Revision, default));

            var crossBranchHead = Identity(Source(67));
            var branch = history.After.Revision.Branch;
            var foreign = new RevisionRef(new BranchRef(branch.TenantId, branch.ProjectId, BranchId.New()), history.After.Revision.RevisionId);
            await InsertCheckpointAsync(seed, Source(67), 6, history.After.Revision, foreign);
            var foreignStore = new ProjectHistoryCheckpointStore(db, new FixtureHeads(crossBranchHead.Revision));
            Assert.Null(await foreignStore.CaptureAsync([history.Before, history.After, crossBranchHead], crossBranchHead.Revision, default));

            var missingHead = Identity(Source(68));
            var absent = new RevisionRef(branch, RevisionId.Parse(Id(69)));
            await InsertCheckpointAsync(seed, Source(68), 7, history.After.Revision, absent);
            var missingStore = new ProjectHistoryCheckpointStore(db, new FixtureHeads(missingHead.Revision));
            Assert.Null(await missingStore.CaptureAsync([history.Before, history.After, missingHead], missingHead.Revision, default));
        });

    private sealed class BetweenHistoryBodyReads(Func<CancellationToken, Task> onSecondBody) : DbCommandInterceptor
    {
        public int BodyReads { get; private set; }

        public override async ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command,
            CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            if (command.CommandText.Contains("SELECT \"SourceBytes\", \"InputBytes\"", StringComparison.Ordinal) && ++BodyReads == 2)
                await onSecondBody(cancellationToken);
            return result;
        }
    }

    private static async Task ExecuteHistorySqlAsync(string connection, FormattableString statement)
    {
        await using var writer = PostgreSqlMigrationTestDatabase.CreatePlatformContext(connection);
        await writer.Database.ExecuteSqlInterpolatedAsync(statement);
    }

    private static Task<int> InsertCheckpointAsync(AppDbContext db, ProjectSource source, long sequence, params RevisionRef[] parents)
    {
        var parentJson = JsonSerializer.Serialize(parents.Select(parent => new
        {
            BranchId = parent.Branch.BranchId.Value,
            RevisionId = parent.RevisionId.Value
        }));
        return InsertCheckpointWithParentsAsync(db, source, sequence, parentJson);
    }

    private static Task<int> InsertCheckpointWithParentsAsync(AppDbContext db, ProjectSource source, long sequence, string parentJson)
    {
        var revision = source.Context.CommittedRevision!;
        var input = Input(source: source);
        return db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO projectide_development.projectide_history_checkpoints
                ("TenantId", "ProjectId", "BranchId", "RevisionId", "VersionId", "BranchSequence",
                 "Context", "SourceDigest", "InputDigest", "Parents", "SourceBytes", "InputBytes")
            VALUES ({revision.Branch.TenantId.Value}, {revision.Branch.ProjectId.Value}, {revision.Branch.BranchId.Value},
                {revision.RevisionId.Value}, {Guid.NewGuid()}, {sequence}, {source.Context.Data.CanonicalText},
                {source.Digest.Value}, {input.InputDigest.Value}, CAST({parentJson} AS jsonb),
                {source.Data.ToCanonicalBytes()}, {input.ToEnvelope().ToCanonicalBytes()})
            """);
    }

    private sealed class FixtureHeads(RevisionRef head) : IProjectHistoryHeadReader
    {
        public ValueTask<RevisionRef?> ReadAsync(BranchRef branch, CancellationToken cancellationToken) =>
            ValueTask.FromResult(branch == head.Branch ? head : null);
    }

    private sealed class HistoryFixture : IProjectHistoryRuntimeStore, IProjectIdeOperationAuthorization
    {
        private readonly Guid _version = Guid.NewGuid();
        public ProjectSource BeforeSource { get; } = Revision(60, "Original");
        public ProjectSource AfterSource { get; } = Revision(61, "Renamed");
        public ProjectSource HeadSource { get; } = Revision(62, "Renamed");
        public ProjectSource HiddenSource { get; } = Revision(63, "Renamed");
        public ProjectHistorySource Before => HistorySource(BeforeSource);
        public ProjectHistorySource After => HistorySource(AfterSource);
        public ProjectHistorySource Head => HistorySource(HeadSource);
        public ProjectHistorySource Hidden => HistorySource(HiddenSource);
        public RevisionRef Latest { get; set; } = Revision(62, "Renamed").Context.CommittedRevision!;
        public bool ReplaceInputs { get; set; }
        public bool UseDeltaAnchor { get; set; }
        public SourceJson? AfterInputOverride { get; set; }
        public bool Retained { get; set; } = true;
        public int Loads { get; private set; }
        public int CurrentChecks { get; private set; }
        public Func<Task>? AfterLoad { get; set; }
        public Func<int, Task>? DuringCurrentCheck { get; set; }
        public Func<SecurityOperationRef, CancellationToken, Task>? BeforeDecision { get; set; }
        public Func<SecurityOperationRef, SecuritySourceIdentitySnapshot, bool> Allowed { get; set; } = (_, _) => true;

        public ValueTask<ProjectHistoryWindow?> CaptureAsync(IReadOnlyList<ProjectHistorySource> sources, RevisionRef? requiredHead,
            CancellationToken cancellationToken) => ValueTask.FromResult<ProjectHistoryWindow?>(Retained && (requiredHead is null || requiredHead == Latest)
                ? new(_version, requiredHead is not null ? [Before, After, Head] : UseDeltaAnchor ? [Before, After] : sources) : null);

        public async ValueTask<IReadOnlyList<ProjectHistoryStoredSource>?> LoadAsync(ProjectHistoryWindow window, CancellationToken cancellationToken)
        {
            Loads++;
            if (AfterLoad is { } callback)
                await callback();
            var prior = new ProjectHistoryStoredSource(ProjectHistoryRevision.Checkpoint(BeforeSource, 0), Input(source: BeforeSource).ToEnvelope());
            var afterRecord = window.Sources.Contains(Before)
                ? ProjectHistoryRevision.ForwardDelta(ProjectSourceDelta.Create(BeforeSource, AfterSource), 1)
                : ProjectHistoryRevision.Checkpoint(AfterSource, 1, [Before.Revision]);
            var after = new ProjectHistoryStoredSource(afterRecord,
                AfterInputOverride ?? Input(source: ReplaceInputs ? BeforeSource : AfterSource).ToEnvelope());
            var head = new ProjectHistoryStoredSource(ProjectHistoryRevision.Checkpoint(HeadSource, 2, [After.Revision]), Input(source: HeadSource).ToEnvelope());
            return window.Sources.Select(source => source == Before ? prior : source == After ? after : head).ToArray();
        }

        public async ValueTask<bool> IsCurrentAsync(ProjectHistoryWindow window, RevisionRef? requiredHead, CancellationToken cancellationToken)
        {
            CurrentChecks++;
            if (DuringCurrentCheck is { } observed)
                await observed(CurrentChecks);
            return window.Version == _version && Retained && (requiredHead is null || requiredHead == Latest);
        }

        public Task<bool> DeleteAsync(ProjectHistorySource source, Func<CancellationToken, Task<bool>> reauthorize,
            CancellationToken cancellationToken) => Task.FromResult(false);

        public async ValueTask<bool> IsAllowedAsync(ProjectIdeViewerContext viewer, SecurityOperationRef operation, SecuritySourceIdentitySnapshot source,
            string sourceDigest, CancellationToken cancellationToken)
        {
            if (BeforeDecision is { } callback)
                await callback(operation, cancellationToken);
            return Allowed(operation, source);
        }

        private static ProjectHistorySource HistorySource(ProjectSource source) => new(source.Context, source.Digest, Input(source: source).InputDigest);

        private static ProjectSource Revision(int revision, string logicalName)
        {
            var basis = Source(revision);
            var document = basis.Documents[0];
            var renamed = SourceDocument.Create(document.DocumentId, logicalName, document.Root.Data);
            return ProjectSource.Create(basis.Context, [renamed], basis.Declarations, basis.Relations);
        }
    }

    private sealed class TenantFixture(Guid tenantId)
    {
        private readonly Tenant _tenant = new(tenantId) { Name = "History Test", Slug = "history-test" };
        private readonly User _user = new() { Email = "history@example.invalid", NormalizedEmail = "HISTORY@EXAMPLE.INVALID" };
        public Session Session { get; } = new() { SessionKeyHash = "synthetic-history", ExpiresAt = Now.AddHours(1) };
        public CurrentTenantService CurrentTenant { get; } = new();

        public AppDbContext CreateMemoryContext() => new(new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase(Guid.NewGuid().ToString()).Options, CurrentTenant);

        public async Task SeedAsync(AppDbContext db)
        {
            db.Tenants.Add(_tenant);
            await db.SaveChangesAsync();
            CurrentTenant.SetTenant(_tenant.Id, _tenant.Slug);
            Session.UserId = _user.Id;
            db.AddRange(_user, Session, new TenantUser { TenantId = _tenant.Id, UserId = _user.Id, Status = TenantUserStatus.Active });
            await db.SaveChangesAsync();
        }

        public async Task<ProjectHistoryService> CreateServiceAsync(AppDbContext db, HistoryFixture history)
        {
            await SeedAsync(db);
            return Service(db, history);
        }

        public ProjectHistoryService Service(AppDbContext db, HistoryFixture history, IProjectHistoryRuntimeStore? store = null)
        {
            var viewers = new ProjectIdeViewerContextReader(new Viewer(_user.Id, Session.Id), CurrentTenant,
                new SessionRepository(db), new TenantRepository(db), new Clock());
            return new(new ProjectIdeOperationAccess(viewers, history), store ?? history, Operations);
        }

    }

    private sealed record Viewer(Guid? UserId, Guid? SessionId) : ICurrentUser
    {
        public string? Email => null;
        public SystemRole? SystemRole => null;
        public bool IsAuthenticated => true;
    }

    private sealed class Clock : IClock
    {
        public DateTimeOffset UtcNow => Now;
    }
}
