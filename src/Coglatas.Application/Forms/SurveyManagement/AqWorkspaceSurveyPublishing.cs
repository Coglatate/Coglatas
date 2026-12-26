using Coglatas.Application.Common;
using Coglatas.Application.Forms.PublicSurveys;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using System.Text.Json.Serialization;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed record AqWorkspaceSurveyPublication(
    Guid? FormVersionId, long VersionNo, bool ReceptionOpen, bool HasActivePublicCode,
    DateTimeOffset? ReceptionOpensAtUtc = null, DateTimeOffset? ReceptionClosesAtUtc = null, string? ReceptionReason = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] Guid? HeaderImageRef = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool RequiresConfirmation = false);
public sealed record AqWorkspaceSurveyPublishRequest(Guid FormVersionId, long? ExpectedVersionNo, string? HeaderReviewDigest = null);
public sealed record AqWorkspaceSurveyReceptionWindow(DateTimeOffset? OpensAtUtc, DateTimeOffset? ClosesAtUtc);
public sealed record AqWorkspaceSurveyReceptionRequest(bool? ReceptionOpen, long ExpectedVersionNo,
    AqWorkspaceSurveyReceptionWindow? Window = null, bool? RequiresConfirmation = null);

public sealed partial class AqSurveyManagementService
{
    public async Task<Result<AqWorkspaceSurveyPublication>> GetWorkspacePublicationAsync(Guid formId, CancellationToken token)
    {
        var owner = await RequireWorkspacePublicationAuthorityAsync(formId, token, allowOwnAuthor: true);
        if (!owner.IsSuccess)
            return Failure<AqWorkspaceSurveyPublication>(owner.ErrorDetail!);

        var publication = await FindWorkspacePublicationAsync(formId, token);
        return Success(publication is null
            ? new AqWorkspaceSurveyPublication(null, 0, false, false)
            : await ToWorkspacePublicationAsync(publication, token));
    }

    public Task<Result<AqWorkspaceSurveyPublication>> PublishWorkspaceSurveyAsync(
        Guid formId, AqWorkspaceSurveyPublishRequest request, CancellationToken cancellationToken) =>
        store.WriteAsync(async token =>
        {
            // Header approval still requires the separate management authority.
            var owner = await RequireWorkspacePublicationAuthorityAsync(formId, token,
                allowOwnAuthor: request.HeaderReviewDigest is null);
            if (!owner.IsSuccess)
                return Failure<AqWorkspaceSurveyPublication>(owner.ErrorDetail!);
            if (owner.Value.Form.CreatedByUserId != currentUser.UserId)
                return NotFound<AqWorkspaceSurveyPublication>();

            if (request.FormVersionId == Guid.Empty || request.ExpectedVersionNo is not { } expectedVersionNo || expectedVersionNo < 0)
                return Invalid<AqWorkspaceSurveyPublication>("Supply a reviewed question version and a valid publication revision.");

            var publication = await FindWorkspacePublicationAsync(formId, token);
            if (expectedVersionNo != (publication?.VersionNo ?? 0))
                return Failure<AqWorkspaceSurveyPublication>(new("RowVersionConflict", "Reload the current publication before updating it."));

            var version = await store.FindAsync<FormVersion>(
                item => item.Id == request.FormVersionId && item.FormDefinitionId == formId, token);
            if (version is null)
                return NotFound<AqWorkspaceSurveyPublication>();

            var (workspace, form) = owner.Value;
            PreparedHeader? prepared = null;
            if (request.HeaderReviewDigest is { } headerReview)
            {
                var digest = headerReviews.Unprotect(headerReview, clock.UtcNow);
                if (digest is null)
                    return Conflict<AqWorkspaceSurveyPublication>("Review the current header representation before publishing it.");
                prepared = await PrepareWorkspaceHeaderAsync(workspace, form, version, publication, token);
                if (prepared?.ReviewDigest != digest)
                    return Conflict<AqWorkspaceSurveyPublication>("Review the current header representation before publishing it.");
            }

            if (publication is not null && await FindWorkspaceHeaderAsync(publication.Id, token) is { } previous)
            {
                previous.Revoke(clock.UtcNow);
                await store.FlushAsync(token);
            }

            if (publication is null)
            {
                publication = WorkspaceSurveyPublication.Publish(workspace, form, version);
                store.Add(publication);
            }
            else
            {
                publication.SelectVersion(expectedVersionNo, form, version);
            }

            Guid? headerImageRef = null;
            if (prepared is not null)
            {
                var header = SurveyPublishedHeader.Approve(publication, workspace, prepared.Asset, prepared.SourceVersionId,
                    prepared.SourceSharingVersion, prepared.SourceClassification, prepared.Content, currentUser.UserId!.Value,
                    clock.UtcNow);
                store.Add(header);
                headerImageRef = header.Id;
                await AuditAsync(currentUser.UserId!.Value, "aq.workspace.header.approve", formId, token,
                    new Dictionary<string, object?>
                    {
                        ["headerRef"] = header.Id, ["formVersionId"] = version.Id, ["publicationRevision"] = publication.VersionNo,
                        ["representationDigest"] = header.RepresentationSha256
                    });
            }

            await AuditAsync(currentUser.UserId!.Value, WorkspacePublicationAction, formId, token,
                new Dictionary<string, object?>
                {
                    ["formVersionId"] = version.Id,
                    ["versionNo"] = publication.VersionNo,
                    ["questionVersionNo"] = version.Number,
                });
            return Success(await ToWorkspacePublicationAsync(publication, token, readHeader: false, headerImageRef));
        }, cancellationToken);

    public Task<Result<AqWorkspaceSurveyPublication>> SetWorkspaceSurveyReceptionAsync(
        Guid formId, AqWorkspaceSurveyReceptionRequest request, CancellationToken cancellationToken) =>
        store.WriteAsync(async token =>
        {
            var owner = await RequireWorkspacePublicationAuthorityAsync(formId, token, allowOwnAuthor: true);
            if (!owner.IsSuccess)
                return Failure<AqWorkspaceSurveyPublication>(owner.ErrorDetail!);
            var requestedChanges = (request.ReceptionOpen.HasValue ? 1 : 0) + (request.Window is not null ? 1 : 0) +
                (request.RequiresConfirmation.HasValue ? 1 : 0);
            if (requestedChanges != 1 || request.Window is { } window && window.OpensAtUtc >= window.ClosesAtUtc)
                return Invalid<AqWorkspaceSurveyPublication>("Supply one reception state, valid window, or submission review setting.");

            var publication = await FindWorkspacePublicationAsync(formId, token);
            if (publication is null)
                return NotFound<AqWorkspaceSurveyPublication>();

            var stale = CheckVersion<AqWorkspaceSurveyPublication>(publication.VersionNo, request.ExpectedVersionNo);
            if (stale is not null)
                return stale;

            string action;
            if (request.Window is { } schedule)
            {
                publication.SetReceptionWindow(request.ExpectedVersionNo, schedule.OpensAtUtc, schedule.ClosesAtUtc);
                action = WorkspaceReceptionWindowAction;
            }
            else if (request.RequiresConfirmation is { } requiresConfirmation)
            {
                publication.SetSubmissionReview(request.ExpectedVersionNo, requiresConfirmation);
                action = WorkspaceSubmissionReviewAction;
            }
            else
            {
                publication.SetReception(request.ExpectedVersionNo, request.ReceptionOpen!.Value);
                action = WorkspaceReceptionAction;
            }
            await AuditAsync(currentUser.UserId!.Value, action, formId, token,
                new Dictionary<string, object?>
                {
                    ["receptionOpen"] = publication.IsReceptionOpen,
                    ["versionNo"] = publication.VersionNo,
                    ["opensAtUtc"] = publication.ReceptionOpensAtUtc,
                    ["closesAtUtc"] = publication.ReceptionClosesAtUtc,
                    ["requiresConfirmation"] = publication.RequiresConfirmation,
                });
            return Success(await ToWorkspacePublicationAsync(publication, token));
        }, cancellationToken);

    public Task<Result<AqChangedCode>> RotateWorkspaceSurveyCodeAsync(
        Guid formId, AqChangeCodeRequest request, CancellationToken cancellationToken) =>
        store.WriteAsync(async token =>
        {
            var owner = await RequireWorkspacePublicationAuthorityAsync(formId, token, allowOwnAuthor: true);
            if (!owner.IsSuccess)
                return Failure<AqChangedCode>(owner.ErrorDetail!);

            var publication = await FindWorkspacePublicationAsync(formId, token);
            if (publication is null)
                return NotFound<AqChangedCode>();
            var stale = CheckVersion<AqChangedCode>(publication.VersionNo, request.ExpectedVersionNo);
            if (stale is not null)
                return stale;

            var current = await FindWorkspaceCodeAsync(publication.Id, token);
            await RevokeBeforeReplacementAsync(current, token);
            publication.AdvancePublicEntryVersion(request.ExpectedVersionNo);
            var code = NewOpaqueToken();
            store.Add(SurveyPublicCode.ForWorkspaceSurvey(publication, AqPublicSurveyService.Hash(code), codec.ProtectEntry(code)));
            await AuditAsync(currentUser.UserId!.Value, WorkspaceCodeAction, formId, token,
                new Dictionary<string, object?> { ["versionNo"] = publication.VersionNo, ["replaced"] = current is not null });
            return Success(new AqChangedCode(publication.VersionNo, "active", code));
        }, cancellationToken);

    public Task<Result<T>> GenerateWorkspaceSurveyQrAsync<T>(Guid formId,
        Func<AqPresentationQrEntry, Result<AqQrArtifact<T>>> generate, CancellationToken cancellationToken) =>
        store.WriteAsync(async token =>
        {
            var owner = await RequireWorkspacePublicationAuthorityAsync(formId, token, allowOwnAuthor: true);
            if (!owner.IsSuccess)
                return Failure<T>(owner.ErrorDetail!);

            var publication = await FindWorkspacePublicationAsync(formId, token);
            if (publication is null)
                return NotFound<T>();
            var binding = await FindWorkspaceCodeAsync(publication.Id, token);
            if (binding?.ProtectedReprintValue is not { } protectedCode ||
                codec.UnprotectEntry(protectedCode) is not { Length: 64 } code ||
                code.Any(character => character is not (>= '0' and <= '9' or >= 'a' and <= 'f')) ||
                !string.Equals(AqPublicSurveyService.Hash(code), binding.CodeDigest, StringComparison.Ordinal))
            {
                return NotFound<T>();
            }

            var result = generate(new AqPresentationQrEntry(owner.Value.Form.Title, code, binding.Id));
            if (!result.IsSuccess)
                return Failure<T>(result.ErrorDetail!);
            var artifact = result.Value!;
            await AuditAsync(currentUser.UserId!.Value, QrGenerationAction, formId, token,
                new Dictionary<string, object?> { ["format"] = artifact.Format.ToString().ToLowerInvariant(), ["codeGenerationRef"] = binding.Id });
            return Success(artifact.Value);
        }, cancellationToken);

    private Task<SurveyPublicCode?> FindWorkspaceCodeAsync(Guid publicationId, CancellationToken token) =>
        store.FindAsync<SurveyPublicCode>(item => item.WorkspaceSurveyPublicationId == publicationId && item.RevokedAtUtc == null, token);

    private Task<WorkspaceSurveyPublication?> FindWorkspacePublicationAsync(Guid formId, CancellationToken token) =>
        store.FindAsync<WorkspaceSurveyPublication>(item => item.FormDefinitionId == formId, token);

    private async Task<Result<(Workspace Workspace, FormDefinition Form)>> RequireWorkspacePublicationAuthorityAsync(
        Guid formId, CancellationToken token, bool allowOwnAuthor = false)
    {
        var result = await RequireFormAsync(formId, token, allowOwnAuthor: allowOwnAuthor);
        if (!result.IsSuccess)
            return Failure<(Workspace, FormDefinition)>(result.ErrorDetail!);

        var form = result.Value!;
        if (form.WorkspaceId is not { } workspaceId || form.Status == FormStatus.Archived)
            return NotFound<(Workspace, FormDefinition)>();

        var actor = currentUser.UserId!.Value;
        var managed = await HasAsync(actor, workspaceId, Manage, token) &&
            await forms.CanCreateForm(actor, form.WorkspaceId, form.GroupId, form.ProjectId, token) &&
            await HasAsync(actor, workspaceId, EditQuestions, token);
        if (!managed && (!allowOwnAuthor || !await HasOwnFormAuthoringAsync(actor, form, token)))
        {
            return NotFound<(Workspace, FormDefinition)>();
        }

        var workspace = await store.FindAsync<Workspace>(item =>
            item.Id == workspaceId && item.DeletedAt == null && item.Status == WorkspaceStatus.Active, token);
        return workspace is null ? NotFound<(Workspace, FormDefinition)>() : Success((workspace, form));
    }

    private async Task<AqWorkspaceSurveyPublication> ToWorkspacePublicationAsync(
        WorkspaceSurveyPublication publication, CancellationToken token, bool readHeader = true, Guid? headerImageRef = null) =>
        new(publication.FormVersionId, publication.VersionNo, publication.IsReceptionOpen,
            await FindWorkspaceCodeAsync(publication.Id, token) is not null,
            publication.ReceptionOpensAtUtc, publication.ReceptionClosesAtUtc,
            AqPublicSurveyService.WorkspaceReceptionReason(publication.ReceptionAt(clock.UtcNow)),
            readHeader ? (await FindWorkspaceHeaderAsync(publication.Id, token))?.Id : headerImageRef,
            publication.RequiresConfirmation);
}
