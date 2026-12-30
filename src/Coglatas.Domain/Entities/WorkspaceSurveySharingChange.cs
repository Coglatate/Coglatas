namespace Coglatas.Domain.Entities;

public readonly record struct WorkspaceSurveySharingChange(
    Guid ActorId, long ExpectedRevision, bool ShareWithTeachers, bool ShareWithAdministrators);
