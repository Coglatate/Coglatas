using System.Globalization;
using System.Text.Json.Nodes;
using Coglatas.Domain.ProjectIde;
using FsCheck.Xunit;
using static Coglatas.Tests.ProjectIde.CompilerContractFixtures;

namespace Coglatas.Tests.ProjectIde;

public sealed class ScenarioElapsedScheduleImpactTests
{
    [Theory]
    [InlineData(8, 15, 3, 0)]
    [InlineData(11, 15, 0, 0)]
    [InlineData(14, 18, 0, 3)]
    public void TaskDelayConsumesSlackBeforeMovingTheModeledFinish(long duration, long horizon, long firstFloat, long delta)
    {
        var (scenario, before, after) = Pair(ProjectSimulationTests.Plan(), duration);
        var impact = Compare(scenario, before, after);

        Assert.Equal(ScenarioElapsedScheduleImpactState.Complete, impact.State);
        Assert.Equal(delta, impact.ModeledFinishDeltaTicks);
        var basis = Assert.IsType<ElapsedRunSchedule>(impact.Baseline);
        var changed = Assert.IsType<ElapsedRunSchedule>(impact.Hypothesis);
        Assert.Equal(before.Digest, basis.RunDigest);
        Assert.Equal(after.Digest, changed.RunDigest);
        Assert.Equal(15, basis.FinishOffsetTicks);
        Assert.Equal(horizon, changed.FinishOffsetTicks);
        Assert.Equal(6, Task(basis, 7).TotalFloatTicks);
        Assert.Equal(0, Task(basis, 8).TotalFloatTicks);
        Assert.Equal(12, Task(basis, 9).StartOffsetTicks);
        Assert.Equal(15, Task(basis, 9).FinishOffsetTicks);
        Assert.Equal(firstFloat, Task(changed, 7).TotalFloatTicks);
        Assert.Equal(delta, Task(changed, 8).TotalFloatTicks);
        Assert.Equal(horizon, Task(changed, 9).FinishOffsetTicks);
        Assert.All(basis.Tasks, row => Assert.Equal(scenario.Basis.Source.Context, row.Task.Context));
        Assert.All(changed.Tasks, row => Assert.Equal(scenario.Input.Source.Context, row.Task.Context));
    }

    [Theory]
    [InlineData(2, 15, -2, 0)]
    [InlineData(0, 14, -3, 1)]
    public void ShorteningTheCriticalTaskCanMoveTheCriticalPath(long duration, long horizon, long delta, long shortenedFloat)
    {
        var (scenario, before, after) = Pair(ProjectSimulationTests.Plan(first: 10, second: 4), duration, taskId: 8);

        var impact = Compare(scenario, before, after);

        Assert.Equal(ScenarioElapsedScheduleImpactState.Complete, impact.State);
        Assert.Equal(delta, impact.ModeledFinishDeltaTicks);
        var basis = Assert.IsType<ElapsedRunSchedule>(impact.Baseline);
        var changed = Assert.IsType<ElapsedRunSchedule>(impact.Hypothesis);
        Assert.Equal(17, basis.FinishOffsetTicks);
        Assert.Equal(0, Task(basis, 8).TotalFloatTicks);
        Assert.Equal(horizon, changed.FinishOffsetTicks);
        Assert.Equal(shortenedFloat, Task(changed, 8).TotalFloatTicks);
        Assert.Equal(horizon, Task(changed, 9).FinishOffsetTicks);
    }

    [Fact]
    public void MultipleSuccessorsUseTheTightestLatestFinish()
    {
        var (scenario, before, after) = Pair(ForkPlan(ProjectSimulationTests.Plan(), 10, 8), 8);
        var impact = Compare(scenario, before, after);

        Assert.Equal(ScenarioElapsedScheduleImpactState.Complete, impact.State);
        Assert.Equal(3, impact.ModeledFinishDeltaTicks);
        var basis = Assert.IsType<ElapsedRunSchedule>(impact.Baseline);
        var changed = Assert.IsType<ElapsedRunSchedule>(impact.Hypothesis);
        Assert.Equal(23, basis.FinishOffsetTicks);
        Assert.Equal(26, changed.FinishOffsetTicks);
        Assert.Equal(0, Task(basis, 7).TotalFloatTicks);
        Assert.Equal(8, Task(basis, 8).TotalFloatTicks);
        Assert.Equal(8, Task(basis, 9).TotalFloatTicks);
        Assert.Equal(11, Task(changed, 9).TotalFloatTicks);
        Assert.Equal(0, Task(changed, 10).TotalFloatTicks);
    }

    [Fact]
    public void AnOlderScenarioOrAnotherBaselineCannotSupplyScheduleEvidence()
    {
        var plan = ProjectSimulationTests.Plan();
        var (scenario, before, after) = Pair(plan, 8);
        var (_, _, earlier) = Pair(plan, 9, revision: 802);
        var (_, unrelated, _) = Pair(ProjectSimulationTests.Plan(first: 6), 8);

        Assert.Equal("coglatas.schedule-impact.wrong-scenario-input", AssertRefusal(Compare(scenario, before, earlier)));
        Assert.Equal("coglatas.schedule-impact.wrong-scenario-input", AssertRefusal(Compare(scenario, unrelated, after)));
        Assert.Equal("coglatas.comparison.wrong-run", AssertRefusal(
            ProjectScenarioElapsedScheduleImpact.Compare(scenario, before, before.Digest, after, after.Manifest.Digest)));
    }

    [Fact]
    public void BothCompleteRunConditionsMustMatch()
    {
        var (scenario, before, after) = Pair(ProjectSimulationTests.Plan(), 8);
        var differentClock = Run(after.Manifest.Plan, 823, start: 200);
        var differentBound = Run(after.Manifest.Plan, 824, limits: new(MaximumEvents: 100));

        Assert.Equal("coglatas.schedule-impact.different-run-conditions", AssertRefusal(Compare(scenario, before, differentClock)));
        Assert.Equal("coglatas.schedule-impact.different-run-conditions", AssertRefusal(Compare(scenario, before, differentBound)));
    }

    [Fact]
    public void PartialAndStaleRunsHaveNoSchedulesOrDelta()
    {
        var (scenario, before, after) = Pair(ProjectSimulationTests.Plan(), 8);
        var partial = Run(after.Manifest.Plan, 823, limits: new(MaximumEvents: 2));
        var stale = ProjectSimulation.Execute(after.Manifest, scenario.Basis.InputDigest);
        Assert.Equal(CompilerCoverage.Partial, partial.Coverage);
        Assert.Equal(CompilerFreshness.Stale, stale.Freshness);
        foreach (var run in new[] { partial, stale })
        {
            var impact = Compare(scenario, before, run);
            Assert.Equal(ScenarioElapsedScheduleImpactState.Incomplete, impact.State);
            AssertNoProjection(impact);
        }
    }

    [Fact]
    public void ExactProjectionBudgetAndCancellationPreserveTheOriginalRecordings()
    {
        var (scenario, before, after) = Pair(ProjectSimulationTests.Plan(), 8);
        var beforeData = before.Data;
        var afterData = after.Data;
        var first = Compare(scenario, before, after);
        Assert.Equal(ScenarioElapsedScheduleImpactState.Complete, first.State);
        var bounded = Compare(scenario, before, after, first.LogicalOperationsConsumed - 1);
        Assert.Equal(ScenarioElapsedScheduleImpactState.OperationLimit, bounded.State);
        AssertNoProjection(bounded);
        Assert.Equal(first.LogicalOperationsConsumed - 1, bounded.LogicalOperationsConsumed);
        var exact = Compare(scenario, before, after, first.LogicalOperationsConsumed);
        Assert.Equal(first.Baseline!.Tasks.ToArray(), exact.Baseline!.Tasks.ToArray());
        Assert.Equal(first.Hypothesis!.Tasks.ToArray(), exact.Hypothesis!.Tasks.ToArray());

        using var cancellation = new CancellationTokenSource();
        cancellation.Cancel();
        Assert.Throws<OperationCanceledException>(() =>
            ProjectScenarioElapsedScheduleImpact.Compare(scenario, before, before.Digest, after, after.Digest,
                cancellationToken: cancellation.Token));
        Assert.Same(beforeData, before.Data);
        Assert.Same(afterData, after.Data);
    }

    [Theory]
    [InlineData(0, 0, 0, 0, 0, 1)]
    [InlineData(1, 2, 1, 1, 0, 3)]
    [InlineData(3, 1, 2, 0, 1, 0)]
    public void ElapsedJoinMatchesExhaustiveFeasibleSchedules(
        int first, int second, int last, int firstLag, int secondLag, int changedFirst) =>
        CheckElapsedJoin(first, second, last, firstLag, secondLag, changedFirst);

    [Property(MaxTest = 40, EndSize = 16, Replay = "3254,3255")]
    public void GeneratedElapsedJoinsMatchExhaustiveFeasibleSchedules(
        uint firstTicks, uint secondTicks, uint lastTicks, uint firstLagTicks, uint secondLagTicks, uint change)
    {
        var first = (int)(firstTicks % 4);
        var changedFirst = (first + 1 + (int)(change % 3)) % 4;
        CheckElapsedJoin(first, (int)(secondTicks % 4), (int)(lastTicks % 4),
            (int)(firstLagTicks % 3), (int)(secondLagTicks % 3), changedFirst);
    }

    private static void CheckElapsedJoin(
        int first, int second, int last, int firstLag, int secondLag, int changedFirst)
    {
        var (scenario, before, after) = Pair(ProjectSimulationTests.Plan(first, second, last, firstLag, secondLag), changedFirst);
        var impact = Compare(scenario, before, after);
        Assert.Equal(ScenarioElapsedScheduleImpactState.Complete, impact.State);

        var expectedBefore = EnumerateJoinSchedules(first, second, last, firstLag, secondLag);
        var expectedAfter = EnumerateJoinSchedules(changedFirst, second, last, firstLag, secondLag);
        var baseline = Assert.IsType<ElapsedRunSchedule>(impact.Baseline);
        var hypothesis = Assert.IsType<ElapsedRunSchedule>(impact.Hypothesis);
        Assert.Equal(expectedBefore.Finish, baseline.FinishOffsetTicks);
        Assert.Equal(expectedAfter.Finish, hypothesis.FinishOffsetTicks);
        Assert.Equal(expectedAfter.Finish - expectedBefore.Finish, impact.ModeledFinishDeltaTicks);
        Assert.Equal(expectedBefore.FirstFloat, Task(baseline, 7).TotalFloatTicks);
        Assert.Equal(expectedBefore.SecondFloat, Task(baseline, 8).TotalFloatTicks);
        Assert.Equal(expectedAfter.FirstFloat, Task(hypothesis, 7).TotalFloatTicks);
        Assert.Equal(expectedAfter.SecondFloat, Task(hypothesis, 8).TotalFloatTicks);

        var (reorderedScenario, reorderedBefore, reorderedAfter) =
            Pair(ProjectSimulationTests.Plan(first, second, last, firstLag, secondLag, reverse: true), changedFirst);
        var reorderedImpact = Compare(reorderedScenario, reorderedBefore, reorderedAfter);
        Assert.Equal(ScenarioElapsedScheduleImpactState.Complete, reorderedImpact.State);
        Assert.Equal(impact.ModeledFinishDeltaTicks, reorderedImpact.ModeledFinishDeltaTicks);

        // Changing the elapsed tick scale preserves the ordering and scales every offset.
        const int scale = 2;
        var (scaledScenario, scaledBefore, scaledAfter) = Pair(
            ProjectSimulationTests.Plan(first * scale, second * scale, last * scale, firstLag * scale, secondLag * scale),
            changedFirst * scale);
        var scaled = Compare(scaledScenario, scaledBefore, scaledAfter);
        Assert.Equal(ScenarioElapsedScheduleImpactState.Complete, scaled.State);
        Assert.Equal(impact.ModeledFinishDeltaTicks * scale, scaled.ModeledFinishDeltaTicks);
        AssertScaledJoin(baseline, Assert.IsType<ElapsedRunSchedule>(scaled.Baseline), scale);
        AssertScaledJoin(hypothesis, Assert.IsType<ElapsedRunSchedule>(scaled.Hypothesis), scale);
    }

    private static void AssertScaledJoin(ElapsedRunSchedule original, ElapsedRunSchedule scaled, int scale)
    {
        Assert.Equal(original.FinishOffsetTicks * scale, scaled.FinishOffsetTicks);
        foreach (var taskId in new[] { 7, 8, 9 })
        {
            var expected = Task(original, taskId);
            var actual = Task(scaled, taskId);
            Assert.Equal(expected.StartOffsetTicks * scale, actual.StartOffsetTicks);
            Assert.Equal(expected.FinishOffsetTicks * scale, actual.FinishOffsetTicks);
            Assert.Equal(expected.TotalFloatTicks * scale, actual.TotalFloatTicks);
        }
    }

    [Theory]
    [InlineData(0)]
    [InlineData(7)]
    [InlineData(15)]
    public void IndependentTaskWithinTheBaselineHorizonPreservesTheJoinSchedule(long independentDuration)
    {
        var originalPlan = ProjectSimulationTests.Plan();
        var input = originalPlan.Input;
        var tasks = JsonNode.Parse(input.Source.Declarations.CanonicalText)!.AsArray();
        var independent = tasks.Single(node => node!["entityId"]!.GetValue<string>() == Id(9))!.DeepClone();
        independent["entityId"] = Id(10);
        independent["payload"]!["duration"]!["value"] = independentDuration.ToString(CultureInfo.InvariantCulture);
        tasks.Add(independent);

        var source = ProjectSource.Create(input.Source.Context, input.Source.Documents, Json(tasks), input.Source.Relations);
        var (originalScenario, originalBefore, originalAfter) = Pair(originalPlan, 14);
        var (expandedScenario, expandedBefore, expandedAfter) = Pair(Plan(new(source, input.Settings)), 14);
        var original = Compare(originalScenario, originalBefore, originalAfter);
        var expanded = Compare(expandedScenario, expandedBefore, expandedAfter);

        Assert.Equal(ScenarioElapsedScheduleImpactState.Complete, original.State);
        Assert.Equal(ScenarioElapsedScheduleImpactState.Complete, expanded.State);
        Assert.Equal(3, original.ModeledFinishDeltaTicks);
        Assert.Equal(original.ModeledFinishDeltaTicks, expanded.ModeledFinishDeltaTicks);
        AssertPreservedSchedule(Assert.IsType<ElapsedRunSchedule>(original.Baseline),
            Assert.IsType<ElapsedRunSchedule>(expanded.Baseline), independentDuration);
        AssertPreservedSchedule(Assert.IsType<ElapsedRunSchedule>(original.Hypothesis),
            Assert.IsType<ElapsedRunSchedule>(expanded.Hypothesis), independentDuration);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(10_000)]
    public void ACommonVirtualStartShiftPreservesElapsedScheduleOffsets(long shiftedStart)
    {
        var plan = ProjectSimulationTests.Plan();
        var (scenario, before, after) = Pair(plan, 14);
        var original = Compare(scenario, before, after);
        var shifted = Compare(scenario, Run(plan, 823, shiftedStart), Run(Plan(scenario.Input), 824, shiftedStart));

        Assert.Equal(ScenarioElapsedScheduleImpactState.Complete, original.State);
        Assert.Equal(ScenarioElapsedScheduleImpactState.Complete, shifted.State);
        Assert.Equal(original.ModeledFinishDeltaTicks, shifted.ModeledFinishDeltaTicks);

        var originalBaseline = Assert.IsType<ElapsedRunSchedule>(original.Baseline);
        var shiftedBaseline = Assert.IsType<ElapsedRunSchedule>(shifted.Baseline);
        var originalHypothesis = Assert.IsType<ElapsedRunSchedule>(original.Hypothesis);
        var shiftedHypothesis = Assert.IsType<ElapsedRunSchedule>(shifted.Hypothesis);

        Assert.Equal(originalBaseline.FinishOffsetTicks, shiftedBaseline.FinishOffsetTicks);
        Assert.Equal(originalHypothesis.FinishOffsetTicks, shiftedHypothesis.FinishOffsetTicks);
        foreach (var entityId in new[] { 7, 8, 9 })
        {
            AssertOffsets(Task(originalBaseline, entityId), Task(shiftedBaseline, entityId));
            AssertOffsets(Task(originalHypothesis, entityId), Task(shiftedHypothesis, entityId));
        }
    }

    private static void AssertOffsets(ElapsedTaskSchedule expected, ElapsedTaskSchedule actual) =>
        Assert.Equal((expected.StartOffsetTicks, expected.FinishOffsetTicks, expected.TotalFloatTicks),
            (actual.StartOffsetTicks, actual.FinishOffsetTicks, actual.TotalFloatTicks));

    private static void AssertPreservedSchedule(ElapsedRunSchedule original, ElapsedRunSchedule expanded, long independentDuration)
    {
        Assert.Equal(original.FinishOffsetTicks, expanded.FinishOffsetTicks);
        Assert.Equal(original.Tasks.Count + 1, expanded.Tasks.Count);
        var independent = Task(expanded, 10);
        Assert.Equal(0, independent.StartOffsetTicks);
        Assert.Equal(independentDuration, independent.FinishOffsetTicks);
        Assert.Equal(expanded.FinishOffsetTicks - independentDuration, independent.TotalFloatTicks);

        foreach (var entityId in new[] { 7, 8, 9 })
        {
            AssertOffsets(Task(original, entityId), Task(expanded, entityId));
        }
    }

    // Enumerate nonnegative integer start assignments for the two roots and their join.
    // The serial sum including both lags supplies a feasible upper bound.
    private static (long Finish, long FirstFloat, long SecondFloat) EnumerateJoinSchedules(
        int first, int second, int last, int firstLag, int secondLag)
    {
        var starts = Enumerable.Range(0, first + second + last + firstLag + secondLag + 1).ToArray();
        var feasible = (from firstStart in starts
                        from secondStart in starts
                        from joinStart in starts
                        where joinStart >= firstStart + first + firstLag
                           && joinStart >= secondStart + second + secondLag
                        select (FirstStart: firstStart, SecondStart: secondStart, Finish: joinStart + last)).ToArray();
        var finish = feasible.Min(schedule => schedule.Finish);
        var optimal = feasible.Where(schedule => schedule.Finish == finish).ToArray();
        return (finish, optimal.Max(schedule => schedule.FirstStart), optimal.Max(schedule => schedule.SecondStart));
    }

    [Theory]
    [InlineData(0, 0, 0, 0, 1, 1)]
    [InlineData(0, 0, 0, 1, 0, 1)]
    [InlineData(1, 2, 2, 0, 0, 2)]
    [InlineData(2, 0, 1, 2, 1, 0)]
    public void ElapsedForkAndJoinMatchExhaustiveFeasibleSchedules(
        int first, int second, int joinDuration, int fork, int forkLag, int changedFirst) =>
        CheckElapsedFork(first, second, joinDuration, fork, forkLag, changedFirst);

    [Property(MaxTest = 20, EndSize = 12, Replay = "3255,3257")]
    public void GeneratedElapsedForksMatchExhaustiveFeasibleSchedules(
        uint firstTicks, uint secondTicks, uint joinTicks, uint forkTicks, uint lagTicks, uint change)
    {
        var first = (int)(firstTicks % 3);
        var changedFirst = (first + 1 + (int)(change % 2)) % 3;
        CheckElapsedFork(first, (int)(secondTicks % 3), (int)(joinTicks % 3),
            (int)(forkTicks % 3), (int)(lagTicks % 3), changedFirst);
    }

    private static void CheckElapsedFork(int first, int second, int joinDuration, int fork, int forkLag, int changedFirst)
    {
        foreach (var reverse in new[] { false, true })
        {
            var plan = ForkPlan(ProjectSimulationTests.Plan(first, second, joinDuration, 0, 0, reverse: reverse), fork, forkLag);
            var (scenario, before, after) = Pair(plan, changedFirst);
            var result = Compare(scenario, before, after);
            Assert.Equal(ScenarioElapsedScheduleImpactState.Complete, result.State);
            var baseline = Assert.IsType<ElapsedRunSchedule>(result.Baseline);
            var hypothesis = Assert.IsType<ElapsedRunSchedule>(result.Hypothesis);
            var expectedBefore = EnumerateForkSchedules(first, second, joinDuration, fork, forkLag);
            var expectedAfter = EnumerateForkSchedules(changedFirst, second, joinDuration, fork, forkLag);
            AssertForkProjection(baseline, expectedBefore);
            AssertForkProjection(hypothesis, expectedAfter);
            Assert.Equal(expectedAfter.Finish - expectedBefore.Finish, result.ModeledFinishDeltaTicks);
        }
    }

    private static void AssertForkProjection(ElapsedRunSchedule run, (long Finish, long FirstFloat, long SecondFloat) expected)
    {
        Assert.Equal(expected.Finish, run.FinishOffsetTicks);
        Assert.Equal(expected.FirstFloat, Task(run, 7).TotalFloatTicks);
        Assert.Equal(expected.SecondFloat, Task(run, 8).TotalFloatTicks);
    }

    // Enumerate feasible integer starts for two roots, their join, and a fork from the first root.
    private static (long Finish, long FirstFloat, long SecondFloat) EnumerateForkSchedules(
        int first, int second, int joinDuration, int fork, int forkLag)
    {
        var starts = Enumerable.Range(0, first + second + joinDuration + fork + forkLag + 1).ToArray();
        var schedules = (from firstStart in starts
                         from secondStart in starts
                         from joinStart in starts
                         from forkStart in starts
                         where joinStart >= firstStart + first && joinStart >= secondStart + second
                            && forkStart >= firstStart + first + forkLag
                         select (FirstStart: firstStart, SecondStart: secondStart,
                             Finish: Math.Max(joinStart + joinDuration, forkStart + fork))).ToArray();
        var finish = schedules.Min(schedule => schedule.Finish);
        var optimal = schedules.Where(schedule => schedule.Finish == finish).ToArray();
        return (finish, optimal.Max(schedule => schedule.FirstStart), optimal.Max(schedule => schedule.SecondStart));
    }

    private static CompilerExecutionPlan ForkPlan(CompilerExecutionPlan joinPlan, long fork, long lag)
    {
        var input = joinPlan.Input;
        var tasks = JsonNode.Parse(input.Source.Declarations.CanonicalText)!.AsArray();
        var task = tasks.Single(node => node!["entityId"]!.GetValue<string>() == Id(9))!.DeepClone();
        task["entityId"] = Id(10);
        task["payload"]!["duration"]!["value"] = fork.ToString(CultureInfo.InvariantCulture);
        tasks.Add(task);

        var relations = JsonNode.Parse(input.Source.Relations.CanonicalText)!.AsArray();
        var dependency = relations.Single(node => node!["relationId"]!.GetValue<string>() == Id(37))!.DeepClone();
        dependency["relationId"] = Id(39);
        dependency["source"]!["reference"]!["entityId"] = Id(10);
        dependency["payload"]!["lag"]!["value"] = lag.ToString(CultureInfo.InvariantCulture);
        relations.Add(dependency);

        var source = ProjectSource.Create(input.Source.Context, input.Source.Documents, Json(tasks), Json(relations));
        return Plan(new(source, input.Settings));
    }

    private static (ProjectScenarioPlan Scenario, ProjectSimulationRun Before, ProjectSimulationRun After) Pair(
        CompilerExecutionPlan plan, long duration, int revision = 801, int taskId = 7)
    {
        var node = plan.Data.Value.GetProperty("tasks").EnumerateArray().Single(row => row.GetProperty("sourceEntityId").GetString() == Id(taskId));
        var target = ProjectLocation.Parse(SourceJson.Parse(node.GetProperty("location").GetRawText()));
        var value = JsonNode.Parse(node.GetProperty("duration").GetRawText())!;
        value["value"] = duration.ToString(CultureInfo.InvariantCulture);
        var prepared = ProjectScenarios.Prepare(ProjectSemanticBinder.Bind(plan.Input), plan.Input.InputDigest,
            ScenarioId.Parse(Id(800)), ScenarioRevisionId.Parse(Id(revision)), [new(target, ProjectScenarioOverrideKind.TaskDuration, Json(value))]);
        Assert.Equal(ProjectScenarioState.Ready, prepared.State);
        var scenario = Assert.IsType<ProjectScenarioPlan>(prepared.Plan);
        return (scenario, Run(plan, 821), Run(Plan(scenario.Input), 822));
    }

    private static CompilerExecutionPlan Plan(CompilerInputManifest input) =>
        Assert.IsType<CompilerExecutionPlan>(PureCoreCompiler.Compile(input, input.Compiler).Publication?.ExecutionPlan);

    private static ProjectSimulationRun Run(CompilerExecutionPlan plan, int id, long start = 100, SimulationRunLimits? limits = null) =>
        ProjectSimulation.Execute(new(plan, Guid.Parse(Id(id)), start, limits), plan.Input.InputDigest);

    private static ProjectScenarioElapsedScheduleImpact Compare(ProjectScenarioPlan scenario, ProjectSimulationRun before,
        ProjectSimulationRun after, int? limit = null) =>
        ProjectScenarioElapsedScheduleImpact.Compare(scenario, before, before.Digest, after, after.Digest, limit);

    private static ElapsedTaskSchedule Task(ElapsedRunSchedule run, int entityId) =>
        Assert.Single(run.Tasks, row => row.Task.EntityId == EntityId.Parse(Id(entityId)));

    private static string AssertRefusal(ProjectScenarioElapsedScheduleImpact impact)
    {
        Assert.Equal(ScenarioElapsedScheduleImpactState.Refused, impact.State);
        AssertNoProjection(impact);
        return Assert.IsType<string>(impact.Reason);
    }

    private static void AssertNoProjection(ProjectScenarioElapsedScheduleImpact impact)
    {
        Assert.Null(impact.Baseline);
        Assert.Null(impact.Hypothesis);
        Assert.Null(impact.ModeledFinishDeltaTicks);
    }
}
