using Coglatas.Application.SurveyFeedback.Csv;

namespace Coglatas.Web.SurveyFeedback;

/// <summary>
/// Observes only request-bound attempt receipts after the runner has completed
/// its final authority check. No source identity or delivery authority is provided.
/// </summary>
public interface IFeedbackExportRequestObservations
{
    void RecordAttempt(FeedbackExportAttemptOutcome outcome);
    void RecordWorkPage(FeedbackExportWorkPageResult result);
}

/// <summary>
/// Opt-in bridge to the host-owned aggregate meter. No listener or endpoint
/// is registered by this adapter.
/// </summary>
public sealed class FeedbackExportRequestObservations(FeedbackExportOperationalMetrics metrics)
    : IFeedbackExportRequestObservations
{
    public void RecordAttempt(FeedbackExportAttemptOutcome outcome) => metrics.RecordAttempt(outcome);

    public void RecordWorkPage(FeedbackExportWorkPageResult result) => metrics.RecordWorkPage(result);
}
