using System.Text.Json;
using System.Text.Json.Nodes;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.ProjectIde.Core;
using Coglatas.Application.ProjectIde.Runtime;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Domain.ProjectIde;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Tests.ProjectIde;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace Coglatas.Tests.PostgreSql;

[Trait("Category", "PostgreSQLIntegration")]
public sealed class ProjectTestRuntimePostgreSqlTests
{
    private static readonly DateTimeOffset Now = new(2026, 11, 26, 0, 0, 0, TimeSpan.Zero);

    [PostgreSqlFact]
    public Task FixedTestCompletesAcrossRequestsAndOnlyAuthorizedReadsExposeTheSummary() =>
        WithFixtureAsync(async fixture =>
        {
            fixture.Policy.Allowed.Add(ProjectTestRuntime.StartOperation);
            var request = fixture.Request;
            await using (var first = fixture.Open())
            await using (var concurrent = fixture.Open())
            {
                var runtime = fixture.Runtime(first);
                var copies = await Task.WhenAll(runtime.StartAsync(request), fixture.Runtime(concurrent).StartAsync(request));
                var job = Assert.IsType<ProjectTestJobView>(copies[0]);
                Assert.Equal(ProjectTestJobState.Pending, job.State);
                Assert.Equal(job, copies[1]);
                Assert.Equal(job, await runtime.StartAsync(request));
                var wrongInput = request with { InputDigest = request.SourceDigest };
                Assert.Null(await runtime.StartAsync(wrongInput));
                var wrongMaterialization = request with { JobId = Guid.NewGuid(), ExecutionInputDigest = request.SourceDigest };
                Assert.Null(await runtime.StartAsync(wrongMaterialization));
                Assert.Null(await runtime.FindAsync(fixture.Key));
            }

            ProjectTestJobView finished;
            await using (var second = fixture.Open())
            await using (var competing = fixture.Open())
            {
                var outcomes = await Task.WhenAll(fixture.Runtime(second).ExecuteAsync(fixture.Key),
                    fixture.Runtime(competing).ExecuteAsync(fixture.Key));
                finished = Assert.IsType<ProjectTestJobView>(outcomes[0]);
                Assert.Equal(finished, outcomes[1]);
                Assert.Equal(ProjectTestJobState.Completed, finished.State);
                Assert.Null(finished.Result);
            }

            await using (var third = fixture.Open())
            {
                fixture.Inputs.BeforeResolve = _ => throw new InvalidOperationException("A terminal retry must not rerun the original input.");
                var runtime = fixture.Runtime(third);
                Assert.Equal(finished, await runtime.ExecuteAsync(fixture.Key));
                Assert.Null(await runtime.ExportAsync(fixture.Key));
                fixture.Policy.Allowed.Add(ProjectTestRuntime.ReadOperation);
                var visible = Assert.IsType<ProjectTestJobView>(await runtime.FindAsync(fixture.Key));
                Assert.Equal(finished.TerminalAtUtc, visible.TerminalAtUtc);
                var result = Assert.IsType<ProjectTestResultSummary>(visible.Result);
                Assert.Equal(CompilerVerdict.Pass, result.Verdict);
                Assert.Equal(CompilerCoverage.Complete, result.Coverage);
                Assert.Equal(CompilerExecutionState.Completed, result.Execution);
                Assert.Equal(1, result.ExecutedAssertions);
                var durable = Assert.IsType<ProjectTestJob>(await new ProjectTestJobStore(third).FindAsync(fixture.Key, default));
                Assert.Equal(ProjectTestRetainedResultState.Available, durable.RetainedResultState);
                Assert.Equal(fixture.Evaluate().Data.ToCanonicalBytes(), durable.RetainedResult!.RecoverCanonicalBytes());
                Assert.Equal(result.ResultDigest, durable.RetainedResult.Digest!.Value);

                fixture.Policy.Allowed.Add(ProjectTestRuntime.ExportOperation);
                var export = Assert.IsType<SourceJson>(await runtime.ExportAsync(fixture.Key));
                Assert.Equal(result.ResultDigest, export.Value.GetProperty("resultDigest").GetString());
                Assert.Equal(request.ExecutionInputDigest.Value, export.Value.GetProperty("executionInputDigest").GetString());
                Assert.DoesNotContain("Input contract", export.CanonicalText, StringComparison.Ordinal);
                Assert.DoesNotContain("example.check", export.CanonicalText, StringComparison.Ordinal);
                Assert.DoesNotContain("coglatas.project-test-run/1", export.CanonicalText, StringComparison.Ordinal);

                var foreignBranch = new BranchRef(fixture.Key.Branch.TenantId, fixture.Key.Branch.ProjectId, BranchId.New());
                Assert.Null(await runtime.FindAsync(new(foreignBranch, fixture.Key.JobId)));
                var foreignTenant = new BranchRef(TenantId.New(), fixture.Key.Branch.ProjectId, fixture.Key.Branch.BranchId);
                Assert.Null(await runtime.FindAsync(new(foreignTenant, fixture.Key.JobId)));

                var sqlError = await Assert.ThrowsAsync<PostgresException>(() =>
                    third.Database.ExecuteSqlRawAsync("UPDATE projectide_development.project_ide_test_jobs SET state = 2, result = NULL"));
                Assert.Equal("23514", sqlError.SqlState);
                Assert.Equal(visible, await runtime.FindAsync(fixture.Key));
            }
        });

    [PostgreSqlFact]
    public Task CancellationWhileInputResolvesWinsAndLeavesNoPartiallyPublishedResult() =>
        WithFixtureAsync(async fixture =>
        {
            fixture.Policy.Allowed.UnionWith([ProjectTestRuntime.StartOperation, ProjectTestRuntime.CancelOperation,
                ProjectTestRuntime.ReadOperation, ProjectTestRuntime.ExportOperation]);
            await using var producer = fixture.Open();
            await using var consumer = fixture.Open();
            var runtime = fixture.Runtime(producer);
            Assert.NotNull(await runtime.StartAsync(fixture.Request));
            var start = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var resume = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            using var bound = new CancellationTokenSource(TimeSpan.FromSeconds(20));
            fixture.Inputs.BeforeResolve = async token =>
            {
                start.SetResult();
                await resume.Task.WaitAsync(token);
            };

            var executing = runtime.ExecuteAsync(fixture.Key, bound.Token);
            await start.Task.WaitAsync(bound.Token);
            var cancelled = Assert.IsType<ProjectTestJobView>(
                await fixture.Runtime(consumer).CancelAsync(fixture.Key, bound.Token));
            Assert.Equal(ProjectTestJobState.Cancelled, cancelled.State);
            resume.SetResult();
            var observed = Assert.IsType<ProjectTestJobView>(await executing);
            Assert.Equal(cancelled, observed);
            Assert.Null(observed.Result);
            Assert.Null(await runtime.ExportAsync(fixture.Key, bound.Token));
            var retained = Assert.IsType<ProjectTestJob>(await new ProjectTestJobStore(consumer).FindAsync(fixture.Key, bound.Token));
            Assert.Equal(ProjectTestRetainedResultState.Unavailable, retained.RetainedResultState);
            Assert.Null(retained.RetainedResult!.RecoverCanonicalBytes());
        });

    [PostgreSqlFact]
    public Task SessionRevokedDuringSourceResolutionLeavesPendingJobAndDeniesDisclosure() =>
        WithFixtureAsync(async fixture =>
        {
            fixture.Policy.Allowed.UnionWith([ProjectTestRuntime.StartOperation, ProjectTestRuntime.ReadOperation,
                ProjectTestRuntime.CancelOperation, ProjectTestRuntime.ExportOperation]);
            await using var request = fixture.Open();
            var runtime = fixture.Runtime(request);
            Assert.NotNull(await runtime.StartAsync(fixture.Request));
            fixture.Inputs.BeforeResolve = async token =>
            {
                await using var writer = PostgreSqlMigrationTestDatabase.CreatePlatformContext(fixture.Database);
                await writer.Sessions.Where(session => session.Id == fixture.Viewer.SessionId)
                    .ExecuteUpdateAsync(setters => setters.SetProperty(session => session.RevokedAt, Now), token);
            };

            Assert.Null(await runtime.ExecuteAsync(fixture.Key));
            Assert.Null(await runtime.FindAsync(fixture.Key));
            Assert.Null(await runtime.CancelAsync(fixture.Key));
            Assert.Null(await runtime.ExportAsync(fixture.Key));
            var retained = Assert.IsType<ProjectTestJob>(await new ProjectTestJobStore(request).FindAsync(fixture.Key, default));
            Assert.Equal(ProjectTestJobState.Pending, retained.State);
            Assert.Null(retained.Result);
        });

    [PostgreSqlFact]
    public Task ResultBytesAndTerminalStateRollBackTogetherOnLateRevocationCancellationAndFailure() =>
        WithFixtureAsync(async fixture =>
        {
            fixture.Policy.Allowed.UnionWith([ProjectTestRuntime.StartOperation, ProjectTestRuntime.ReadOperation,
                ProjectTestRuntime.ExportOperation]);
            foreach (var failure in new[] { "revocation", "cancellation", "exception" })
            {
                await using var context = fixture.Open();
                var runtime = fixture.Runtime(context);
                var request = fixture.Request with { JobId = Guid.NewGuid() };
                var key = new ProjectTestJobKey(request.Context.Branch, request.JobId);
                Assert.NotNull(await runtime.StartAsync(request));
                using var cancellation = new CancellationTokenSource();
                Action cancel = cancellation.Cancel;
                var executionCancellation = cancellation.Token;
                var observedStagedCompletion = false;
                try
                {
                    fixture.BeforeResultCommit = async token =>
                    {
                        // Another connection must still see the original pending row while completion is staged.
                        Assert.True(await PostgreSqlMigrationTestDatabase.ScalarAsync<bool>(fixture.Database,
                            "SELECT state = 0 AND result IS NULL AND result_body IS NULL FROM projectide_development.project_ide_test_jobs WHERE job_id = @job",
                            ("job", key.JobId)));
                        observedStagedCompletion = true;
                        if (failure == "revocation")
                        {
                            await using var writer = PostgreSqlMigrationTestDatabase.CreatePlatformContext(fixture.Database);
                            await writer.Sessions.Where(session => session.Id == fixture.Viewer.SessionId)
                                .ExecuteUpdateAsync(setters => setters.SetProperty(session => session.RevokedAt, Now), token);
                        }
                        if (failure == "cancellation") cancel();
                        if (failure == "exception") throw new InvalidOperationException("Synthetic final-boundary failure.");
                    };

                    if (failure == "revocation")
                    {
                        Assert.Null(await runtime.ExecuteAsync(key));
                        Assert.Null(await runtime.FindAsync(key));
                        Assert.Null(await runtime.ExportAsync(key));
                    }
                    else if (failure == "cancellation")
                        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => runtime.ExecuteAsync(key, executionCancellation));
                    else
                        await Assert.ThrowsAsync<InvalidOperationException>(() => runtime.ExecuteAsync(key));

                    Assert.True(observedStagedCompletion);
                }
                finally
                {
                    fixture.BeforeResultCommit = null;
                }
                var pending = Assert.IsType<ProjectTestJob>(await new ProjectTestJobStore(context).FindAsync(key, default));
                Assert.Equal(ProjectTestJobState.Pending, pending.State);
                Assert.Null(pending.Result);
                Assert.Equal(ProjectTestRetainedResultState.Unavailable, pending.RetainedResultState);
                Assert.Null(pending.RetainedResult!.RecoverCanonicalBytes());
                await PostgreSqlMigrationTestDatabase.ExecuteAsync(fixture.Database,
                    "UPDATE sessions SET \"RevokedAt\" = NULL WHERE \"Id\" = @session", ("session", fixture.Viewer.SessionId));
                Assert.Equal(ProjectTestJobState.Completed, Assert.IsType<ProjectTestJobView>(await runtime.ExecuteAsync(key)).State);
                Assert.Equal(ProjectTestRetainedResultState.Available,
                    Assert.IsType<ProjectTestJob>(await new ProjectTestJobStore(context).FindAsync(key, default)).RetainedResultState);
            }
        });

    [PostgreSqlFact]
    public Task NewCompletionWithLostResultBodyRollsBackInsteadOfBecomingHistorical() =>
        WithFixtureAsync(async fixture =>
        {
            fixture.Policy.Allowed.UnionWith([ProjectTestRuntime.StartOperation, ProjectTestRuntime.ReadOperation,
                ProjectTestRuntime.ExportOperation]);
            await using var context = fixture.Open();
            var runtime = fixture.Runtime(context);
            Assert.NotNull(await runtime.StartAsync(fixture.Request));

            // Model an unexpected storage transformation in this disposable fixture database.
            await context.Database.ExecuteSqlRawAsync("""
                CREATE FUNCTION projectide_development.test_drop_new_result_body()
                RETURNS trigger LANGUAGE plpgsql AS $test$
                BEGIN
                    IF NEW.state = 1 THEN
                        NEW.result_body := NULL;
                    END IF;
                    RETURN NEW;
                END;
                $test$;
                CREATE TRIGGER zz_test_drop_new_result_body
                    BEFORE UPDATE ON projectide_development.project_ide_test_jobs
                    FOR EACH ROW EXECUTE FUNCTION projectide_development.test_drop_new_result_body();
                """);

            Assert.Null(await runtime.ExecuteAsync(fixture.Key));
            var store = new ProjectTestJobStore(context);
            var pending = Assert.IsType<ProjectTestJob>(await store.FindAsync(fixture.Key, default));
            Assert.Equal(ProjectTestJobState.Pending, pending.State);
            Assert.Null(pending.TerminalAtUtc);
            Assert.Null(pending.Result);
            Assert.Equal(ProjectTestRetainedResultState.Unavailable, pending.RetainedResultState);
            Assert.Null(pending.RetainedResult!.RecoverCanonicalBytes());
            Assert.Null(await runtime.ExportAsync(fixture.Key));

            await context.Database.ExecuteSqlRawAsync("""
                DROP TRIGGER zz_test_drop_new_result_body ON projectide_development.project_ide_test_jobs;
                DROP FUNCTION projectide_development.test_drop_new_result_body();
                """);
            Assert.Equal(ProjectTestJobState.Completed,
                Assert.IsType<ProjectTestJobView>(await runtime.ExecuteAsync(fixture.Key)).State);
            var completed = Assert.IsType<ProjectTestJob>(await store.FindAsync(fixture.Key, default));
            Assert.Equal(ProjectTestRetainedResultState.Available, completed.RetainedResultState);
            Assert.Equal(fixture.Evaluate().Data.ToCanonicalBytes(), completed.RetainedResult!.RecoverCanonicalBytes());
        });

    [PostgreSqlFact]
    public Task NewTerminalWritesRejectRewrittenTimestampsAndPreservePendingJobs() =>
        WithFixtureAsync(async fixture =>
        {
            fixture.Policy.Allowed.UnionWith([ProjectTestRuntime.StartOperation, ProjectTestRuntime.ReadOperation,
                ProjectTestRuntime.ExportOperation, ProjectTestRuntime.CancelOperation]);
            await using var context = fixture.Open();
            var runtime = fixture.Runtime(context);
            var store = new ProjectTestJobStore(context);
            var cancelRequest = fixture.Request with { JobId = Guid.NewGuid() };
            var cancelKey = new ProjectTestJobKey(cancelRequest.Context.Branch, cancelRequest.JobId);
            Assert.NotNull(await runtime.StartAsync(fixture.Request));
            Assert.NotNull(await runtime.StartAsync(cancelRequest));
            var original = Assert.IsType<ProjectTestJob>(await store.FindAsync(fixture.Key, default));
            var originalCancel = Assert.IsType<ProjectTestJob>(await store.FindAsync(cancelKey, default));

            // Inject an unexpected timestamp transformation after the normal lineage
            // guard in the disposable fixture, without changing the production schema.
            await context.Database.ExecuteSqlRawAsync("""
                CREATE FUNCTION projectide_development.test_rewrite_terminal_timestamps()
                RETURNS trigger LANGUAGE plpgsql AS $test$
                BEGIN
                    IF NEW.state = 1 THEN
                        NEW.terminal_at := NEW.terminal_at + interval '1 second';
                    ELSIF NEW.state = 2 THEN
                        NEW.created_at := NEW.created_at - interval '1 second';
                    END IF;
                    RETURN NEW;
                END;
                $test$;
                CREATE TRIGGER zz_test_rewrite_terminal_timestamps
                    BEFORE UPDATE ON projectide_development.project_ide_test_jobs
                    FOR EACH ROW EXECUTE FUNCTION projectide_development.test_rewrite_terminal_timestamps();
                """);

            Assert.Null(await runtime.ExecuteAsync(fixture.Key));
            Assert.Null(await runtime.CancelAsync(cancelKey));
            foreach (var expected in new[] { original, originalCancel })
            {
                var pending = Assert.IsType<ProjectTestJob>(await store.FindAsync(expected.Key, default));
                Assert.Equal(ProjectTestJobState.Pending, pending.State);
                Assert.Equal(expected.CreatedAtUtc, pending.CreatedAtUtc);
                Assert.Equal(expected.Binding, pending.Binding);
                Assert.Null(pending.TerminalAtUtc);
                Assert.Null(pending.Result);
                Assert.Equal(ProjectTestRetainedResultState.Unavailable, pending.RetainedResultState);
                Assert.Null(await runtime.ExportAsync(expected.Key));
            }

            await context.Database.ExecuteSqlRawAsync("""
                DROP TRIGGER zz_test_rewrite_terminal_timestamps ON projectide_development.project_ide_test_jobs;
                DROP FUNCTION projectide_development.test_rewrite_terminal_timestamps();
                """);

            // The existing fixture clock supplies sub-microsecond ticks. Normal
            // PostgreSQL timestamp conversion must not prevent legitimate retries.
            Assert.Equal(ProjectTestJobState.Completed,
                Assert.IsType<ProjectTestJobView>(await runtime.ExecuteAsync(fixture.Key)).State);
            Assert.Equal(ProjectTestJobState.Cancelled,
                Assert.IsType<ProjectTestJobView>(await runtime.CancelAsync(cancelKey)).State);
            var completed = Assert.IsType<ProjectTestJob>(await store.FindAsync(fixture.Key, default));
            var cancelled = Assert.IsType<ProjectTestJob>(await store.FindAsync(cancelKey, default));
            Assert.Equal(original.CreatedAtUtc, completed.CreatedAtUtc);
            Assert.Equal(originalCancel.CreatedAtUtc, cancelled.CreatedAtUtc);
            Assert.NotNull(completed.TerminalAtUtc);
            Assert.NotNull(cancelled.TerminalAtUtc);
            Assert.Equal(ProjectTestRetainedResultState.Available, completed.RetainedResultState);
            Assert.Equal(ProjectTestRetainedResultState.Unavailable, cancelled.RetainedResultState);
            Assert.Equal(fixture.Evaluate().Data.ToCanonicalBytes(), completed.RetainedResult!.RecoverCanonicalBytes());
            Assert.Null(cancelled.Result);
        });

    [PostgreSqlFact]
    public Task SummaryOnlyHistoricalCompletionStaysUnavailableAfterExplicitSchemaUpgradeAndTerminalRetry() =>
        WithFixtureAsync(async fixture =>
        {
            fixture.Policy.Allowed.UnionWith([ProjectTestRuntime.StartOperation, ProjectTestRuntime.ReadOperation,
                ProjectTestRuntime.ExportOperation]);
            await using var context = fixture.Open();
            var runtime = fixture.Runtime(context);
            Assert.NotNull(await runtime.StartAsync(fixture.Request));
            var run = fixture.Evaluate();
            var summary = Summary(run);

            // Recreate the previous Development relation shape and write its original summary-only completion.
            await context.Database.ExecuteSqlRawAsync("ALTER TABLE projectide_development.project_ide_test_jobs DROP COLUMN result_body");
            var serialized = JsonSerializer.Serialize(summary);
            await context.Database.ExecuteSqlInterpolatedAsync($"""
                UPDATE projectide_development.project_ide_test_jobs
                SET state = 1, terminal_at = {Now.AddTicks(1)}, result = CAST({serialized} AS jsonb)
                WHERE job_id = {fixture.Key.JobId}
                """);
            await ProjectTestJobDevelopmentProvisioning.UpgradeRetainedResultsAsync(context);
            await ProjectTestJobDevelopmentProvisioning.UpgradeRetainedResultsAsync(context);

            fixture.Inputs.BeforeResolve = _ => throw new InvalidOperationException("Historical result bodies must not be reconstructed.");
            var original = Assert.IsType<ProjectTestJob>(await new ProjectTestJobStore(context).FindAsync(fixture.Key, default));
            Assert.Equal(ProjectTestRetainedResultState.Unavailable, original.RetainedResultState);
            Assert.Null(original.RetainedResult!.RecoverCanonicalBytes());
            Assert.Equal(summary, original.Result);
            Assert.Equal(ProjectTestJobState.Completed, Assert.IsType<ProjectTestJobView>(await runtime.ExecuteAsync(fixture.Key)).State);
            Assert.Equal(summary, Assert.IsType<ProjectTestJobView>(await runtime.FindAsync(fixture.Key)).Result);
            Assert.NotNull(await runtime.ExportAsync(fixture.Key));
            Assert.True(await PostgreSqlMigrationTestDatabase.ScalarAsync<bool>(fixture.Database,
                "SELECT result_body IS NULL FROM projectide_development.project_ide_test_jobs WHERE job_id = @job", ("job", fixture.Key.JobId)));
        });

    [PostgreSqlFact]
    public Task MismatchedResultBodyIsRefusedBeforeCommitAndTheWinningBodyIsImmutable() =>
        WithFixtureAsync(async fixture =>
        {
            fixture.Policy.Allowed.Add(ProjectTestRuntime.StartOperation);
            await using var context = fixture.Open();
            Assert.NotNull(await fixture.Runtime(context).StartAsync(fixture.Request));
            var store = new ProjectTestJobStore(context);
            var pending = Assert.IsType<ProjectTestJob>(await store.FindAsync(fixture.Key, default));
            var run = fixture.Evaluate();
            var summary = Summary(run);
            var completed = pending with
            {
                State = ProjectTestJobState.Completed, TerminalAtUtc = Now.AddTicks(1), Result = summary,
                RetainedResult = ProjectTestRetainedResult.Capture(run)
            };
            var wrong = completed with { Result = summary with { ResultDigest = fixture.Request.SourceDigest.Value } };
            Assert.Null(await store.TransitionAsync(pending, wrong, _ => Task.FromResult(true), default));
            Assert.Null(await store.TransitionAsync(pending, completed with { RetainedResult = null }, _ => Task.FromResult(true), default));
            var refused = Assert.IsType<ProjectTestJob>(await store.FindAsync(fixture.Key, default));
            Assert.Equal(ProjectTestJobState.Pending, refused.State);
            Assert.Equal(ProjectTestRetainedResultState.Unavailable, refused.RetainedResultState);

            var saved = Assert.IsType<ProjectTestJob>(await store.TransitionAsync(pending, completed, _ => Task.FromResult(true), default));
            Assert.Equal(run.Data.ToCanonicalBytes(), saved.RetainedResult!.RecoverCanonicalBytes());
            var replay = Assert.IsType<ProjectTestJob>(await store.TransitionAsync(pending,
                completed with { TerminalAtUtc = Now.AddSeconds(1) }, _ => Task.FromResult(true), default));
            Assert.Equal(saved.TerminalAtUtc, replay.TerminalAtUtc);
            Assert.Equal(saved.RetainedResult.RecoverCanonicalBytes(), replay.RetainedResult!.RecoverCanonicalBytes());
            var mutation = await Assert.ThrowsAsync<PostgresException>(() => context.Database.ExecuteSqlInterpolatedAsync($"""
                UPDATE projectide_development.project_ide_test_jobs SET result_body = {new byte[] { 1 }} WHERE job_id = {fixture.Key.JobId}
                """));
            Assert.Equal("23514", mutation.SqlState);
            Assert.Equal(run.Data.ToCanonicalBytes(), Assert.IsType<ProjectTestJob>(await store.FindAsync(fixture.Key, default))
                .RetainedResult!.RecoverCanonicalBytes());
        });

    [PostgreSqlFact]
    public Task InvalidPresentBodyCannotBorrowTheSummaryVerdictOrBeReplacedByAnAuthorizedRetry() =>
        WithFixtureAsync(async fixture =>
        {
            fixture.Policy.Allowed.UnionWith([ProjectTestRuntime.StartOperation, ProjectTestRuntime.ReadOperation,
                ProjectTestRuntime.ExportOperation, ProjectTestRuntime.CancelOperation]);
            await using var context = fixture.Open();
            var runtime = fixture.Runtime(context);
            Assert.NotNull(await runtime.StartAsync(fixture.Request));
            var summary = Summary(fixture.Evaluate());
            Assert.Equal(CompilerVerdict.Pass, summary.Verdict);
            var serialized = JsonSerializer.Serialize(summary);
            var corruptBytes = new byte[] { 1 };
            // The isolated fixture owner models invalid persisted input; no product writer or guard is bypassed.
            await context.Database.ExecuteSqlInterpolatedAsync($"""
                UPDATE projectide_development.project_ide_test_jobs
                SET state = 1, terminal_at = {Now.AddTicks(1)}, result = CAST({serialized} AS jsonb), result_body = {corruptBytes}
                WHERE job_id = {fixture.Key.JobId}
                """);

            var corrupt = Assert.IsType<ProjectTestJob>(await new ProjectTestJobStore(context).FindAsync(fixture.Key, default));
            Assert.Equal(ProjectTestRetainedResultState.Mismatch, corrupt.RetainedResultState);
            Assert.Null(corrupt.RetainedResult!.RecoverCanonicalBytes());
            Assert.Null(await runtime.FindAsync(fixture.Key));
            Assert.Null(await runtime.ExportAsync(fixture.Key));
            Assert.Null(await runtime.ExecuteAsync(fixture.Key));
            Assert.Null(await runtime.CancelAsync(fixture.Key));
            Assert.Null(await runtime.StartAsync(fixture.Request));
            Assert.Equal(ProjectTestRetainedResultState.Mismatch,
                Assert.IsType<ProjectTestJob>(await new ProjectTestJobStore(context).FindAsync(fixture.Key, default)).RetainedResultState);
        });

    [PostgreSqlFact]
    public Task RuntimeRefusesMismatchedStorageResponsesWithoutChangingTheOriginalJob() =>
        WithFixtureAsync(async fixture =>
        {
            fixture.Policy.Allowed.UnionWith([ProjectTestRuntime.StartOperation, ProjectTestRuntime.ReadOperation,
                ProjectTestRuntime.CancelOperation, ProjectTestRuntime.ExportOperation]);
            await using var context = fixture.Open();
            Assert.NotNull(await fixture.Runtime(context).StartAsync(fixture.Request));
            var store = new ProjectTestJobStore(context);
            var pending = Assert.IsType<ProjectTestJob>(await store.FindAsync(fixture.Key, default));

            // The real store remains unchanged. A synthetic adapter response models an
            // inconsistent future provider, not a change to PostgreSQL authorization.
            var otherKey = pending.Key with { JobId = Guid.NewGuid() };
            var wrongKey = pending with { Key = otherKey };
            var lookup = fixture.Runtime(context, new StorageResponseDouble(wrongKey));
            Assert.Null(await lookup.StartAsync(fixture.Request));
            Assert.Null(await lookup.FindAsync(fixture.Key));
            Assert.Null(await lookup.ExecuteAsync(fixture.Key));
            Assert.Null(await lookup.CancelAsync(fixture.Key));
            Assert.Null(await lookup.ExportAsync(fixture.Key));

            // Export would normally disclose a completed summary. Use a valid
            // retained result so the wrong-key refusal is not vacuous.
            var run = fixture.Evaluate();
            var completed = wrongKey with
            {
                State = ProjectTestJobState.Completed, TerminalAtUtc = Now.AddTicks(1),
                Result = Summary(run), RetainedResult = ProjectTestRetainedResult.Capture(run)
            };
            var wrongCompleted = fixture.Runtime(context, new StorageResponseDouble(completed));
            Assert.Null(await wrongCompleted.FindAsync(fixture.Key));
            Assert.Null(await wrongCompleted.ExportAsync(fixture.Key));
            var exactCompleted = fixture.Runtime(context, new StorageResponseDouble(completed with { Key = pending.Key }));
            Assert.Equal(completed.Result, Assert.IsType<ProjectTestJobView>(await exactCompleted.FindAsync(fixture.Key)).Result);
            Assert.NotNull(await exactCompleted.ExportAsync(fixture.Key));

            var exactResult = completed with { Key = pending.Key };
            var historical = fixture.Runtime(context, new StorageResponseDouble(exactResult with { RetainedResult = null }));
            Assert.Equal(exactResult.Result, Assert.IsType<ProjectTestJobView>(await historical.FindAsync(fixture.Key)).Result);
            Assert.NotNull(await historical.ExportAsync(fixture.Key));

            ProjectTestJob[] inconsistentLifecycle =
            [
                pending with { Result = exactResult.Result },
                pending with { TerminalAtUtc = Now.AddTicks(1) },
                pending with { State = (ProjectTestJobState)99 },
                exactResult with { TerminalAtUtc = null },
                exactResult with { TerminalAtUtc = exactResult.CreatedAtUtc.AddSeconds(-1) },
                exactResult with { Result = null },
                exactResult with { Result = exactResult.Result! with { ResultDigest = fixture.Request.SourceDigest.Value } },
                exactResult with { State = ProjectTestJobState.Cancelled }
            ];
            foreach (var inconsistent in inconsistentLifecycle)
            {
                var invalid = fixture.Runtime(context, new StorageResponseDouble(inconsistent));
                Assert.Null(await invalid.FindAsync(fixture.Key));
                Assert.Null(await invalid.ExportAsync(fixture.Key));
            }

            var otherBranch = new BranchRef(pending.Key.Branch.TenantId, pending.Key.Branch.ProjectId, BranchId.New());
            var inconsistentScope = pending with { Key = new(otherBranch, pending.Key.JobId) };
            var scopedLookup = fixture.Runtime(context, new StorageResponseDouble(inconsistentScope));
            Assert.Null(await scopedLookup.FindAsync(inconsistentScope.Key));

            Func<ProjectTestJob, ProjectTestJob>[] mismatches =
            [
                job => job with { Key = job.Key with { JobId = Guid.NewGuid() } },
                job => job with { Binding = job.Binding with { RequestedByUserId = Guid.NewGuid() } }
            ];
            foreach (var mutate in mismatches)
            {
                var creating = fixture.Runtime(context, new StorageResponseDouble(null, create: mutate));
                Assert.Null(await creating.StartAsync(fixture.Request with { JobId = Guid.NewGuid() }));
                var writing = fixture.Runtime(context, new StorageResponseDouble(pending, transition: mutate));
                Assert.Null(await writing.ExecuteAsync(fixture.Key));
                Assert.Null(await writing.CancelAsync(fixture.Key));
            }

            var wrongTime = fixture.Runtime(context, new StorageResponseDouble(pending,
                transition: job => job with { CreatedAtUtc = job.CreatedAtUtc.AddTicks(1) }));
            Assert.Null(await wrongTime.CancelAsync(fixture.Key));
            var nonterminal = fixture.Runtime(context, new StorageResponseDouble(pending,
                transition: _ => pending));
            Assert.Null(await nonterminal.CancelAsync(fixture.Key));
            var invalidTerminal = fixture.Runtime(context, new StorageResponseDouble(pending,
                transition: job => job with { TerminalAtUtc = null }));
            Assert.Null(await invalidTerminal.CancelAsync(fixture.Key));

            // A valid response remains visible, and no synthetic response can
            // modify the real pending row.
            var exact = fixture.Runtime(context, new StorageResponseDouble(pending));
            Assert.Equal(pending.ToView(includeResult: true), await exact.FindAsync(fixture.Key));
            Assert.Equal(ProjectTestJobState.Pending,
                Assert.IsType<ProjectTestJob>(await store.FindAsync(fixture.Key, default)).State);
        });

    private static ProjectTestResultSummary Summary(ProjectTestRun run) => new(run.Execution, run.Coverage, run.Verdict,
        run.Freshness, run.EvidenceKind, run.DiscoveredTests, run.ExecutedAssertions,
        run.Data.Value.GetProperty("planDigest").GetProperty("value").GetString()!, run.Digest.Value);

    private static Task WithFixtureAsync(Func<Fixture, Task> scenario) =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async connection =>
            {
                var evaluator = await ProjectTestRuntime.ReadLoadedEvaluatorAsync();
                var fixture = ProjectTestRunnerTests.Fixture();
                var settings = JsonNode.Parse(fixture.Settings.CanonicalText)!.AsObject();
                settings["evaluator"] = JsonNode.Parse(evaluator.Data.CanonicalText);
                var input = new CompilerInputManifest(fixture.Source, SourceJson.Parse(settings.ToJsonString()));
                var branch = input.Source.Context.Branch;

                await using var writer = PostgreSqlMigrationTestDatabase.CreatePlatformContext(connection);
                var ordinarySchemaIsClean = await writer.Database.SqlQueryRaw<bool>("""
                    SELECT to_regclass('projectide_development.project_ide_test_jobs') IS NULL
                        AND to_regclass('public.project_ide_test_jobs') IS NULL AS "Value"
                    """).SingleAsync();
                Assert.True(ordinarySchemaIsClean);
                await ProjectTestJobDevelopmentProvisioning.ProvisionAsync(writer);

                var tenant = new Tenant(branch.TenantId.Value)
                { Name = "Project Test", Slug = "project-test", DisplayName = "Project Test" };
                var actor = new User { Email = "test-runtime@example.invalid", NormalizedEmail = "TEST-RUNTIME@EXAMPLE.INVALID" };
                var workspace = new Workspace
                { TenantId = tenant.Id, Name = "Project Test", Slug = "project-test", CreatedByUserId = actor.Id };
                var project = new Project
                {
                    Id = branch.ProjectId.Value, TenantId = tenant.Id, WorkspaceId = workspace.Id,
                    Name = "Project Test", Slug = "project-test", OwnerUserId = actor.Id, CreatedByUserId = actor.Id
                };
                var membership = new TenantUser
                { TenantId = tenant.Id, UserId = actor.Id, Status = TenantUserStatus.Active, JoinedAt = Now };
                var session = new Session
                { UserId = actor.Id, SessionKeyHash = "fixture-hash", ExpiresAt = Now.AddHours(1) };
                writer.AddRange(tenant, actor, workspace, project, membership, session);
                await writer.SaveChangesAsync();

                var tenantContext = new CurrentTenantService();
                tenantContext.SetTenant(tenant.Id, tenant.Slug);
                var hostRequest = new CompilerHostRequest(new(input));
                var request = new StartProjectTestJob(Guid.NewGuid(), input.Source.Context, input.Source.Digest,
                    input.InputDigest, hostRequest.ExecutionInputDigest);
                await scenario(new Fixture(connection, tenantContext, new Viewer(actor.Id, session.Id),
                    evaluator, new InputSource(hostRequest), request));
            });

    private sealed class Fixture(string database, CurrentTenantService tenant, Viewer viewer,
        CompilerArtifactIdentity evaluator, InputSource inputs, StartProjectTestJob request)
    {
        public string Database => database;
        public Viewer Viewer => viewer;
        public InputSource Inputs => inputs;
        public StartProjectTestJob Request => request;
        public ProjectTestJobKey Key => new(request.Context.Branch, request.JobId);
        public FixturePolicy Policy { get; } = new();
        public Func<CancellationToken, Task>? BeforeResultCommit { get; set; }

        public ProjectTestRun Evaluate()
        {
            var requestInput = inputs.Request.Input.Materialize();
            return ProjectTestPlan.Compile(ProjectSemanticBinder.Bind(requestInput, inputs.Request.Snapshots), evaluator)
                .Execute(requestInput.InputDigest);
        }

        public AppDbContext Open() => new(
            new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(database).Options, tenant);

        public ProjectTestRuntime Runtime(AppDbContext db, IProjectTestJobStore? responseStore = null)
        {
            var clock = new FixedClock();
            var contexts = new ProjectIdeViewerContextReader(viewer, tenant, new SessionRepository(db),
                new TenantRepository(db), clock);
            return new(new ProjectIdeOperationAccess(contexts, Policy), inputs,
                responseStore ?? new ResultCommitHookStore(new ProjectTestJobStore(db), () => BeforeResultCommit),
                clock, evaluator);
        }
    }

    private sealed class FixturePolicy : IProjectIdeOperationAuthorization
    {
        public HashSet<SecurityOperationRef> Allowed { get; } = [];

        public ValueTask<bool> IsAllowedAsync(ProjectIdeViewerContext viewer, SecurityOperationRef operation,
            SecuritySourceIdentitySnapshot source, string sourceDigest, CancellationToken cancellationToken) =>
            ValueTask.FromResult(Allowed.Contains(operation));
    }

    private sealed class InputSource(CompilerHostRequest input) : IProjectTestInputSource
    {
        public CompilerHostRequest Request => input;
        public Func<CancellationToken, Task>? BeforeResolve { get; set; }

        public async Task<CompilerHostRequest?> ResolveAsync(ProjectIdeViewerContext viewer, ProjectTestJobBinding binding,
            CancellationToken cancellationToken)
        {
            if (BeforeResolve is { } beforeResolve)
                await beforeResolve(cancellationToken);
            return input;
        }
    }

    private sealed class StorageResponseDouble(ProjectTestJob? found,
        Func<ProjectTestJob, ProjectTestJob>? create = null, Func<ProjectTestJob, ProjectTestJob>? transition = null)
        : IProjectTestJobStore
    {
        public Task<ProjectTestJob?> FindAsync(ProjectTestJobKey key, CancellationToken cancellationToken) =>
            Task.FromResult(found);

        public Task<ProjectTestJob?> CreateAsync(ProjectTestJob job, Func<CancellationToken, Task<bool>> reauthorize,
            CancellationToken cancellationToken) =>
            Task.FromResult<ProjectTestJob?>(create is null ? throw new InvalidOperationException("Unexpected creation.") : create(job));

        public Task<ProjectTestJob?> TransitionAsync(ProjectTestJob pending, ProjectTestJob terminal,
            Func<CancellationToken, Task<bool>> reauthorize, CancellationToken cancellationToken) =>
            Task.FromResult<ProjectTestJob?>(transition is null
                ? throw new InvalidOperationException("Unexpected transition.") : transition(terminal));
    }

    private sealed class ResultCommitHookStore(ProjectTestJobStore store, Func<Func<CancellationToken, Task>?> beforeCommit)
        : IProjectTestJobStore
    {
        public Task<ProjectTestJob?> FindAsync(ProjectTestJobKey key, CancellationToken cancellationToken) =>
            store.FindAsync(key, cancellationToken);

        public Task<ProjectTestJob?> CreateAsync(ProjectTestJob job, Func<CancellationToken, Task<bool>> reauthorize,
            CancellationToken cancellationToken) => store.CreateAsync(job, reauthorize, cancellationToken);

        public Task<ProjectTestJob?> TransitionAsync(ProjectTestJob pending, ProjectTestJob terminal,
            Func<CancellationToken, Task<bool>> reauthorize, CancellationToken cancellationToken)
        {
            var checks = 0;
            return store.TransitionAsync(pending, terminal, async token =>
            {
                if (++checks == 2 && beforeCommit() is { } before)
                    await before(token);
                return await reauthorize(token);
            }, cancellationToken);
        }
    }

    private sealed record Viewer(Guid? UserId, Guid? SessionId) : ICurrentUser
    {
        public string? Email => null;
        public SystemRole? SystemRole => null;
        public bool IsAuthenticated => true;
    }

    private sealed class FixedClock : IClock
    {
        public DateTimeOffset UtcNow => Now.AddTicks(1);
    }
}
