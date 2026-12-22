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

    [Property(MaxTest = 60, EndSize = 16, Replay = "3255,3239")]
    public async Task GeneratedBooleanSummariesMatchReferenceAndComplement(int[] values)
    {
        const string submissionKinds = "TF-";
        var submissions = new string(values.Select(value => submissionKinds[(int)((uint)value % (uint)submissionKinds.Length)]).ToArray());
        var answered = submissions.Count(value => value != '-');
        var trueCount = submissions.Count(value => value == 'T');
        var complemented = new string(submissions.Select(value => value switch
        {
            'T' => 'F',
            'F' => 'T',
            _ => value
        }).ToArray());

        await AssertBooleanSummary(submissions, answered, trueCount);
        await AssertBooleanSummary(complemented, answered, answered - trueCount);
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
