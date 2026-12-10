using System.Security.Cryptography;
using System.Text;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Infrastructure.Persistence.SurveyFeedback;

internal static class EfFeedbackExportStoredGrantQueries
{
    internal static async Task<FeedbackExportStoredGrant?> FindAsync(AppDbContext dbContext,
        FeedbackExportExecutionKey key, Guid grantId, CancellationToken token)
    {
        var row = await FindRowAsync(dbContext, key, grantId, token);
        return row is null ? null : ToGrant(row);
    }

    internal static Task<SurveyFeedbackExportStoredGrant?> FindRowAsync(AppDbContext dbContext,
        FeedbackExportExecutionKey key, Guid grantId, CancellationToken token) =>
        dbContext.ActiveTenantId != key.TenantId ? Task.FromResult<SurveyFeedbackExportStoredGrant?>(null) :
            dbContext.Set<SurveyFeedbackExportStoredGrant>().AsNoTracking().SingleOrDefaultAsync(row =>
                row.Id == grantId && row.TenantId == key.TenantId && row.RequesterId == key.RequesterId &&
                row.ExportRequestId == key.ExportRequestId, token);

    internal static FeedbackExportStoredGrant ToGrant(SurveyFeedbackExportStoredGrant row) =>
        new(row.Id, new(row.TenantId, row.RequesterId, row.ExportRequestId),
            row.CompletedClaimToken, row.SourceDigest, row.ExpiresAtUtc) { ManifestDigest = row.ManifestDigest };

    internal static bool Matches(FeedbackExportStoredGrant grant, SurveyFeedbackExportExecution execution,
        DateTimeOffset now) =>
        execution.State == SurveyFeedbackExportExecutionState.Ready &&
        execution.CompletedClaimToken == grant.CompletedClaimToken &&
        new FeedbackExportExecutionKey(execution.TenantId, execution.RequesterId, execution.ExportRequestId) == grant.Key &&
        now >= execution.LastTransitionAtUtc && now < grant.ExpiresAtUtc && grant.ExpiresAtUtc <= execution.ExpiresAtUtc &&
        string.Equals(execution.SourceDigest, grant.SourceDigest, StringComparison.Ordinal) &&
        string.Equals(ComputeManifestDigest(execution), grant.ManifestDigest, StringComparison.Ordinal);

    // The restored Ready checkpoint guarantees four distinct formats and immutable
    // reservation identities. Include all fields of those manifests in canonical order.
    internal static string ComputeManifestDigest(SurveyFeedbackExportExecution execution)
    {
        var manifest = string.Join('\n', execution.Artifacts.OrderBy(artifact => artifact.Format)
            .Select(artifact => FormattableString.Invariant(
                $"v1:{artifact.TenantId:N}:{artifact.ExportRequestId:N}:{artifact.ClaimToken:N}:{(int)artifact.Format}:{artifact.ArtifactId:N}:{artifact.ContentLength}:{artifact.ContentSha256}:{artifact.SourceDigest}")));
        return Convert.ToHexString(SHA256.HashData(Encoding.ASCII.GetBytes(manifest)));
    }
}
