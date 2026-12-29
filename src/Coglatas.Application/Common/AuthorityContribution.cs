namespace Coglatas.Application.Common;

// Command-local evidence. The adapter validates scope and revision semantics.
// Never serialize a contribution to clients or use a revision as a durable ID.
public readonly record struct AuthorityContribution<TOrigin>(
    Guid TenantId, Guid SubjectId, TOrigin Origin, string Capability, string Revision,
    DateTimeOffset? StartsAtUtc, DateTimeOffset? ExpiresAtUtc)
    where TOrigin : struct
{
    public bool ActiveAt(DateTimeOffset instantUtc) =>
        TenantId != Guid.Empty && SubjectId != Guid.Empty &&
        !string.IsNullOrWhiteSpace(Capability) && !string.IsNullOrWhiteSpace(Revision) &&
        (StartsAtUtc is null || StartsAtUtc <= instantUtc) &&
        (ExpiresAtUtc is null || instantUtc < ExpiresAtUtc);

    public override string ToString() => nameof(AuthorityContribution<TOrigin>);
}
