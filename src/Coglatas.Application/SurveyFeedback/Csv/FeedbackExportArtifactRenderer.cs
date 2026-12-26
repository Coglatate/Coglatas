using System.Security.Cryptography;
using System.Text.Json;
using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Security.Redaction;
using Coglatas.Domain.Entities;

namespace Coglatas.Application.SurveyFeedback.Csv;

public sealed record RenderedFeedbackExportArtifact(
    SurveyFeedbackExportArtifactFormat Format,
    ReadOnlyMemory<byte> Content,
    string ContentSha256);

/// <summary>
/// An in-memory rendering result, not a persisted manifest or delivery grant.
/// The worker must persist and verify the bytes and commit readiness under its
/// current claim and authorization before any artifact becomes available.
/// </summary>
public sealed record RenderedFeedbackExportBatch(
    Guid TenantId,
    Guid ExportRequestId,
    Guid ClaimToken,
    string SourceDigest,
    IReadOnlyList<RenderedFeedbackExportArtifact> Artifacts);

/// <summary>
/// Renders the existing authorized, requester-scoped projection in all four
/// supported formats. The caller supplies a freshly authorized scope, snapshot
/// and redaction decision. This inactive component neither authorizes a source
/// read nor stores, grants, or serves an artifact.
/// </summary>
public sealed class FeedbackExportArtifactRenderer(IRedactionService redaction, IClock clock)
{
    private static readonly (FeedbackExportFormat Output, SurveyFeedbackExportArtifactFormat Artifact)[] Formats =
    [
        (FeedbackExportFormat.Csv, SurveyFeedbackExportArtifactFormat.Csv),
        (FeedbackExportFormat.Json, SurveyFeedbackExportArtifactFormat.Json),
        (FeedbackExportFormat.Xlsx, SurveyFeedbackExportArtifactFormat.Xlsx),
        (FeedbackExportFormat.Pdf, SurveyFeedbackExportArtifactFormat.Pdf)
    ];

    public Result<RenderedFeedbackExportBatch> Render(
        SurveyFeedbackExportRequest request,
        SurveyFeedbackExportExecution execution,
        Guid claimToken,
        FeedbackExportScope scope,
        FeedbackCsvSnapshot source,
        AuthorizationContext context,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();

        if (!MatchesRequest(request, execution) || !execution.OwnsClaim(claimToken, clock.UtcNow))
            return Expired();

        if (!scope.Matches(request) ||
            context.ActorId != request.RequesterId || context.TenantId != request.TenantId ||
            context.AuthorizationState != RedactionAuthorizationState.Allowed ||
            context.Purpose != RedactionPurpose.ExportBuild ||
            !string.Equals(context.ModuleKey, "SurveyFeedback", StringComparison.Ordinal))
            return Failure("CapabilityDenied", "The export is no longer authorized.");

        string[]? columns;
        try
        {
            columns = JsonSerializer.Deserialize<string[]>(request.ColumnsJson);
        }
        catch (JsonException)
        {
            return Failure("ValidationFailed", "The stored export request is invalid.");
        }

        var selection = new FeedbackCsvRequest(request.Mode, columns, request.PublicationVersionRef);
        if (columns is null || columns.Any(string.IsNullOrWhiteSpace) || !FeedbackCsvFormatter.IsValidRequest(selection))
            return Failure("ValidationFailed", "The stored export request is invalid.");
        if (columns.Contains("respondentName", StringComparer.Ordinal))
            return Failure("RestrictedFieldDenied", "This export field is unavailable.");

        if (source.Targets.Count > FeedbackCsvFormatter.MaxRows ||
            source.Submissions.Count > FeedbackCsvFormatter.MaxRows ||
            source.Answers.Count > FeedbackCsvFormatter.MaxRows)
            return Failure("ExportTooLarge", "The export exceeds the supported bounds.");

        // The four formats must use the same detached projection and immutable
        // column selection. A later worker recheck must use fresh persisted data.
        var snapshot = source with
        {
            Targets = source.Targets.ToArray(),
            Submissions = source.Submissions.ToArray(),
            Answers = source.Answers.ToArray()
        };
        var artifacts = new List<RenderedFeedbackExportArtifact>(Formats.Length);

        foreach (var (output, artifact) in Formats)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (!execution.OwnsClaim(claimToken, clock.UtcNow))
                return Expired();

            var result = FeedbackCsvFormatter.Format(selection, snapshot, redaction, context, output, cancellationToken);
            cancellationToken.ThrowIfCancellationRequested();
            if (!execution.OwnsClaim(claimToken, clock.UtcNow))
                return Expired();
            if (!result.IsSuccess)
                return result.ErrorDetail is { } detail
                    ? Result<RenderedFeedbackExportBatch>.Failure(detail)
                    : Failure("ExportFailed", "The export could not be rendered.");

            var rendered = result.Value!;
            if (!string.Equals(rendered.SourceDigest, request.SourceDigest, StringComparison.Ordinal))
                return Expired();
            if (rendered.Content.Length == 0 || rendered.Content.Length > FeedbackCsvFormatter.MaxBytes)
                return Failure("ExportTooLarge", "The export exceeds the supported bounds.");

            artifacts.Add(new RenderedFeedbackExportArtifact(artifact, rendered.Content,
                Convert.ToHexString(SHA256.HashData(rendered.Content))));
        }

        cancellationToken.ThrowIfCancellationRequested();
        if (!execution.OwnsClaim(claimToken, clock.UtcNow))
            return Expired();

        return Result<RenderedFeedbackExportBatch>.Success(new RenderedFeedbackExportBatch(
            request.TenantId, request.Id, claimToken, request.SourceDigest, artifacts.AsReadOnly()));
    }

    private static bool MatchesRequest(SurveyFeedbackExportRequest request, SurveyFeedbackExportExecution execution) =>
        request.Id == execution.ExportRequestId && request.TenantId == execution.TenantId &&
        request.PresentationId == execution.PresentationId && request.WorkspaceSurveyPublicationId == execution.WorkspaceSurveyPublicationId &&
        request.FormVersionId == execution.FormVersionId && request.RequesterId == execution.RequesterId &&
        string.Equals(request.Mode, execution.Mode, StringComparison.Ordinal) &&
        string.Equals(request.SourceDigest, execution.SourceDigest, StringComparison.Ordinal) &&
        request.ExpiresAtUtc == execution.ExpiresAtUtc;

    private static Result<RenderedFeedbackExportBatch> Expired() =>
        Failure("ExportExpired", "The export is no longer available.");

    private static Result<RenderedFeedbackExportBatch> Failure(string code, string message) =>
        Result<RenderedFeedbackExportBatch>.Failure(new ApplicationErrorDetail(code, message));
}
