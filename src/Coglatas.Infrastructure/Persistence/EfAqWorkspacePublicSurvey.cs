using System.Security.Cryptography;
using System.Text.Json;
using Coglatas.Application.Forms.PublicSurveys;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace Coglatas.Infrastructure.Persistence;

public sealed partial class EfAqPublicSurveyStore
{
    public Task<AqWorkspacePublicSurvey?> ReadWorkspaceSurveyAsync(string codeDigest, CancellationToken cancellationToken) =>
        InPublicScopeAsync(codeDigest, PublicEntry.WorkspaceSurvey, async (code, token) =>
        {
            var survey = await FindWorkspaceSurveyAsync(code, token);
            if (survey is null)
                return null;
            var header = await FindAuthorizedWorkspaceHeaderAsync(code, null, token);
            return header is null ? survey : survey with
            {
                HeaderImage = new AqPublicHeaderImage(header.Id, header.IsDecorative, header.AlternativeText,
                    char.ToLowerInvariant(header.Placement.ToString()[0]) + header.Placement.ToString()[1..])
            };
        }, cancellationToken);

    public Task<byte[]?> ReadWorkspaceSurveyHeaderAsync(string codeDigest, Guid headerId, CancellationToken cancellationToken) =>
        InPublicScopeAsync(codeDigest, PublicEntry.WorkspaceSurvey, async (code, token) =>
        {
            var approved = await FindAuthorizedWorkspaceHeaderAsync(code, headerId, token);
            if (approved is null)
                return null;

            // Read the bytes through the same live publication and source predicates
            // after the remaining source and publisher checks have completed.
            var bytes = await CurrentWorkspaceHeaders(code).Where(header => header.Id == approved.Id)
                .Select(header => header.Representation).SingleOrDefaultAsync(token);
            return bytes is { Length: > 0 and <= SurveyPublishedHeader.MaximumRepresentationSize } &&
                   Convert.ToHexStringLower(SHA256.HashData(bytes)) == approved.RepresentationDigest ? bytes : null;
        }, cancellationToken);

    private async Task<WorkspaceHeaderAdmission?> FindAuthorizedWorkspaceHeaderAsync(
        PublicCodeBinding code, Guid? headerId, CancellationToken token)
    {
        var candidates = CurrentWorkspaceHeaders(code);
        if (headerId is { } id)
            candidates = candidates.Where(header => header.Id == id);
        var row = await candidates.Select(header => new WorkspaceHeaderAdmission(header.Id, header.WorkspaceId,
            header.SourceFileObjectId, header.SourceFileVersionId, header.SourceContentSha256, header.RepresentationSha256,
            header.AuthorizedByUserId, header.IsDecorative, header.AlternativeText, header.Placement)).SingleOrDefaultAsync(token);
        if (row is null || !await workspaceAuthorization.CanManageWorkspace(row.Actor, row.WorkspaceId, token))
            return null;

        var version = await files.GetFileVersionAsync(code.TenantId, row.FileId, row.FileVersionId, token);
        return version is not { SizeBytes: >= 8 and <= SurveyPublishedHeader.MaximumRepresentationSize,
            ContentType: "image/png" or "image/jpeg" } ||
            (version.HashSha256 is { } sourceDigest &&
             !string.Equals(sourceDigest, row.SourceDigest, StringComparison.OrdinalIgnoreCase))
                ? null : row;
    }

    private IQueryable<SurveyPublishedHeader> CurrentWorkspaceHeaders(PublicCodeBinding code) =>
        from publication in CurrentWorkspacePublications(code)
        join definition in context.FormDefinitions.AsNoTracking() on publication.FormDefinitionId equals definition.Id
        join header in context.Set<SurveyPublishedHeader>().AsNoTracking() on publication.Id equals header.WorkspaceSurveyPublicationId
        join file in context.FileObjects.AsNoTracking() on header.SourceFileObjectId equals file.Id
        where header.RevokedAtUtc == null && header.FormDefinitionId == definition.Id &&
              header.FormVersionId == publication.FormVersionId && header.WorkspaceId == definition.WorkspaceId &&
              file.Status == FileObjectStatus.Active && file.DeletedAt == null && file.WorkspaceId == header.WorkspaceId &&
              file.Classification == header.SourceClassification && file.SharingVersion == header.SourceSharingVersion &&
              context.Attachments.Any(attachment => attachment.FileObjectId == file.Id &&
                  attachment.WorkspaceId == header.WorkspaceId && attachment.OwnerType == AttachmentOwnerType.Workspace &&
                  attachment.OwnerId == header.WorkspaceId && attachment.DeletedAt == null &&
                  (attachment.ScanStatus == FileScanStatus.Clean || attachment.ScanStatus == FileScanStatus.Skipped))
        select header;

    private sealed record WorkspaceHeaderAdmission(Guid Id, Guid WorkspaceId, Guid FileId, Guid FileVersionId,
        string SourceDigest, string RepresentationDigest, Guid Actor, bool IsDecorative, string AlternativeText,
        FormDesignImagePlacement Placement);

    public async Task<AqPublicCommandResult> SubmitWorkspaceSurveyAsync(string codeDigest, string entryKeyDigest,
        Func<AqWorkspacePublicSurvey, SubmissionIdempotency?, AqPublicWriteDecision> decide,
        CancellationToken cancellationToken)
    {
        try
        {
            var result = await InPublicScopeAsync<AqPublicCommandResult>(codeDigest, PublicEntry.WorkspaceSurvey,
                async (code, token) =>
                {
                    await using var transaction = await context.Database.BeginTransactionAsync(token);
                    await LockWorkspaceSubmissionAuthorityAsync(code, token);
                    var survey = await FindWorkspaceSurveyAsync(code, token);
                    if (survey is null)
                        return AqPublicCommandResult.Reject("NotFound");

                    if (!await TryLockKeyAsync(survey.Publication.Id, entryKeyDigest, token))
                        return AqPublicCommandResult.Reject("ConcurrentModification");

                    var previous = await context.SubmissionIdempotencies.SingleOrDefaultAsync(receipt =>
                        receipt.WorkspaceSurveyPublicationId == survey.Publication.Id && receipt.KeyDigest == entryKeyDigest, token);
                    var decision = decide(survey, previous);
                    if (decision.Plan is not { } plan)
                        return decision.Result;

                    if (previous is not null)
                    {
                        context.SubmissionIdempotencies.Remove(previous);
                        await context.SaveChangesAsync(token);
                    }
                    var submission = FormSubmission.SubmitWorkspaceSurvey(survey.Publication, survey.Version, plan.Answers, plan.SubmittedAt);
                    var receipt = decision.Result.Receipt ?? throw new InvalidOperationException("Accepted responses require a receipt.");
                    context.AddRange(submission, SubmissionIdempotency.Record(
                        submission, entryKeyDigest, plan.IntentDigest, JsonSerializer.Serialize(receipt)));
                    await context.SaveChangesAsync(token);
                    await transaction.CommitAsync(token);
                    return decision.Result;
                }, cancellationToken);
            return result ?? AqPublicCommandResult.Reject("NotFound");
        }
        catch (PostgresException error) when (IsRetryableConflict(error))
        {
            return AqPublicCommandResult.Reject("ConcurrentModification");
        }
        catch (DbUpdateException error) when (error.InnerException is PostgresException postgres && IsRetryableConflict(postgres))
        {
            return AqPublicCommandResult.Reject("ConcurrentModification");
        }
    }

    private async Task<AqWorkspacePublicSurvey?> FindWorkspaceSurveyAsync(PublicCodeBinding code, CancellationToken token)
    {
        var scope = await (from publication in CurrentWorkspacePublications(code)
                           join definition in context.FormDefinitions.AsNoTracking() on publication.FormDefinitionId equals definition.Id
                           select new { Publication = publication, Definition = definition }).SingleOrDefaultAsync(token);
        if (scope is null)
            return null;

        var version = await context.FormVersions.AsNoTracking().Include(row => row.Fields)
            .SingleOrDefaultAsync(row => row.Id == scope.Publication.FormVersionId && row.FormDefinitionId == scope.Definition.Id, token);
        return version is null ? null : new AqWorkspacePublicSurvey(scope.Publication, scope.Definition, version);
    }

    private IQueryable<WorkspaceSurveyPublication> CurrentWorkspacePublications(PublicCodeBinding code) =>
                           from entry in context.SurveyPublicCodes.AsNoTracking()
                           join publication in context.WorkspaceSurveyPublications.AsNoTracking()
                               on entry.WorkspaceSurveyPublicationId equals publication.Id
                           join definition in context.FormDefinitions.AsNoTracking() on publication.FormDefinitionId equals definition.Id
                           join workspace in context.Workspaces.AsNoTracking() on definition.WorkspaceId equals workspace.Id
                           join tenant in context.Tenants.AsNoTracking() on entry.TenantId equals tenant.Id
                           where entry.Id == code.Id && entry.RevokedAtUtc == null &&
                                 definition.Purpose == FormPurpose.Survey && definition.Status != FormStatus.Archived &&
                                 definition.DeletedAt == null && workspace.DeletedAt == null && workspace.Status == WorkspaceStatus.Active &&
                                 tenant.Status == TenantStatus.Active && tenant.DeletedAt == null
                           select publication;

    private Task<int> LockWorkspaceSubmissionAuthorityAsync(PublicCodeBinding code, CancellationToken token) =>
        context.Database.ExecuteSqlInterpolatedAsync($"""
            SELECT 1 FROM survey_public_codes AS code
            JOIN workspace_survey_publications AS publication
                ON publication."Id" = code."WorkspaceSurveyPublicationId" AND publication."TenantId" = code."TenantId"
            JOIN form_definitions AS form
                ON form."Id" = publication."FormDefinitionId" AND form."TenantId" = code."TenantId"
            JOIN workspaces AS workspace
                ON workspace."Id" = form."WorkspaceId" AND workspace."TenantId" = code."TenantId"
            JOIN tenants AS tenant ON tenant."Id" = code."TenantId"
            WHERE code."Id" = {code.Id} AND code."TenantId" = {code.TenantId}
            FOR SHARE OF code, publication, form, workspace, tenant
            """, token);
}
