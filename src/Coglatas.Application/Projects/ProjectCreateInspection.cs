using System.Collections.Immutable;
using Coglatas.Application.Tenancy;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Projects;

// Internal Application contract only. No production reader, route or DI registration.
// The action is fixed to Project creation. A session ID is never an inquiry parameter.
public sealed record ProjectCreateInquiry(
    Guid TenantId, Guid SubjectId, Guid WorkspaceId, Guid? GroupId, ProjectVisibility Visibility);

public interface IProjectCreateInspectionReader
{
    // Independently admit the authenticated inspector, target and disclosure in the same
    // snapshot as the returned facts. Null masks both absence and failed admission.
    Task<ProjectCreateAuthority?> ReadAdmittedAsync(ProjectCreateInquiry inquiry, CancellationToken cancellationToken);
}

public enum ProjectInspectionOutcome { Unavailable, Denied, Eligible }
public enum ProjectInspectionReason { Undisclosed, CreationRequired, VisibilityRequired, CurrentAuthority }

public sealed record ProjectCreateExplanation(
    ProjectInspectionOutcome Outcome, ProjectInspectionReason Reason, DateTimeOffset? ObservedAtUtc,
    ImmutableArray<ProjectCreateSourceKind> Creation, ImmutableArray<ProjectCreateSourceKind> Visibility)
{
    // No claim about a subject's browser, future transaction, history or alternate operations.
    public bool IsComplete => false;
}

public sealed class ProjectCreateInspection(IProjectCreateInspectionReader reader)
{
    private static readonly ProjectCreateExplanation Hidden = new(
        ProjectInspectionOutcome.Unavailable, ProjectInspectionReason.Undisclosed, null, [], []);

    public async Task<ProjectCreateExplanation> InspectAsync(
        ProjectCreateInquiry inquiry, CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (inquiry.TenantId == Guid.Empty || inquiry.SubjectId == Guid.Empty ||
            inquiry.WorkspaceId == Guid.Empty || inquiry.GroupId == Guid.Empty || !Enum.IsDefined(inquiry.Visibility))
            return Hidden;

        var facts = await reader.ReadAdmittedAsync(inquiry, cancellationToken);
        cancellationToken.ThrowIfCancellationRequested();
        if (facts is null || facts.Scope.TenantId != inquiry.TenantId || facts.Scope.ActorId != inquiry.SubjectId ||
            facts.Scope.WorkspaceId != inquiry.WorkspaceId || facts.Scope.GroupId != inquiry.GroupId)
            return Hidden;

        var denial = facts.CheckAgainst(facts, inquiry.Visibility);
        if (denial is not null)
        {
            if (denial.Code != "CapabilityDenied") return Hidden;
            return new(ProjectInspectionOutcome.Denied,
                denial.Target == "body.visibility" ? ProjectInspectionReason.VisibilityRequired :
                    ProjectInspectionReason.CreationRequired, facts.ObservedAtUtc, [], []);
        }

        ImmutableArray<ProjectCreateSourceKind> Kinds(string key) =>
            [.. facts.Contributions().Where(c => c.Capability == key && c.ActiveAt(facts.ObservedAtUtc))
                .Select(c => c.Origin.Kind).Distinct().Order()];

        return new(ProjectInspectionOutcome.Eligible, ProjectInspectionReason.CurrentAuthority,
            facts.ObservedAtUtc, Kinds(CapabilityKeys.ProjectCreate),
            inquiry.Visibility == ProjectVisibility.MembersOnly ? [] : Kinds(CapabilityKeys.ProjectVisibilityManage));
    }
}
