using System.Globalization;
using Coglatas.Application.SurveyFeedback;
using FsCheck.Xunit;

namespace Coglatas.Tests.Aq;

public class FeedbackNumericStatisticsTests
{
    [Fact]
    public void RepeatingTwoDistinctResponsesKeepsTheirPopulationDeviation() =>
        RepeatingResponsesPreservesPopulationDeviationAndScalesFrequencies([], 0);

    [Property(MaxTest = 40, EndSize = 16, Replay = "3255,3261")]
    public void RepeatingResponsesPreservesPopulationDeviationAndScalesFrequencies(int[] values, int repeats)
    {
        // The two fixed values keep the spread nonzero even after shrinking.
        var responses = values.Select(value => (value % 31).ToString(CultureInfo.InvariantCulture))
            .Prepend("0")
            .Prepend("1")
            .Append("null")
            .ToArray();
        var copies = (int)((uint)repeats % 3) + 2;
        var repeated = Enumerable.Repeat(responses, copies).SelectMany(group => group).ToArray();

        var original = Summarize(responses);
        var replicated = Summarize(repeated);
        var originalStatistics = Assert.IsType<FeedbackNumericStatistics>(original.Statistics);
        var replicatedStatistics = Assert.IsType<FeedbackNumericStatistics>(replicated.Statistics);

        Assert.Equal(original.Denominator * copies, replicated.Denominator);
        Assert.Equal(original.Mean, replicated.Mean);
        Assert.Equal(originalStatistics.PopulationStandardDeviation, replicatedStatistics.PopulationStandardDeviation, 10);
        Assert.Equal(originalStatistics.Frequencies.Select(frequency => frequency with
        {
            Responses = frequency.Responses * copies
        }), replicatedStatistics.Frequencies);
    }

    [Fact]
    public void SmallestNonconstantPopulationUsesPopulationDenominator() =>
        PopulationDeviationMatchesPairwiseDifferences([]);

    [Property(MaxTest = 40, EndSize = 16, Replay = "3254,3479")]
    public void PopulationDeviationMatchesPairwiseDifferences(int[] generated)
    {
        var sample = generated.Select(value => value % 31).Prepend(0).Prepend(1).ToArray();
        var responses = sample.Select(value => value.ToString(CultureInfo.InvariantCulture))
            .Append("null")
            .Append("\"invalid\"")
            .ToArray();

        var expected = PairwisePopulationDeviation(sample);
        var summary = Summarize(responses);
        Assert.Equal(sample.Length, summary.Denominator);
        var statistics = Assert.IsType<FeedbackNumericStatistics>(summary.Statistics);
        Assert.Equal(expected, statistics.PopulationStandardDeviation, 10);
    }

    [Fact]
    public void NumericSummaryUsesValidValuesAndReportsTiedModes()
    {
        var question = Summarize("1", "1", "1", "1", "3", "5", "5", "5", "5", "null", "\"invalid\"");

        Assert.Equal(9, question.Denominator);
        Assert.Equal(3m, question.Mean);
        var statistics = Assert.IsType<FeedbackNumericStatistics>(question.Statistics);
        Assert.Equal("3", statistics.Median);
        Assert.Equal("1", statistics.LowerQuartile);
        Assert.Equal("5", statistics.UpperQuartile);
        Assert.Equal(Math.Sqrt(32d / 9), statistics.PopulationStandardDeviation, 12);
        Assert.Equal(["1", "5"], statistics.Modes);
        Assert.Equal([
            new FeedbackNumericFrequency("1", 4),
            new FeedbackNumericFrequency("3", 1),
            new FeedbackNumericFrequency("5", 4)
        ], statistics.Frequencies);
    }

    [Theory]
    [InlineData("0", "-1", "2.5")]
    [InlineData("-0.00", "-1.000", "2.500")]
    [InlineData("0e0", "-10e-1", "25e-1")]
    public void EquivalentJsonNumberEncodingsPreserveFeedbackFrequencyAndMode(string zero, string negative, string fraction)
    {
        var question = Summarize(zero, fraction, "-1", "0", "2.5", negative);

        Assert.Equal(6, question.Denominator);
        var statistics = Assert.IsType<FeedbackNumericStatistics>(question.Statistics);
        Assert.Equal("0.5", statistics.Mean);
        Assert.Equal(["-1", "0", "2.5"], statistics.Modes);
        Assert.Equal([
            new FeedbackNumericFrequency("-1", 2),
            new FeedbackNumericFrequency("0", 2),
            new FeedbackNumericFrequency("2.5", 2)
        ], statistics.Frequencies);
    }

    [Fact]
    public void QuartilesInterpolateAndAnEmptyNumericProjectionHasNoStatistics()
    {
        var statistics = Assert.IsType<FeedbackNumericStatistics>(Summarize("4", "2", "1", "3").Statistics);
        Assert.Equal("2.5", statistics.Median);
        Assert.Equal("1.75", statistics.LowerQuartile);
        Assert.Equal("3.25", statistics.UpperQuartile);

        var empty = Summarize("null", "\"invalid\"");
        Assert.Equal(0, empty.Denominator);
        Assert.Null(empty.Mean);
        Assert.Null(empty.Statistics);
    }

    [Theory]
    [InlineData("0,1,3,12,18,41")]
    [InlineData("-9,-9,-2,1,1,9,20")]
    [InlineData("-5,-5,-5,2,2,2")]
    public void NegationExchangesQuartileBoundsAndReversesTheMedian(string fixture)
    {
        var values = fixture.Split(',');
        var reflected = values.Reverse().Select(value =>
            (-decimal.Parse(value, CultureInfo.InvariantCulture)).ToString(CultureInfo.InvariantCulture)).ToArray();

        var original = Assert.IsType<FeedbackNumericStatistics>(Summarize(values).Statistics);
        var negated = Assert.IsType<FeedbackNumericStatistics>(Summarize(reflected).Statistics);
        var lower = decimal.Parse(original.LowerQuartile, CultureInfo.InvariantCulture);
        var median = decimal.Parse(original.Median, CultureInfo.InvariantCulture);
        var upper = decimal.Parse(original.UpperQuartile, CultureInfo.InvariantCulture);

        Assert.InRange(median, lower, upper);
        Assert.Equal(-upper, decimal.Parse(negated.LowerQuartile, CultureInfo.InvariantCulture));
        Assert.Equal(-median, decimal.Parse(negated.Median, CultureInfo.InvariantCulture));
        Assert.Equal(-lower, decimal.Parse(negated.UpperQuartile, CultureInfo.InvariantCulture));
    }

    [Theory]
    [InlineData(1)]
    [InlineData(4)]
    public void IdenticalValuesAtTheDecimalLimitKeepZeroDeviation(int count)
    {
        var question = Summarize(Enumerable.Repeat("79228162514264337593543950335", count).ToArray());
        var statistics = Assert.IsType<FeedbackNumericStatistics>(question.Statistics);
        Assert.Equal(count, question.Denominator);
        Assert.Equal(decimal.MaxValue, question.Mean);
        Assert.Equal("79228162514264337593543950335", statistics.Median);
        Assert.Equal("79228162514264337593543950335", statistics.LowerQuartile);
        Assert.Equal("79228162514264337593543950335", statistics.UpperQuartile);
        Assert.Equal(0d, statistics.PopulationStandardDeviation);
        Assert.Equal(new FeedbackNumericFrequency("79228162514264337593543950335", count), Assert.Single(statistics.Frequencies));
    }

    [Fact]
    public void OppositeDecimalExtremesDoNotOverflowThePopulationDeviation()
    {
        var question = Summarize("-79228162514264337593543950335", "79228162514264337593543950335");
        var statistics = Assert.IsType<FeedbackNumericStatistics>(question.Statistics);
        Assert.Equal(0m, question.Mean);
        Assert.Equal("0", statistics.Median);
        Assert.Equal((double)decimal.MaxValue, statistics.PopulationStandardDeviation);
    }

    [Fact]
    public void DecimalWireValuesRemainDistinctBeyondTheBrowserIntegerRange()
    {
        var statistics = Assert.IsType<FeedbackNumericStatistics>(
            Summarize("9007199254740992", "9007199254740993").Statistics);
        Assert.Equal("9007199254740992.5", statistics.Mean);
        Assert.Equal("9007199254740992.5", statistics.Median);
        Assert.Equal(["9007199254740992", "9007199254740993"], statistics.Modes);
        Assert.Equal(statistics.Modes, statistics.Frequencies.Select(item => item.Value));
    }

    [Fact]
    public void OppositeExtremesPreserveARepresentableFractionalMedian()
    {
        var statistics = Assert.IsType<FeedbackNumericStatistics>(
            Summarize("-79228162514264337593543950334", "79228162514264337593543950335").Statistics);
        Assert.Equal("0.5", statistics.Median);
        var negative = Assert.IsType<FeedbackNumericStatistics>(
            Summarize("-79228162514264337593543950335", "79228162514264337593543950334").Statistics);
        Assert.Equal("-0.5", negative.Median);
    }

    [Fact]
    public void MeanPreservesSmallResidualsAfterExtremeValuesCancel()
    {
        var statistics = Assert.IsType<FeedbackNumericStatistics>(Summarize(
            "-79228162514264337593543950335", "-79228162514264337593543950335", "1",
            "79228162514264337593543950335", "79228162514264337593543950335").Statistics);
        Assert.Equal("0.2", statistics.Mean);
    }

    [Theory]
    [InlineData("9")]
    [InlineData("7,7,7")]
    [InlineData("-7,0,0,11")]
    [InlineData("-11,-3,2,2,5,17")]
    public void PopulationDeviationMatchesPairwiseReferenceAcrossAffineTransforms(string fixture)
    {
        var values = fixture.Split(',').Select(value => int.Parse(value, CultureInfo.InvariantCulture)).ToArray();

        var expected = PairwisePopulationDeviation(values);
        var original = Summarize(Encode(values));
        var translated = Summarize(Encode(values.Reverse().Select(value => value + 100)));
        var reflectedAndScaled = Summarize(Encode(values.Select(value => -3 * value)));

        Assert.Equal(values.Length, original.Denominator);
        Assert.Equal(values.Length, translated.Denominator);
        Assert.Equal(values.Length, reflectedAndScaled.Denominator);
        var actual = Assert.IsType<FeedbackNumericStatistics>(original.Statistics).PopulationStandardDeviation;
        Assert.Equal(expected, actual, 10);
        Assert.Equal(actual, Assert.IsType<FeedbackNumericStatistics>(translated.Statistics).PopulationStandardDeviation, 10);
        Assert.Equal(3 * actual, Assert.IsType<FeedbackNumericStatistics>(reflectedAndScaled.Statistics).PopulationStandardDeviation, 10);

        static string[] Encode(IEnumerable<int> samples) =>
            samples.Select(sample => sample.ToString(CultureInfo.InvariantCulture)).ToArray();
    }

    private static double PairwisePopulationDeviation(int[] values)
    {
        // The sum of squared differences over unordered pairs is n² times
        // the population variance. The reference never computes a mean.
        long squaredDifferences = 0;
        for (var left = 0; left < values.Length; left++)
        {
            for (var right = left + 1; right < values.Length; right++)
            {
                var difference = (long)values[left] - values[right];
                squaredDifferences += difference * difference;
            }
        }
        return Math.Sqrt(squaredDifferences) / values.Length;
    }

    private static FeedbackQuestionSummary Summarize(params string[] values) =>
        Assert.Single(SurveyFeedbackAggregation.Summarize(new FeedbackSummaryInput(values.Length,
            values.Select(value => new FeedbackValueSnapshot(Guid.NewGuid(), "rating", "Number", "original", value, false))
                .ToArray())).Questions);
}
