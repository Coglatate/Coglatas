using Coglatas.Application.Forms;
using Coglatas.Domain.Enums;
using FsCheck.Xunit;

namespace Coglatas.Tests.Forms;

public sealed partial class FormServiceTests
{
    [Property(MaxTest = 40, EndSize = 8, Replay = "3255,3239")]
    public Task ANewSingleChoiceResponseChangesOnlyItsSelectedCount(int[] choices, int nextChoice)
    {
        const string options = "ABC";
        var previous = choices.Select(choice => options[(int)((uint)choice % (uint)options.Length)])
            .ToArray();
        var next = options[(int)((uint)nextChoice % (uint)options.Length)];
        return AssertSingleChoiceSummaryTransition(previous, next);
    }

    [Theory]
    [InlineData("", 'A')]
    [InlineData("A", 'A')]
    public Task SingleChoiceSummaryReflectsTheNextSubmission(string previous, char next) =>
        AssertSingleChoiceSummaryTransition(previous.ToCharArray(), next);

    private static async Task AssertSingleChoiceSummaryTransition(char[] previous, char next)
    {
        string[] options = ["A", "B", "C"];
        var fixture = FormFixture.Create();
        var manager = fixture.AddUser();
        fixture.AddWorkspaceMember(manager.Id, WorkspaceRole.Admin);
        var form = fixture.AddForm(FormStatus.Open);
        var question = fixture.AddQuestion(form, FormQuestionType.SingleChoice, isRequired: true, options);

        async Task Submit(char choice)
        {
            var respondent = fixture.AddUser();
            fixture.AddWorkspaceMember(respondent.Id, WorkspaceRole.Member);
            fixture.Current.UserIdValue = respondent.Id;
            var result = await fixture.Service.SubmitResponseAsync(form.Id, new SubmitFormResponseRequest([
                new SubmitFormAnswerRequest(question.Id, AnswerText: choice.ToString()),
            ]));
            Assert.True(result.IsSuccess, result.Error);
        }

        async Task<int[]> ReadCounts(int expectedResponses)
        {
            fixture.Current.UserIdValue = manager.Id;
            var result = await fixture.Service.GetSummaryAsync(form.Id);
            Assert.True(result.IsSuccess, result.Error);
            var summary = Assert.IsType<FormSummaryResponse>(result.Value);
            Assert.Equal(expectedResponses, summary.TotalResponses);
            var tally = Assert.Single(summary.QuestionSummaries);
            Assert.Equal(question.Id, tally.FormQuestionId);
            Assert.Equal(expectedResponses, tally.AnsweredCount);
            Assert.NotNull(tally.Counts);
            Assert.Equal(options.Length, tally.Counts.Count);
            return options.Select(option => tally.Counts[option]).ToArray();
        }

        foreach (var choice in previous)
            await Submit(choice);

        var before = await ReadCounts(previous.Length);
        Assert.Equal(options.Select(option => previous.Count(answer => answer == option[0])), before);

        await Submit(next);
        var after = await ReadCounts(previous.Length + 1);
        var expected = before.Select((count, index) => count + (options[index][0] == next ? 1 : 0));
        Assert.Equal(expected, after);
    }
}
