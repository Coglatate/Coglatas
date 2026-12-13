using Coglatas.Domain.Entities;

namespace Coglatas.Application.SurveyFeedback.Csv;

/// <summary>Stages a new durable request and its audit inside the owning create transaction.</summary>
public interface IFeedbackExportEnrollment
{
    const string AuditAction = "SurveyFeedbackStoredExportRequested";

    Task StageAsync(SurveyFeedbackExportRequest request, PresentationFeedbackScope scope, CancellationToken token);
}
