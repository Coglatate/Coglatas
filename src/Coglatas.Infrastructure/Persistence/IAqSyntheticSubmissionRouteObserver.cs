namespace Coglatas.Infrastructure.Persistence;

/// <summary>
/// Optional Test diagnostics at the actual admission route. Never an authority
/// provider or a success/receipt count. No request identities are accepted.
/// </summary>
public interface IAqSyntheticSubmissionRouteObserver
{
    void RecordDirectAdmission();
    void RecordQueueAcquisition();
}
