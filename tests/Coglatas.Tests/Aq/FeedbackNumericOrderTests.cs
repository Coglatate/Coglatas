using System.Globalization;
using Coglatas.Application.SurveyFeedback;
using FsCheck.Xunit;

namespace Coglatas.Tests.Aq;

public class FeedbackNumericOrderTests
{
    [Property(MaxTest = 40, EndSize = 16, Replay = "3255,3461")]
    public void ReversingResponseOrderPreservesNumericSummary(int[] values)
    {
        // Distinct anchors and a duplicate preserve a meaningful check after shrinking.
        var responses = new[] { "8", "-3", "-3", "2" }
            .Concat(values.Select(value => (value % 101).ToString(CultureInfo.InvariantCulture)))
            .Append("null")
            .ToArray();

        var original = Summarize(responses);
        Array.Reverse(responses);
        var reversed = Summarize(responses);

        Assert.Equal(original.Denominator, reversed.Denominator);
        Assert.Equal(original.Mean, reversed.Mean);
        var expected = Assert.IsType<FeedbackNumericStatistics>(original.Statistics);
        var actual = Assert.IsType<FeedbackNumericStatistics>(reversed.Statistics);
        Assert.Equal(expected.Median, actual.Median);
        Assert.Equal(expected.LowerQuartile, actual.LowerQuartile);
        Assert.Equal(expected.UpperQuartile, actual.UpperQuartile);
        Assert.Equal(expected.PopulationStandardDeviation, actual.PopulationStandardDeviation, 10);
        Assert.Equal(expected.Modes, actual.Modes);
        Assert.Equal(expected.Frequencies, actual.Frequencies);
    }

    private static FeedbackQuestionSummary Summarize(string[] values) =>
        Assert.Single(SurveyFeedbackAggregation.Summarize(new FeedbackSummaryInput(values.Length,
            values.Select(value => new FeedbackValueSnapshot(Guid.NewGuid(), "rating", "Number", "original", value, false))
                .ToArray())).Questions);
}
