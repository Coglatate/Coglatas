using Coglatas.Application.Forms;
using Coglatas.Domain.Enums;
using FsCheck.Xunit;

namespace Coglatas.Tests.Forms;

public sealed partial class FormServiceTests
{
    [Theory]
    [InlineData("")]
    [InlineData("---")]
    [InlineData("FFT-TFTT")]
    [InlineData("FFFF")]
    public async Task BooleanSummaryCountsSubmittedAnswersForTheSelectedQuestion(string submissions)
    {
        var answered = submissions.Length - submissions.Count(answer => answer == '-');
        var trueCount = submissions.Count(answer => answer == 'T');

        await AssertBooleanSummary(submissions, answered, trueCount);
        await AssertBooleanSummary(new string(submissions.Reverse().ToArray()), answered, trueCount);
    }

    [Theory]
    [InlineData("T")]
    [InlineData("--TTF")]
    public Task BooleanSummarySwapsCountsWhenAnswersAreComplemented(string submissions) =>
        CheckBooleanComplement(submissions);

    [Property(MaxTest = 30, EndSize = 12, Replay = "3255,3243")]
    public Task GeneratedBooleanSummariesSwapComplementedCounts(int[] responses)
    {
        const string answerKinds = "-TF";
        var submissions = new string(responses.Select(response => answerKinds[(int)((uint)response % 3)]).ToArray());
        return CheckBooleanComplement(submissions);
    }

    private static async Task CheckBooleanComplement(string submissions)
    {
        var trueCount = submissions.Count(answer => answer == 'T');
        var falseCount = submissions.Count(answer => answer == 'F');
        var complemented = new string(submissions.Select(answer => answer switch
        {
            'T' => 'F',
            'F' => 'T',
            _ => answer
        }).ToArray());

        await AssertBooleanSummary(submissions, trueCount + falseCount, trueCount);
        await AssertBooleanSummary(complemented, trueCount + falseCount, falseCount);
    }

    private static async Task AssertBooleanSummary(string submissions, int answered, int trueCount)
    {
        var fixture = FormFixture.Create();
        var manager = fixture.AddUser();
        fixture.AddWorkspaceMember(manager.Id, WorkspaceRole.Admin);
        var form = fixture.AddForm(FormStatus.Open);
        var question = fixture.AddQuestion(form, FormQuestionType.Boolean, isRequired: false);
        var otherQuestion = fixture.AddQuestion(form, FormQuestionType.Boolean, isRequired: true);

        foreach (var submission in submissions)
        {
            var respondent = fixture.AddUser();
            fixture.AddWorkspaceMember(respondent.Id, WorkspaceRole.Member);
            fixture.Current.UserIdValue = respondent.Id;
            var answers = new List<SubmitFormAnswerRequest> { new(otherQuestion.Id, AnswerText: "true") };
            switch (submission)
            {
                case 'T':
                    answers.Add(new(question.Id, AnswerText: "TRUE"));
                    break;
                case 'F':
                    answers.Add(new(question.Id, AnswerJson: "false"));
                    break;
            }

            var response = await fixture.Service.SubmitResponseAsync(form.Id, new SubmitFormResponseRequest(answers));
            Assert.True(response.IsSuccess);
        }

        fixture.Current.UserIdValue = manager.Id;
        var result = await fixture.Service.GetSummaryAsync(form.Id);
        Assert.True(result.IsSuccess);
        var summary = Assert.IsType<FormSummaryResponse>(result.Value);
        Assert.Equal(submissions.Length, summary.TotalResponses);
        var tally = Assert.Single(summary.QuestionSummaries, item => item.FormQuestionId == question.Id);
        Assert.Equal(answered, tally.AnsweredCount);
        Assert.NotNull(tally.Counts);
        Assert.Equal(2, tally.Counts.Count);
        Assert.Equal(trueCount, tally.Counts["true"]);
        Assert.Equal(answered - trueCount, tally.Counts["false"]);
    }
}
