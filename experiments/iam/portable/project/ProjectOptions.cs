using Coglatas.Application.Projects;
using Coglatas.Domain.Enums;
using Portable;

sealed record Create(Guid Workspace, Guid? Group, ProjectVisibility Visibility);

// Stop before a decision when authentication or lifecycle validation fails.
enum Precondition { AuthenticationRequired, InvalidStateTransition }

sealed class Blocked(Precondition reason) : Exception
{
    public Precondition Reason { get; } = reason;
}

sealed class ProjectOptions(ICanonicalProjectCreateService service) : IPolicy<Create>
{
    public async Task<Decision> EvaluateAsync(Create request, CancellationToken cancellation)
    {
        if (request.Workspace == Guid.Empty || request.Group == Guid.Empty || !Enum.IsDefined(request.Visibility))
            throw new ArgumentException("Invalid create preview", nameof(request));
        var result = await service.GetCreateOptionsAsync(request.Workspace, cancellation);
        if (!result.IsSuccess)
            return result.ErrorDetail?.Code switch
            {
                "AuthenticationRequired" => throw new Blocked(Precondition.AuthenticationRequired),
                "InvalidStateTransition" => throw new Blocked(Precondition.InvalidStateTransition),
                "NotFound" => new Decision.Denied(Denial.Hidden, new()),
                "TenantMembershipRequired" => new Decision.Denied(Denial.MembershipUnavailable, new()),
                "CapabilityDenied" => new Decision.Denied(Denial.Forbidden, new()),
                "DependencyUnavailable" => new Decision.Indeterminate(Interruption.Dependency),
                _ => new Decision.Indeterminate(Interruption.EvaluationUnavailable)
            };

        if (result.Value is not { } value || value.WorkspaceId != request.Workspace)
            return new Decision.Indeterminate(Interruption.EvaluationUnavailable);

        var inScope = request.Group is Guid group
            ? value.Groups.Any(candidate => candidate.Id == group)
            : value.CanCreateUngrouped;
        return inScope && value.AllowedVisibilities.Contains(request.Visibility)
            ? new Decision.Allowed(new())
            : new Decision.Denied(Denial.Forbidden, new());
    }
}
