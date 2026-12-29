using System.Text.Json;
using Coglatas.Application.Forms;
using Coglatas.Domain.Enums;
using FsCheck.Xunit;

namespace Coglatas.Tests.Forms;

public sealed partial class FormServiceTests
{
    [Theory]
    [InlineData("")]
    [InlineData("A")]
    [InlineData("BBBB")]
    [InlineData("AACABCCAB")]
    [InlineData("ACABBBCAACABBACC")]
    public Task SingleChoiceSummaryMatchesReferenceAndPreservesCountsWhenReordered(string responses) =>
        CheckSingleChoiceSummary(responses);

    [Theory]
    [InlineData("", "")]
    [InlineData("", "A")]
    [InlineData("", "CAB")]
    [InlineData("AAB", "ABCC")]
    public Task SingleChoiceSummaryCombinesDisjointRespondentGroups(string first, string second) =>
        CheckSingleChoicePartition(first, second);

    [Property(MaxTest = 40, EndSize = 12, Replay = "3255,3239")]
    public Task GeneratedSingleChoiceGroupsCombinePerOption(int[] first, int[] second) =>
        CheckSingleChoicePartition(ChoiceResponses(first), ChoiceResponses(second));

    private static async Task CheckSingleChoicePartition(string first, string second)
    {
        var firstGroup = await ReadChoiceSummary(first);
        var secondGroup = await ReadChoiceSummary(second);
        var combined = await ReadChoiceSummary(first + second);

        var expected = firstGroup
            .Zip(secondGroup, (left, right) => new KeyValuePair<string, int>(left.Key, left.Value + right.Value))
            .ToArray();
        Assert.Equal(expected, combined);
    }

    private static async Task CheckSingleChoiceSummary(string responses)
    {
        var expected = new[] { 'A', 'B', 'C' }
            .Select(option => new KeyValuePair<string, int>(option.ToString(), responses.Count(answer => answer == option)))
            .ToArray();

        var original = await ReadChoiceSummary(responses);
        var reversed = await ReadChoiceSummary(responses.Reverse());

        Assert.Equal(expected, original);
        Assert.Equal(original, reversed);
    }

    [Property(MaxTest = 60, EndSize = 16, Replay = "3239,3255")]
    public Task GeneratedSingleChoiceSummariesMatchReference(int[] choices) =>
        CheckSingleChoiceSummary(ChoiceResponses(choices));

    private static string ChoiceResponses(int[] choices)
    {
        const string options = "ABC";
        return new string(choices.Select(choice => options[(int)((uint)choice % (uint)options.Length)]).ToArray());
    }

    [Theory]
    [InlineData("")]
    [InlineData("A")]
    [InlineData("AB")]
    [InlineData("|AB")]
    [InlineData("AB|B||ABC")]
    [InlineData("B|AC|AC|ABC|A")]
    public Task MultipleChoiceSummaryCountsRespondentMembershipRegardlessOfOrder(string submissions) =>
        CheckMultipleChoiceSummary(submissions.Length == 0 ? [] : submissions.Split('|'));

    [Property(MaxTest = 60, EndSize = 16, Replay = "3254,3239")]
    public Task GeneratedMultipleChoiceSummariesMatchReference(int[] masks) =>
        CheckMultipleChoiceSummary(MultipleChoiceSelections(masks));

    [Theory]
    [InlineData("", "")]
    [InlineData("", "A")]
    [InlineData("|", "AB")]
    [InlineData("AB|B|", "D||ABC")]
    public Task MultipleChoiceSummariesCombineSeparateRespondentGroups(string first, string second) =>
        CheckMultipleChoicePartition(
            first.Length == 0 ? [] : first.Split('|'),
            second.Length == 0 ? [] : second.Split('|'));

    [Property(MaxTest = 40, EndSize = 8, Replay = "3255,3241")]
    public Task GeneratedMultipleChoiceGroupsCombinePerOption(int[] first, int[] second) =>
        CheckMultipleChoicePartition(MultipleChoiceSelections(first), MultipleChoiceSelections(second));

    private static string[] MultipleChoiceSelections(int[] masks)
    {
        const string labels = "ABCD";
        return masks.Select(mask => new string(labels
            .Where((_, index) => (mask & (1 << index)) != 0).ToArray())).ToArray();
    }

    private static async Task CheckMultipleChoicePartition(string[] first, string[] second)
    {
        string[] options = ["A", "B", "C", "D"];
        var left = await ReadMultipleChoiceSummary(first, options);
        var right = await ReadMultipleChoiceSummary(second, options);
        var combined = await ReadMultipleChoiceSummary([.. first, .. second], options);

        Assert.Equal(left.AnsweredCount + right.AnsweredCount, combined.AnsweredCount);
        var leftCounts = Assert.IsAssignableFrom<IReadOnlyDictionary<string, int>>(left.Counts);
        var rightCounts = Assert.IsAssignableFrom<IReadOnlyDictionary<string, int>>(right.Counts);
        var combinedCounts = Assert.IsAssignableFrom<IReadOnlyDictionary<string, int>>(combined.Counts);
        var expected = options.Select(option =>
            new KeyValuePair<string, int>(option, leftCounts[option] + rightCounts[option]));
        Assert.Equal(expected, combinedCounts.OrderBy(entry => entry.Key, StringComparer.Ordinal));
    }

    private static async Task CheckMultipleChoiceSummary(string[] selections)
    {
        string[] options = ["A", "B", "C", "D"];
        var expected = options.Select(option =>
            new KeyValuePair<string, int>(option, selections.Count(selection => selection.Contains(option, StringComparison.Ordinal))))
            .ToArray();

        await AssertMultipleChoiceSummary(selections, options, expected);
        await AssertMultipleChoiceSummary(
            selections.Reverse().Select(selection => new string(selection.Reverse().ToArray())).ToArray(),
            options.Reverse().ToArray(),
            expected);
    }

    private static async Task AssertMultipleChoiceSummary(
        string[] selections,
        string[] options,
        KeyValuePair<string, int>[] expected)
    {
        var tally = await ReadMultipleChoiceSummary(selections, options);
        Assert.Equal(selections.Count(selection => selection.Length > 0), tally.AnsweredCount);
        Assert.NotNull(tally.Counts);
        Assert.Equal(expected, tally.Counts.OrderBy(entry => entry.Key, StringComparer.Ordinal));
    }

    private static async Task<FormQuestionSummaryResponse> ReadMultipleChoiceSummary(
        string[] selections,
        string[] options)
    {
        var fixture = FormFixture.Create();
        var manager = fixture.AddUser();
        fixture.AddWorkspaceMember(manager.Id, WorkspaceRole.Admin);
        var form = fixture.AddForm(FormStatus.Open);
        var question = fixture.AddQuestion(form, FormQuestionType.MultipleChoice, isRequired: false, options);
        foreach (var selection in selections)
        {
            var respondent = fixture.AddUser();
            fixture.AddWorkspaceMember(respondent.Id, WorkspaceRole.Member);
            fixture.Current.UserIdValue = respondent.Id;
            var answer = JsonSerializer.Serialize(selection.Select(option => option.ToString()));
            var submitted = await fixture.Service.SubmitResponseAsync(form.Id, new SubmitFormResponseRequest([
                new SubmitFormAnswerRequest(question.Id, AnswerJson: answer),
            ]));
            Assert.True(submitted.IsSuccess, submitted.Error);
        }

        fixture.Current.UserIdValue = manager.Id;
        var result = await fixture.Service.GetSummaryAsync(form.Id);
        Assert.True(result.IsSuccess);
        var summary = Assert.IsType<FormSummaryResponse>(result.Value);
        Assert.Equal(selections.Length, summary.TotalResponses);
        var tally = Assert.Single(summary.QuestionSummaries);
        Assert.Equal(question.Id, tally.FormQuestionId);
        return tally;
    }

    private static async Task<KeyValuePair<string, int>[]> ReadChoiceSummary(IEnumerable<char> responseOrder)
    {
        var fixture = FormFixture.Create();
        var manager = fixture.AddUser();
        fixture.AddWorkspaceMember(manager.Id, WorkspaceRole.Admin);
        fixture.Current.UserIdValue = manager.Id;
        var form = fixture.AddForm(FormStatus.Open);
        var question = fixture.AddQuestion(form, FormQuestionType.SingleChoice, isRequired: true, ["A", "B", "C"]);
        var responseCount = 0;
        foreach (var answer in responseOrder)
        {
            var respondent = fixture.AddUser();
            fixture.AddWorkspaceMember(respondent.Id, WorkspaceRole.Member);
            fixture.AddResponse(form, respondent.Id, [(question, answer.ToString(), null)]);
            responseCount++;
        }

        var result = await fixture.Service.GetSummaryAsync(form.Id);

        Assert.True(result.IsSuccess);
        var summary = Assert.IsType<FormSummaryResponse>(result.Value);
        Assert.Equal(responseCount, summary.TotalResponses);
        var tally = Assert.Single(summary.QuestionSummaries);
        Assert.Equal(question.Id, tally.FormQuestionId);
        Assert.Equal(responseCount, tally.AnsweredCount);
        Assert.NotNull(tally.Counts);
        return tally.Counts.OrderBy(entry => entry.Key, StringComparer.Ordinal).ToArray();
    }
}
