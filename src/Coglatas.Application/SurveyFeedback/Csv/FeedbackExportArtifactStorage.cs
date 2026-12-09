using System.Security.Cryptography;
using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Domain.Entities;

namespace Coglatas.Application.SurveyFeedback.Csv;

/// <summary>
/// Inactive storage boundary for AQ export artifacts. Reserve identifiers before
/// writing and persist the reservations in a claim-scoped cleanup ledger. The
/// caller must recheck persisted claim ownership and current requester authority
/// before writing, committing readiness, and serving any verified bytes.
/// Neither reservation, staging, nor readback constitutes delivery authority.
/// </summary>
public sealed class FeedbackExportArtifactStorage(IFileStorageService storage, IClock clock)
{
    public Result<IReadOnlyList<SurveyFeedbackExportArtifactManifest>> Reserve(
        SurveyFeedbackExportExecution execution, RenderedFeedbackExportBatch batch)
    {
        var snapshot = SnapshotBatch(execution, batch);
        if (!snapshot.IsSuccess)
            return Result<IReadOnlyList<SurveyFeedbackExportArtifactManifest>>.Failure(snapshot.ErrorDetail!);

        var manifests = snapshot.Value!.Select(item => new SurveyFeedbackExportArtifactManifest(
            execution.TenantId, execution.ExportRequestId, batch.ClaimToken, item.Format,
            Guid.NewGuid(), item.Content.Length, item.ContentSha256, execution.SourceDigest)).ToArray();
        if (!execution.OwnsClaim(batch.ClaimToken, clock.UtcNow))
            return Expired<IReadOnlyList<SurveyFeedbackExportArtifactManifest>>();

        return Result<IReadOnlyList<SurveyFeedbackExportArtifactManifest>>.Success(Array.AsReadOnly(manifests));
    }

    /// <summary>
    /// Stage and verify only the already reserved artifacts. Reservations must
    /// be durably recorded before calling this method. Failed/unknown writes are
    /// retained for reconciliation; this method never deletes committed bytes
    /// or marks an execution ready. Reuse is allowed only for identical bytes.
    /// </summary>
    public async Task<Result<IReadOnlyList<SurveyFeedbackExportArtifactManifest>>> StageAsync(
        SurveyFeedbackExportExecution execution, RenderedFeedbackExportBatch batch,
        IReadOnlyList<SurveyFeedbackExportArtifactManifest?> reservations, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var snapshot = SnapshotBatch(execution, batch);
        if (!snapshot.IsSuccess)
            return Result<IReadOnlyList<SurveyFeedbackExportArtifactManifest>>.Failure(snapshot.ErrorDetail!);

        // TryComplete is immutable. Use its validation, but do not publish the
        // proposed transition; the eventual persistence operation must be atomic.
        var proposed = execution.TryComplete(batch.ClaimToken, clock.UtcNow, reservations);
        if (proposed is null)
            return execution.OwnsClaim(batch.ClaimToken, clock.UtcNow)
                ? Invalid<IReadOnlyList<SurveyFeedbackExportArtifactManifest>>()
                : Expired<IReadOnlyList<SurveyFeedbackExportArtifactManifest>>();

        var artifacts = snapshot.Value!.ToDictionary(item => item.Format);
        foreach (var manifest in proposed.Artifacts)
        {
            var artifact = artifacts[manifest.Format];
            if (manifest.ContentLength != artifact.Content.Length ||
                !string.Equals(manifest.ContentSha256, artifact.ContentSha256, StringComparison.Ordinal))
                return Invalid<IReadOnlyList<SurveyFeedbackExportArtifactManifest>>();
        }

        try
        {
            foreach (var manifest in proposed.Artifacts)
            {
                cancellationToken.ThrowIfCancellationRequested();
                if (!execution.OwnsClaim(batch.ClaimToken, clock.UtcNow))
                    return Expired<IReadOnlyList<SurveyFeedbackExportArtifactManifest>>();

                var key = StorageKey(manifest);
                var exists = await storage.ExistsAsync(key, cancellationToken);
                cancellationToken.ThrowIfCancellationRequested();
                if (!execution.OwnsClaim(batch.ClaimToken, clock.UtcNow))
                    return Expired<IReadOnlyList<SurveyFeedbackExportArtifactManifest>>();

                if (!exists)
                {
                    // The reservation is unique to this claim and content. The
                    // storage provider is not an atomic create-if-absent API.
                    using var input = new MemoryStream(artifacts[manifest.Format].Content.ToArray(), writable: false);
                    var saved = await storage.SaveAsync(key, input, ContentType(manifest.Format), cancellationToken);
                    if (!saved.IsSuccess)
                        return Unavailable<IReadOnlyList<SurveyFeedbackExportArtifactManifest>>();
                }

                cancellationToken.ThrowIfCancellationRequested();
                if (!execution.OwnsClaim(batch.ClaimToken, clock.UtcNow))
                    return Expired<IReadOnlyList<SurveyFeedbackExportArtifactManifest>>();

                var verified = await ReadVerifiedAsync(manifest, cancellationToken);
                if (!verified.IsSuccess)
                    return Result<IReadOnlyList<SurveyFeedbackExportArtifactManifest>>.Failure(verified.ErrorDetail!);
            }
        }
        catch (Exception error) when (IsStorageFailure(error))
        {
            cancellationToken.ThrowIfCancellationRequested();
            return Unavailable<IReadOnlyList<SurveyFeedbackExportArtifactManifest>>();
        }

        cancellationToken.ThrowIfCancellationRequested();
        return execution.OwnsClaim(batch.ClaimToken, clock.UtcNow)
            ? Result<IReadOnlyList<SurveyFeedbackExportArtifactManifest>>.Success(proposed.Artifacts)
            : Expired<IReadOnlyList<SurveyFeedbackExportArtifactManifest>>();
    }

    /// <summary>
    /// Verify every durable reservation before a completion transaction commits.
    /// This reads the provider bytes, not caller-provided digests or an earlier
    /// stage receipt. No data or delivery authority is returned.
    /// </summary>
    public async Task<Result> VerifyReservedAsync(SurveyFeedbackExportExecution execution, Guid claimToken,
        IReadOnlyList<SurveyFeedbackExportArtifactManifest?> reservations, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var proposed = execution.TryComplete(claimToken, clock.UtcNow, reservations);
        if (proposed is null)
            return Result.Failure(new ApplicationErrorDetail("ExportExpired", "The export is no longer available."));

        foreach (var manifest in proposed.Artifacts)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (!execution.OwnsClaim(claimToken, clock.UtcNow))
                return Result.Failure(new ApplicationErrorDetail("ExportExpired", "The export is no longer available."));

            var verified = await ReadVerifiedAsync(manifest, cancellationToken);
            if (!verified.IsSuccess)
                return Result.Failure(verified.ErrorDetail!);
        }

        cancellationToken.ThrowIfCancellationRequested();
        return execution.OwnsClaim(claimToken, clock.UtcNow)
            ? Result.Success()
            : Result.Failure(new ApplicationErrorDetail("ExportExpired", "The export is no longer available."));
    }

    /// <summary>
    /// Read a bounded, verified artifact from a ready execution. The caller must
    /// supply a fresh persisted execution and separately verify the requester,
    /// grant, source visibility and expiry immediately before delivery.
    /// No signed storage URL or unverified stream is returned.
    /// </summary>
    public async Task<Result<byte[]>> ReadReadyAsync(SurveyFeedbackExportExecution execution,
        SurveyFeedbackExportArtifactFormat format, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!IsReady(execution, clock.UtcNow))
            return Expired<byte[]>();

        var manifest = execution.Artifacts.SingleOrDefault(item => item.Format == format);
        if (manifest is null || manifest.TenantId != execution.TenantId ||
            manifest.ExportRequestId != execution.ExportRequestId ||
            manifest.ClaimToken != execution.CompletedClaimToken ||
            !string.Equals(manifest.SourceDigest, execution.SourceDigest, StringComparison.Ordinal))
            return Invalid<byte[]>();

        var result = await ReadVerifiedAsync(manifest, cancellationToken);
        cancellationToken.ThrowIfCancellationRequested();
        return IsReady(execution, clock.UtcNow) ? result : Expired<byte[]>();
    }

    private async Task<Result<byte[]>> ReadVerifiedAsync(SurveyFeedbackExportArtifactManifest manifest,
        CancellationToken cancellationToken)
    {
        if (manifest.ContentLength is <= 0 or > FeedbackCsvFormatter.MaxBytes)
            return IntegrityFailure();

        try
        {
            await using var stream = await storage.OpenReadAsync(StorageKey(manifest), cancellationToken);
            var content = new byte[(int)manifest.ContentLength];
            var offset = 0;
            while (offset < content.Length)
            {
                var read = await stream.ReadAsync(content.AsMemory(offset), cancellationToken);
                if (read == 0)
                    return IntegrityFailure();
                offset += read;
            }

            var extra = new byte[1];
            if (await stream.ReadAsync(extra.AsMemory(), cancellationToken) != 0 ||
                !string.Equals(Digest(content), manifest.ContentSha256, StringComparison.Ordinal))
                return IntegrityFailure();

            cancellationToken.ThrowIfCancellationRequested();
            return Result<byte[]>.Success(content);
        }
        catch (Exception error) when (IsStorageFailure(error))
        {
            cancellationToken.ThrowIfCancellationRequested();
            return Unavailable<byte[]>();
        }
    }

    private Result<RenderedFeedbackExportArtifact[]> SnapshotBatch(
        SurveyFeedbackExportExecution execution, RenderedFeedbackExportBatch batch)
    {
        if (execution.TenantId != batch.TenantId || execution.ExportRequestId != batch.ExportRequestId ||
            !string.Equals(execution.SourceDigest, batch.SourceDigest, StringComparison.Ordinal) ||
            !execution.OwnsClaim(batch.ClaimToken, clock.UtcNow))
            return Expired<RenderedFeedbackExportArtifact[]>();

        if (batch.Artifacts.Count != 4)
            return Invalid<RenderedFeedbackExportArtifact[]>();

        var artifacts = new List<RenderedFeedbackExportArtifact>(4);
        foreach (var item in batch.Artifacts)
        {
            if (artifacts.Count == 4 || !Enum.IsDefined(item.Format) ||
                item.Content.Length is <= 0 or > FeedbackCsvFormatter.MaxBytes ||
                artifacts.Any(prior => prior.Format == item.Format))
                return Invalid<RenderedFeedbackExportArtifact[]>();

            // The input ReadOnlyMemory may still have mutable backing storage.
            // Freeze bytes before hashing and before passing them to the provider.
            var bytes = item.Content.ToArray();
            if (!string.Equals(Digest(bytes), item.ContentSha256, StringComparison.Ordinal))
                return Invalid<RenderedFeedbackExportArtifact[]>();
            artifacts.Add(new RenderedFeedbackExportArtifact(item.Format, bytes, item.ContentSha256));
        }

        return artifacts.Count == 4
            ? Result<RenderedFeedbackExportArtifact[]>.Success(artifacts.ToArray())
            : Invalid<RenderedFeedbackExportArtifact[]>();
    }

    private static bool IsReady(SurveyFeedbackExportExecution execution, DateTimeOffset now) =>
        execution.State == SurveyFeedbackExportExecutionState.Ready &&
        now >= execution.LastTransitionAtUtc && now < execution.ExpiresAtUtc;

    // Only generated IDs and an allowlisted enum influence the storage key.
    private static string StorageKey(SurveyFeedbackExportArtifactManifest manifest) =>
        $"aq-exports/{manifest.TenantId:N}/{manifest.ExportRequestId:N}/{manifest.ClaimToken:N}/{manifest.ArtifactId:N}." +
        (manifest.Format switch
        {
            SurveyFeedbackExportArtifactFormat.Csv => "csv",
            SurveyFeedbackExportArtifactFormat.Json => "json",
            SurveyFeedbackExportArtifactFormat.Xlsx => "xlsx",
            SurveyFeedbackExportArtifactFormat.Pdf => "pdf",
            _ => throw new ArgumentOutOfRangeException(nameof(manifest))
        });

    private static string ContentType(SurveyFeedbackExportArtifactFormat format) => format switch
    {
        SurveyFeedbackExportArtifactFormat.Csv => "text/csv",
        SurveyFeedbackExportArtifactFormat.Json => "application/json",
        SurveyFeedbackExportArtifactFormat.Xlsx => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        SurveyFeedbackExportArtifactFormat.Pdf => "application/pdf",
        _ => throw new ArgumentOutOfRangeException(nameof(format))
    };

    private static string Digest(byte[] content) => Convert.ToHexString(SHA256.HashData(content));

    private static bool IsStorageFailure(Exception error) =>
        error is IOException or UnauthorizedAccessException or NotSupportedException or InvalidOperationException ||
        error is AggregateException aggregate && aggregate.InnerExceptions.All(IsStorageFailure);

    private static Result<T> Expired<T>() => Result<T>.Failure(
        new ApplicationErrorDetail("ExportExpired", "The export is no longer available."));

    private static Result<T> Invalid<T>() => Result<T>.Failure(
        new ApplicationErrorDetail("ValidationFailed", "The export artifact reservation is invalid."));

    private static Result<T> Unavailable<T>() => Result<T>.Failure(
        new ApplicationErrorDetail("ExportStorageUnavailable", "The export artifact storage is unavailable."));

    private static Result<byte[]> IntegrityFailure() => Result<byte[]>.Failure(
        new ApplicationErrorDetail("ExportArtifactIntegrity", "The export artifact could not be verified."));
}
