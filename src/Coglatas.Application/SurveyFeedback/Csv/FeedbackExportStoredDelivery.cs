using System.Security.Cryptography;
using System.Text;
using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Security.Redaction;
using Coglatas.Domain.Entities;

namespace Coglatas.Application.SurveyFeedback.Csv;

/// <summary>
/// Identity read from the durable grant store. Legacy immediate-render grants
/// do not carry a completed claim and cannot be used at this boundary.
/// </summary>
public sealed record FeedbackExportStoredGrant(Guid Id, FeedbackExportExecutionKey Key,
    Guid CompletedClaimToken, string SourceDigest, DateTimeOffset ExpiresAtUtc)
{
    public string? ManifestDigest { get; init; }

    // Preserve the persisted v1 encoding and include all four manifest identities.
    public static string ComputeManifestDigest(SurveyFeedbackExportExecution execution)
    {
        var manifest = string.Join('\n', execution.Artifacts.OrderBy(artifact => artifact.Format)
            .Select(artifact => FormattableString.Invariant(
                $"v1:{artifact.TenantId:N}:{artifact.ExportRequestId:N}:{artifact.ClaimToken:N}:{(int)artifact.Format}:{artifact.ArtifactId:N}:{artifact.ContentLength}:{artifact.ContentSha256}:{artifact.SourceDigest}")));
        return Convert.ToHexString(SHA256.HashData(Encoding.ASCII.GetBytes(manifest)));
    }
}

public interface IFeedbackExportStoredDeliveryBoundary
{
    Task<FeedbackExportStoredGrant?> FindGrantAsync(
        FeedbackExportExecutionKey key, Guid grantId, CancellationToken token);

    /// <summary>
    /// Commit delivery authorization only while the scoped grant is current and
    /// unexpired and the Ready version still matches. Return true only for a
    /// confirmed commit. The storage read takes place outside this boundary.
    /// </summary>
    Task<bool> TryRecordAuthorizationAsync(FeedbackExportStoredGrant grant, long readyVersion,
        FeedbackExportScope scope, SurveyFeedbackExportArtifactFormat format, CancellationToken token);
}

/// <summary>
/// Inactive application composition for grant-backed delivery. Requires the
/// current-session work source and a durable grant and audit adapter. The
/// repeated checks observe committed changes but do not make authorization
/// and transmission atomic across storage, persistence and HTTP.
/// </summary>
public sealed class FeedbackExportStoredDelivery(IFeedbackExportWorkSource source,
    IFeedbackExportExecutionStore executions, IFeedbackExportStoredDeliveryBoundary boundary,
    FeedbackExportArtifactStorage artifacts, IClock clock)
{
    public async Task<Result<FeedbackCsvFile>> DownloadAsync(FeedbackExportExecutionKey key, Guid grantId,
        SurveyFeedbackExportArtifactFormat format, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (key.TenantId == Guid.Empty || key.RequesterId == Guid.Empty || key.ExportRequestId == Guid.Empty ||
            grantId == Guid.Empty || !Enum.IsDefined(format))
            return Unavailable();

        var admitted = await ReadCurrentAsync(key, grantId, format, token);
        if (admitted is null)
            return Unavailable();

        var stored = await artifacts.ReadReadyAsync(admitted.Execution, format, token);
        if (!stored.IsSuccess)
            return Unavailable();

        var beforeAudit = await ReadCurrentAsync(key, grantId, format, token);
        if (!admitted.Matches(beforeAudit) || !await boundary.TryRecordAuthorizationAsync(
                admitted.Grant, admitted.Execution.VersionNo, admitted.Scope, format, token))
            return Unavailable();

        var final = await ReadCurrentAsync(key, grantId, format, token);
        token.ThrowIfCancellationRequested();
        return admitted.Matches(final) && clock.UtcNow < admitted.Grant.ExpiresAtUtc
            ? Result<FeedbackCsvFile>.Success(new FeedbackCsvFile(stored.Value!, admitted.Grant.SourceDigest))
            : Unavailable();
    }

    private async Task<Admission?> ReadCurrentAsync(FeedbackExportExecutionKey key, Guid grantId,
        SurveyFeedbackExportArtifactFormat format, CancellationToken token)
    {
        var authorized = await source.ReadAsync(key, token);
        if (!authorized.IsSuccess || authorized.Value is not { } current)
            return null;

        var request = current.Request;
        if (request.Id != key.ExportRequestId || request.TenantId != key.TenantId ||
            request.RequesterId != key.RequesterId || !current.Scope.Matches(request) ||
            current.Context.ActorId != key.RequesterId || current.Context.TenantId != key.TenantId ||
            current.Context.ModuleKey != "SurveyFeedback" || current.Context.Purpose != RedactionPurpose.ExportBuild ||
            current.Context.AuthorizationState != RedactionAuthorizationState.Allowed)
            return null;

        var grant = await boundary.FindGrantAsync(key, grantId, token);
        if (grant is null || grant.Id != grantId || grant.Key != key)
            return null;

        var execution = await executions.ReadAsync(key, token);
        if (execution is not { State: SurveyFeedbackExportExecutionState.Ready, CompletedClaimToken: { } claim } ||
            execution.TenantId != key.TenantId || execution.RequesterId != key.RequesterId ||
            execution.ExportRequestId != key.ExportRequestId || execution.PresentationId != request.PresentationId ||
            execution.WorkspaceSurveyPublicationId != request.WorkspaceSurveyPublicationId || execution.FormVersionId != request.FormVersionId ||
            execution.Mode != request.Mode || execution.ExpiresAtUtc != request.ExpiresAtUtc ||
            !string.Equals(execution.SourceDigest, request.SourceDigest, StringComparison.Ordinal))
            return null;

        var manifest = execution.Artifacts.SingleOrDefault(item => item.Format == format);
        if (manifest is null || manifest.ClaimToken != claim)
            return null;

        var now = clock.UtcNow;
        return grant.CompletedClaimToken == claim &&
            string.Equals(grant.SourceDigest, execution.SourceDigest, StringComparison.Ordinal) &&
            string.Equals(grant.ManifestDigest, FeedbackExportStoredGrant.ComputeManifestDigest(execution), StringComparison.Ordinal) &&
            now >= execution.LastTransitionAtUtc && now < grant.ExpiresAtUtc && grant.ExpiresAtUtc <= execution.ExpiresAtUtc
            ? new Admission(execution, grant, current.Scope, manifest)
            : null;
    }

    private static Result<FeedbackCsvFile> Unavailable() =>
        Result<FeedbackCsvFile>.Failure(new ApplicationErrorDetail("NotFound", "The export is no longer available."));

    private sealed record Admission(SurveyFeedbackExportExecution Execution, FeedbackExportStoredGrant Grant,
        FeedbackExportScope Scope, SurveyFeedbackExportArtifactManifest Manifest)
    {
        public bool Matches(Admission? current) =>
            current is not null && Execution.VersionNo == current.Execution.VersionNo &&
            Execution.CompletedAtUtc == current.Execution.CompletedAtUtc && Grant == current.Grant &&
            Scope == current.Scope && Manifest == current.Manifest;
    }
}
