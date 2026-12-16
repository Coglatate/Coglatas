using System.Security.Cryptography;
using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.MembershipAdmission;
using Coglatas.Domain.Entities;

namespace Coglatas.Application.Auth;

public sealed class SharedRegistrationRequest(string token, string displayName, string email, string password)
{
    public string Token { get; } = token;
    public string DisplayName { get; } = displayName;
    public string Email { get; } = email;
    public string Password { get; } = password;
}

public sealed record SharedRegistrationPreview(Guid WorkspaceId, string WorkspaceName, DateTimeOffset ExpiresAtUtc,
    bool EnableOwnSurveyAuthoring);

public interface ISharedRegistrationService
{
    Task<SharedRegistrationPreview?> PreviewSharedLinkAsync(string token, CancellationToken cancellationToken = default);
    Task<Result<Guid>> JoinBySharedLinkAsync(string token, CancellationToken cancellationToken = default);
    Task<Result<LoginResponse>> RegisterBySharedLinkAsync(SharedRegistrationRequest request,
        CancellationToken cancellationToken = default);
}

/// <summary>
/// Mutation reads use the same transaction and context as the unit of work.
/// The registration read locks the tenant-scoped link and active parent scope through commit.
/// The management read locks only an exactly scoped link; the manager check locks current
/// account/session/Tenant/Workspace authority, never a client role or verified-email claim.
/// Implementations fail closed when transactional scope is unavailable.
/// </summary>
public interface ISharedRegistrationLinkRepository
{
    Task<Result<T>> ExecuteAsync<T>(Func<CancellationToken, Task<Result<T>>> operation, CancellationToken cancellationToken);
    Task<IReadOnlyList<SharedRegistrationLinkMetadata>> ListMetadataAsync(Guid tenantId, Guid workspaceId,
        int skip, int take, CancellationToken cancellationToken);
    Task<SharedRegistrationPreview?> FindPreviewAsync(string tokenHash, CancellationToken cancellationToken);
    Task<SharedRegistrationLink?> FindRegistrationLinkForUpdateAsync(string tokenHash, CancellationToken cancellationToken);
    Task<SharedRegistrationLink?> FindManagedLinkForUpdateAsync(Guid tenantId, Guid workspaceId, Guid linkId,
        CancellationToken cancellationToken);
    Task<bool> LockCurrentParticipantAsync(Guid userId, Guid sessionId, CancellationToken cancellationToken);
    Task<bool> LockCurrentManagerAsync(WorkspaceAdmissionActor actor, Guid workspaceId, CancellationToken cancellationToken);
    Task AddAsync(SharedRegistrationLink link, CancellationToken cancellationToken);
}

public sealed class SharedRegistrationCredentials(ITokenHasher tokenHasher)
{
    private const string HashContext = "shared-registration:v1:";

    public string NewToken() => Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32));

    public string? HashForLookup(string? token) =>
        token is { Length: 64 } && token.All(character => character is >= '0' and <= '9' or >= 'a' and <= 'f')
            ? tokenHasher.HashToken(HashContext + token) : null;
}

public sealed record SharedRegistrationLinkMetadata(Guid LinkId, Guid WorkspaceId, int RegistrationLimit,
    int RegistrationCount, DateTimeOffset IssuedAtUtc, DateTimeOffset ExpiresAtUtc, DateTimeOffset? RevokedAtUtc,
    long VersionNo, bool EnableOwnSurveyAuthoring = false)
{
    internal static SharedRegistrationLinkMetadata FromLink(SharedRegistrationLink link) =>
        new(link.Id, link.WorkspaceId, link.RegistrationLimit, link.RegistrationCount,
            link.IssuedAtUtc, link.ExpiresAtUtc, link.RevokedAtUtc, link.VersionNo, link.EnableOwnSurveyAuthoring);
}

/// <summary>Raw token is returned by successful issuance only; metadata reads never contain it.</summary>
public sealed class SharedRegistrationLinkIssued(SharedRegistrationLinkMetadata link, string token)
{
    public SharedRegistrationLinkMetadata Link { get; } = link;
    public string Token { get; } = token;
}

public sealed record SharedRegistrationLinkPage(IReadOnlyList<SharedRegistrationLinkMetadata> Items, bool HasMore);

public sealed class SharedRegistrationLinkManager(
    ISharedRegistrationLinkRepository links, IUnitOfWork unitOfWork, ICurrentUser currentUser,
    ICurrentTenant currentTenant, IClock clock, ITokenHasher tokenHasher, IAuditLogger auditLogger)
{
    private const string Unavailable = "Registration link is unavailable.";
    private readonly SharedRegistrationCredentials _credentials = new(tokenHasher);

    public Task<Result<SharedRegistrationLinkPage>> ListAsync(Guid workspaceId, int page = 1, int pageSize = 25,
        CancellationToken cancellationToken = default)
    {
        var actor = WorkspaceAdmissionActor.Capture(currentUser, currentTenant);
        if (actor is null || workspaceId == Guid.Empty || page is < 1 or > 10000 || pageSize is < 1 or > 50)
            return Task.FromResult(Result<SharedRegistrationLinkPage>.Failure(Unavailable));

        return links.ExecuteAsync(async ct =>
        {
            if (!await links.LockCurrentManagerAsync(actor, workspaceId, ct) || !IsCurrent(actor))
                return Result<SharedRegistrationLinkPage>.Failure(Unavailable);

            var rows = await links.ListMetadataAsync(actor.TenantId, workspaceId,
                (page - 1) * pageSize, pageSize + 1, ct);
            return Result<SharedRegistrationLinkPage>.Success(new SharedRegistrationLinkPage(
                rows.Take(pageSize).ToArray(), rows.Count > pageSize));
        }, cancellationToken);
    }

    public Task<Result<SharedRegistrationLinkIssued>> IssueAsync(Guid workspaceId, int registrationLimit,
        int validForDays, CancellationToken cancellationToken = default) =>
        IssueAsync(workspaceId, registrationLimit, validForDays, false, cancellationToken);

    public Task<Result<SharedRegistrationLinkIssued>> IssueAsync(Guid workspaceId, int registrationLimit,
        int validForDays, bool enableOwnSurveyAuthoring, CancellationToken cancellationToken = default)
    {
        var actor = WorkspaceAdmissionActor.Capture(currentUser, currentTenant);
        if (actor is null || workspaceId == Guid.Empty ||
            !SharedRegistrationLink.AreValidSettings(registrationLimit, validForDays))
            return Task.FromResult(Result<SharedRegistrationLinkIssued>.Failure(Unavailable));

        return links.ExecuteAsync(async ct =>
        {
            if (!await links.LockCurrentManagerAsync(actor, workspaceId, ct) || !IsCurrent(actor))
                return Result<SharedRegistrationLinkIssued>.Failure(Unavailable);

            var token = _credentials.NewToken();
            var hash = _credentials.HashForLookup(token);
            var link = hash is null ? null : SharedRegistrationLink.Create(actor.TenantId, workspaceId,
                actor.UserId, hash, registrationLimit, validForDays, clock.UtcNow, enableOwnSurveyAuthoring);
            if (link is null) return Result<SharedRegistrationLinkIssued>.Failure(Unavailable);

            await links.AddAsync(link, ct);
            await AuditAsync(actor, link, "SharedRegistrationLinkIssued", ct);
            await unitOfWork.SaveChangesAsync(ct);
            return Result<SharedRegistrationLinkIssued>.Success(new SharedRegistrationLinkIssued(
                SharedRegistrationLinkMetadata.FromLink(link), token));
        }, cancellationToken);
    }

    public Task<Result<SharedRegistrationLinkMetadata>> ChangeSettingsAsync(Guid workspaceId, Guid linkId,
        long expectedVersionNo, int registrationLimit, int validForDays, CancellationToken cancellationToken = default) =>
        ChangeSettingsAsync(workspaceId, linkId, expectedVersionNo, registrationLimit, validForDays, null, cancellationToken);

    public Task<Result<SharedRegistrationLinkMetadata>> ChangeSettingsAsync(Guid workspaceId, Guid linkId,
        long expectedVersionNo, int registrationLimit, int validForDays, bool? enableOwnSurveyAuthoring,
        CancellationToken cancellationToken = default)
    {
        if (!SharedRegistrationLink.AreValidSettings(registrationLimit, validForDays))
            return Task.FromResult(Result<SharedRegistrationLinkMetadata>.Failure(Unavailable));

        return MutateAsync(workspaceId, linkId, "SharedRegistrationLinkSettingsChanged",
            link => link.TryChangeSettings(expectedVersionNo, registrationLimit, validForDays, clock.UtcNow, enableOwnSurveyAuthoring),
            cancellationToken);
    }

    public Task<Result<SharedRegistrationLinkMetadata>> RevokeAsync(Guid workspaceId, Guid linkId,
        long expectedVersionNo, CancellationToken cancellationToken = default) =>
        MutateAsync(workspaceId, linkId, "SharedRegistrationLinkRevoked",
            link => link.TryRevoke(expectedVersionNo, clock.UtcNow), cancellationToken);

    private Task<Result<SharedRegistrationLinkMetadata>> MutateAsync(Guid workspaceId, Guid linkId,
        string action, Func<SharedRegistrationLink, bool> apply, CancellationToken cancellationToken)
    {
        var actor = WorkspaceAdmissionActor.Capture(currentUser, currentTenant);
        if (actor is null || workspaceId == Guid.Empty || linkId == Guid.Empty)
            return Task.FromResult(Result<SharedRegistrationLinkMetadata>.Failure(Unavailable));

        return links.ExecuteAsync(async ct =>
        {
            var link = await links.FindManagedLinkForUpdateAsync(actor.TenantId, workspaceId, linkId, ct);
            if (link is null || link.TenantId != actor.TenantId || link.WorkspaceId != workspaceId || link.Id != linkId ||
                !await links.LockCurrentManagerAsync(actor, workspaceId, ct) || !IsCurrent(actor) || !apply(link))
                return Result<SharedRegistrationLinkMetadata>.Failure(Unavailable);

            await AuditAsync(actor, link, action, ct);
            await unitOfWork.SaveChangesAsync(ct);
            return Result<SharedRegistrationLinkMetadata>.Success(SharedRegistrationLinkMetadata.FromLink(link));
        }, cancellationToken);
    }

    private bool IsCurrent(WorkspaceAdmissionActor actor) =>
        WorkspaceAdmissionActor.Capture(currentUser, currentTenant) == actor;

    private Task AuditAsync(WorkspaceAdmissionActor actor, SharedRegistrationLink link, string action,
        CancellationToken cancellationToken) =>
        auditLogger.LogAsync(new AuditLogEntry(actor.UserId, action, "SharedRegistrationLink", link.Id,
            "Shared registration link changed.", WorkspaceId: link.WorkspaceId, TenantId: link.TenantId,
            Metadata: new Dictionary<string, object?>
            {
                ["registrationLimit"] = link.RegistrationLimit,
                ["registrationCount"] = link.RegistrationCount,
                ["enableOwnSurveyAuthoring"] = link.EnableOwnSurveyAuthoring,
                ["versionNo"] = link.VersionNo
            }), cancellationToken);
}
