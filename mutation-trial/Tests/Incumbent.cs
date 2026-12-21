using Xunit;
using Coglatas.Application.SurveyFeedback;
public sealed class IncumbentAggregationTests
{
    [Fact]
    public void FeedbackAggregationUsesEligibleValuesAndOmitsIncompatibleQuestionVariants()
    {
        var result = SurveyFeedbackAggregation.Summarize(new FeedbackSummaryInput(3,
        [
            Value("score", "Number", "scale-v1", "2"),
            Value("score", "Number", "scale-v1", "4"),
            Value("comment", "Text", "comment-v1", "\"Text\"") with { Label = "Visible label" },
            Value("comment", "Text", "comment-v1", "true") with { IsHidden = true, Label = "Hidden label" },
            Value("color", "SingleChoice", "choices-v1", "\"green\""),
            Value("color", "SingleChoice", "choices-v1", "\"blue\""),
            Value("changed", "Number", "old-meaning", "10"),
            Value("changed", "Number", "new-meaning", "100")
        ]));

        Assert.Equal(3, result.Responses);
        var score = Assert.Single(result.Questions, row => row.FieldKey == "score");
        Assert.Equal(2, score.Denominator);
        Assert.Equal(3m, score.Mean);
        Assert.Null(score.Labels);
        var comment = Assert.Single(result.Questions, row => row.FieldKey == "comment");
        Assert.Equal(2, comment.Denominator);
        Assert.Equal(["Visible label"], comment.Labels);
        Assert.Null(comment.Distribution);
        var color = Assert.Single(result.Questions, row => row.FieldKey == "color");
        Assert.Equal(2, color.Denominator);
        Assert.Equal([new FeedbackOptionCount("blue", 1), new FeedbackOptionCount("green", 1)], color.Distribution);
        Assert.DoesNotContain(result.Questions, row => row.FieldKey == "changed");
    }

    [Fact]
    public void AggregationKeepsNullAnswersOutOfTheQuestionDenominator()
    {
        var result = SurveyFeedbackAggregation.Summarize(new FeedbackSummaryInput(3,
        [
            Value("color", "SingleChoice", "choices-v1", "null"),
            Value("color", "SingleChoice", "choices-v1", "\"blue\""),
            Value("color", "SingleChoice", "choices-v1", "\"blue\"")
        ]));

        Assert.Equal(3, result.Responses);
        var question = Assert.Single(result.Questions);
        Assert.Equal(2, question.Denominator);
        Assert.Equal([new FeedbackOptionCount("blue", 2)], question.Distribution);
    }

    [Fact]
    public void AggregationCountsMultipleChoicesAndLeavesAnUnansweredNumericQuestionEmpty()
    {
        var result = SurveyFeedbackAggregation.Summarize(new FeedbackSummaryInput(2,
        [
            Value("color", "MultipleChoice", "choices-v1", """["blue","green"]"""),
            Value("color", "MultipleChoice", "choices-v1", """["blue"]"""),
            Value("score", "Number", "scale-v1", "null")
        ]));

        var color = Assert.Single(result.Questions, row => row.FieldKey == "color");
        Assert.Equal(2, color.Denominator);
        Assert.Equal([new FeedbackOptionCount("blue", 2), new FeedbackOptionCount("green", 1)], color.Distribution);
        var score = Assert.Single(result.Questions, row => row.FieldKey == "score");
        Assert.Equal(0, score.Denominator);
        Assert.Null(score.Mean);
        Assert.Null(score.Statistics);
    }

    private static FeedbackValueSnapshot Value(string fieldKey, string fieldType, string compatibility, string json) =>
        new(Guid.NewGuid(), fieldKey, fieldType, compatibility, json, false);


}
