using Coglatas.Domain.Entities;

namespace Coglatas.Tests.Aq;

public sealed class SurveyFeedbackExportExecutionTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 1, 12, 0, 0, TimeSpan.Zero);
    private static readonly string SourceDigest = new('A', 64);

    [Fact]
    public void QueuePreservesRequestIdentityAndStartsWithoutArtifacts()
    {
        var request = Request();
        var job = SurveyFeedbackExportExecution.Queue(request, Now);

        Assert.Equal(request.Id, job.ExportRequestId);
        Assert.Equal(request.TenantId, job.TenantId);
        Assert.Equal(request.PresentationId, job.PresentationId);
        Assert.Equal(request.RequesterId, job.RequesterId);
        Assert.Equal(request.Mode, job.Mode);
        Assert.Equal(request.SourceDigest, job.SourceDigest);
        Assert.Equal(request.ExpiresAtUtc, job.ExpiresAtUtc);
        Assert.Equal(SurveyFeedbackExportExecutionState.Queued, job.State);
        Assert.Equal(1, job.VersionNo);
        Assert.Equal(0, job.AttemptCount);
        Assert.Null(job.ClaimToken);
        Assert.Null(job.CompletedClaimToken);
        Assert.Null(job.CompletedAtUtc);
        Assert.Empty(job.Artifacts);
    }

    [Fact]
    public void QueueRejectsInvalidIdentityModeDigestAndExpiredRequest()
    {
        Assert.Throws<ArgumentException>(() => SurveyFeedbackExportExecution.Queue(Request(tenant: Guid.Empty), Now));
        Assert.Throws<ArgumentException>(() => SurveyFeedbackExportExecution.Queue(Request(mode: "unknown"), Now));
        Assert.Throws<ArgumentException>(() => SurveyFeedbackExportExecution.Queue(Request(digest: "not-a-digest"), Now));
        Assert.Throws<ArgumentException>(() => SurveyFeedbackExportExecution.Queue(Request(expiry: Now), Now));
    }

    [Fact]
    public void ClaimRecoveryFencesExpiredOwnerAtExactBoundary()
    {
        var queued = Queue();
        var first = Assert.IsType<SurveyFeedbackExportExecution>(queued.TryClaim(Now, TimeSpan.FromMinutes(2)));
        var original = first.ClaimToken!.Value;
        Assert.True(first.OwnsClaim(original, Now.AddMinutes(1)));
        Assert.Null(first.TryClaim(Now.AddMinutes(1), TimeSpan.FromMinutes(2)));
        Assert.False(first.OwnsClaim(original, Now.AddMinutes(2)));

        var recovered = Assert.IsType<SurveyFeedbackExportExecution>(
            first.TryClaim(Now.AddMinutes(2), TimeSpan.FromMinutes(2)));
        Assert.NotEqual(original, recovered.ClaimToken!.Value);
        Assert.Equal(2, recovered.AttemptCount);
        Assert.Equal(first.VersionNo + 1, recovered.VersionNo);
        Assert.True(recovered.OwnsClaim(recovered.ClaimToken.Value, Now.AddMinutes(2)));
        Assert.Null(recovered.TryComplete(original, Now.AddMinutes(2), Manifest(first)));
        Assert.Null(recovered.TryRenewClaim(original, Now.AddMinutes(2), TimeSpan.FromMinutes(3)));
        Assert.Null(recovered.TryFail(original, Now.AddMinutes(2)));
        Assert.Null(recovered.TryReleaseForRetry(original, Now.AddMinutes(2)));
        Assert.Equal(SurveyFeedbackExportExecutionState.Queued, queued.State);
    }

    [Fact]
    public void LeaseIsBoundedByRequestExpiryAndCannotMoveTimeBackwards()
    {
        var queued = Queue();
        Assert.Throws<ArgumentOutOfRangeException>(() => queued.TryClaim(Now, TimeSpan.Zero));
        var claimed = Assert.IsType<SurveyFeedbackExportExecution>(queued.TryClaim(Now.AddMinutes(1), TimeSpan.MaxValue));
        Assert.Equal(queued.ExpiresAtUtc, claimed.ClaimExpiresAtUtc);
        Assert.False(claimed.OwnsClaim(claimed.ClaimToken!.Value, Now));
        Assert.Null(claimed.TryCancel(Now));
        Assert.Null(claimed.TryRenewClaim(claimed.ClaimToken.Value, Now.AddMinutes(2), TimeSpan.MaxValue));
        Assert.Null(claimed.TryComplete(claimed.ClaimToken.Value, queued.ExpiresAtUtc, Manifest(claimed)));
        Assert.Null(claimed.TryClaim(queued.ExpiresAtUtc, TimeSpan.FromMinutes(1)));
    }

    [Fact]
    public void RenewalExtendsCurrentClaimWithoutChangingItsIdentity()
    {
        var claimed = Claim();
        var token = claimed.ClaimToken!.Value;
        var renewed = Assert.IsType<SurveyFeedbackExportExecution>(
            claimed.TryRenewClaim(token, Now.AddMinutes(1), TimeSpan.FromMinutes(5)));
        Assert.Equal(token, renewed.ClaimToken);
        Assert.Equal(Now.AddMinutes(6), renewed.ClaimExpiresAtUtc);
        Assert.Equal(claimed.AttemptCount, renewed.AttemptCount);
        Assert.Equal(claimed.VersionNo + 1, renewed.VersionNo);
        Assert.Null(renewed.TryRenewClaim(token, Now.AddMinutes(2), TimeSpan.FromMinutes(1)));
        Assert.Null(renewed.TryRenewClaim(token, Now.AddMinutes(6), TimeSpan.FromMinutes(1)));
    }

    [Fact]
    public void ReadyRequiresCompleteClaimBoundManifestAndRetainsAnImmutableCopy()
    {
        var claimed = Claim();
        var token = claimed.ClaimToken!.Value;
        var manifest = Manifest(claimed);
        var original = manifest[0];
        var ready = Assert.IsType<SurveyFeedbackExportExecution>(claimed.TryComplete(token, Now, manifest));
        manifest[0] = manifest[1];

        Assert.Equal(SurveyFeedbackExportExecutionState.Ready, ready.State);
        Assert.Equal(claimed.VersionNo + 1, ready.VersionNo);
        Assert.Equal(4, ready.Artifacts.Count);
        Assert.Equal(original, ready.Artifacts[0]);
        Assert.Null(ready.ClaimToken);
        Assert.Null(ready.ClaimExpiresAtUtc);
        Assert.Equal(token, ready.CompletedClaimToken);
        Assert.Equal(Now, ready.CompletedAtUtc);
        Assert.False(ready.OwnsClaim(token, Now));
        Assert.Null(ready.TryClaim(Now, TimeSpan.FromMinutes(1)));
        Assert.Null(ready.TryComplete(token, Now, Manifest(claimed)));
        Assert.Empty(claimed.Artifacts);
    }

    [Fact]
    public void PartialDuplicateForeignAndMismatchedManifestCannotComplete()
    {
        var claimed = Claim();
        var token = claimed.ClaimToken!.Value;
        var manifest = Manifest(claimed);
        Assert.Null(claimed.TryComplete(token, Now, manifest[..3]));
        Assert.Null(claimed.TryComplete(token, Now, [null, .. manifest[1..]]));
        Assert.Null(claimed.TryComplete(token, Now, [.. manifest, manifest[0]]));
        var first = manifest[0];
        var invalid = new[]
        {
            first with { TenantId = Guid.NewGuid() },
            first with { ExportRequestId = Guid.NewGuid() },
            first with { ClaimToken = Guid.NewGuid() },
            first with { Format = manifest[1].Format },
            first with { Format = (SurveyFeedbackExportArtifactFormat)99 },
            first with { ArtifactId = manifest[1].ArtifactId },
            first with { ArtifactId = Guid.Empty },
            first with { ContentLength = 0 },
            first with { ContentSha256 = "invalid" },
            first with { SourceDigest = new string('B', 64) }
        };
        foreach (var entry in invalid)
            Assert.Null(claimed.TryComplete(token, Now, [entry, .. manifest[1..]]));

        Assert.Equal(SurveyFeedbackExportExecutionState.Building, claimed.State);
        Assert.Empty(claimed.Artifacts);
    }

    [Fact]
    public void RetryReleaseAndFailureRequireCurrentClaim()
    {
        var first = Claim();
        var token = first.ClaimToken!.Value;
        Assert.Null(first.TryReleaseForRetry(Guid.NewGuid(), Now));
        Assert.Null(first.TryFail(Guid.NewGuid(), Now));
        var requeued = Assert.IsType<SurveyFeedbackExportExecution>(first.TryReleaseForRetry(token, Now));
        Assert.Equal(SurveyFeedbackExportExecutionState.Queued, requeued.State);
        Assert.Null(requeued.ClaimToken);

        var second = Assert.IsType<SurveyFeedbackExportExecution>(requeued.TryClaim(Now, TimeSpan.FromMinutes(2)));
        Assert.NotEqual(token, second.ClaimToken!.Value);
        Assert.Equal(2, second.AttemptCount);
        var failed = Assert.IsType<SurveyFeedbackExportExecution>(second.TryFail(second.ClaimToken.Value, Now));
        Assert.Equal(SurveyFeedbackExportExecutionState.Failed, failed.State);
        Assert.Null(failed.TryClaim(Now, TimeSpan.FromMinutes(1)));
        Assert.Null(failed.TryComplete(second.ClaimToken.Value, Now, Manifest(second)));
    }

    [Fact]
    public void CancellationAndRevocationPreventLateCompletion()
    {
        var claimed = Claim();
        var token = claimed.ClaimToken!.Value;
        var cancelled = Assert.IsType<SurveyFeedbackExportExecution>(claimed.TryCancel(Now));
        var revoked = Assert.IsType<SurveyFeedbackExportExecution>(claimed.TryRevoke(Now));
        Assert.Equal(SurveyFeedbackExportExecutionState.Cancelled, cancelled.State);
        Assert.Equal(SurveyFeedbackExportExecutionState.Revoked, revoked.State);
        foreach (var terminal in new[] { cancelled, revoked })
        {
            Assert.Null(terminal.ClaimToken);
            Assert.Null(terminal.TryComplete(token, Now, Manifest(claimed)));
            Assert.Null(terminal.TryClaim(Now, TimeSpan.FromMinutes(1)));
        }
    }

    [Fact]
    public void RevocationAndExactExpiryOfReadyPackagePreserveOnlyCleanupMetadata()
    {
        var claimed = Claim();
        var ready = Assert.IsType<SurveyFeedbackExportExecution>(
            claimed.TryComplete(claimed.ClaimToken!.Value, Now, Manifest(claimed)));
        Assert.Null(ready.TryCancel(Now));
        Assert.Null(ready.TryExpire(ready.ExpiresAtUtc.AddTicks(-1)));

        var revoked = Assert.IsType<SurveyFeedbackExportExecution>(ready.TryRevoke(Now));
        var expired = Assert.IsType<SurveyFeedbackExportExecution>(ready.TryExpire(ready.ExpiresAtUtc));
        Assert.Equal(SurveyFeedbackExportExecutionState.Revoked, revoked.State);
        Assert.Equal(SurveyFeedbackExportExecutionState.Expired, expired.State);
        Assert.Equal(ready.Artifacts.ToArray(), revoked.Artifacts.ToArray());
        Assert.Equal(ready.Artifacts.ToArray(), expired.Artifacts.ToArray());
        Assert.Null(expired.TryRevoke(ready.ExpiresAtUtc));
        Assert.Null(expired.TryClaim(ready.ExpiresAtUtc, TimeSpan.FromMinutes(1)));
    }

    [Fact]
    public void CompletedCheckpointRoundTripsWithoutRestoringWorkerAuthority()
    {
        var request = Request();
        var claimed = Assert.IsType<SurveyFeedbackExportExecution>(
            SurveyFeedbackExportExecution.Queue(request, Now).TryClaim(Now, TimeSpan.FromMinutes(2)));
        var token = claimed.ClaimToken!.Value;
        var manifest = Manifest(claimed);
        var ready = Assert.IsType<SurveyFeedbackExportExecution>(claimed.TryComplete(token, Now, manifest));

        var restored = Assert.IsType<SurveyFeedbackExportExecution>(SurveyFeedbackExportExecution.RestoreCompleted(
            request, ready.State, ready.VersionNo, ready.AttemptCount, token, Now, Now, manifest));
        manifest[0] = manifest[1];

        Assert.Equal(ready.TenantId, restored.TenantId);
        Assert.Equal(ready.ExportRequestId, restored.ExportRequestId);
        Assert.Equal(ready.PresentationId, restored.PresentationId);
        Assert.Equal(ready.RequesterId, restored.RequesterId);
        Assert.Equal(ready.Mode, restored.Mode);
        Assert.Equal(ready.SourceDigest, restored.SourceDigest);
        Assert.Equal(ready.ExpiresAtUtc, restored.ExpiresAtUtc);
        Assert.Equal(ready.State, restored.State);
        Assert.Equal(ready.VersionNo, restored.VersionNo);
        Assert.Equal(ready.AttemptCount, restored.AttemptCount);
        Assert.Equal(token, restored.CompletedClaimToken);
        Assert.Equal(Now, restored.CompletedAtUtc);
        Assert.Equal(ready.Artifacts.ToArray(), restored.Artifacts.ToArray());
        Assert.Null(restored.ClaimToken);
        Assert.Null(restored.ClaimExpiresAtUtc);
        Assert.False(restored.OwnsClaim(token, Now));
        Assert.Null(restored.TryClaim(Now, TimeSpan.FromMinutes(1)));
        Assert.Null(SurveyFeedbackExportExecution.RestorePending(request, ready.State,
            ready.VersionNo, ready.AttemptCount, null, null, Now));
    }

    [Fact]
    public void CompletedTerminalCheckpointsRetainManifestOnlyForCleanup()
    {
        var request = Request();
        var claimed = Assert.IsType<SurveyFeedbackExportExecution>(
            SurveyFeedbackExportExecution.Queue(request, Now).TryClaim(Now, TimeSpan.FromMinutes(2)));
        var token = claimed.ClaimToken!.Value;
        var ready = Assert.IsType<SurveyFeedbackExportExecution>(claimed.TryComplete(token, Now, Manifest(claimed)));
        var revoked = Assert.IsType<SurveyFeedbackExportExecution>(ready.TryRevoke(Now.AddMinutes(1)));
        var expired = Assert.IsType<SurveyFeedbackExportExecution>(ready.TryExpire(request.ExpiresAtUtc));

        foreach (var terminal in new[] { revoked, expired })
        {
            Assert.Equal(token, terminal.CompletedClaimToken);
            Assert.Equal(Now, terminal.CompletedAtUtc);
            var restored = Assert.IsType<SurveyFeedbackExportExecution>(SurveyFeedbackExportExecution.RestoreCompleted(
                request, terminal.State, terminal.VersionNo, terminal.AttemptCount, token, Now,
                terminal.LastTransitionAtUtc, terminal.Artifacts));
            Assert.Equal(terminal.State, restored.State);
            Assert.Equal(terminal.LastTransitionAtUtc, restored.LastTransitionAtUtc);
            Assert.Equal(terminal.Artifacts.ToArray(), restored.Artifacts.ToArray());
            Assert.Equal(token, restored.CompletedClaimToken);
            Assert.Equal(Now, restored.CompletedAtUtc);
            Assert.Null(restored.ClaimToken);
            Assert.False(restored.OwnsClaim(token, terminal.LastTransitionAtUtc));
            Assert.Null(restored.TryClaim(terminal.LastTransitionAtUtc, TimeSpan.FromMinutes(1)));
        }
    }

    [Fact]
    public void CompletedCheckpointRejectsUncommittedOrInconsistentIdentityAndManifest()
    {
        var request = Request();
        var claimed = Assert.IsType<SurveyFeedbackExportExecution>(
            SurveyFeedbackExportExecution.Queue(request, Now).TryClaim(Now, TimeSpan.FromMinutes(2)));
        var token = claimed.ClaimToken!.Value;
        var manifest = Manifest(claimed);
        var ready = Assert.IsType<SurveyFeedbackExportExecution>(claimed.TryComplete(token, Now, manifest));
        var version = ready.VersionNo;
        var attempts = ready.AttemptCount;
        var readyState = SurveyFeedbackExportExecutionState.Ready;

        Assert.Null(SurveyFeedbackExportExecution.RestoreCompleted(
            request, SurveyFeedbackExportExecutionState.Building, version, attempts, token, Now, Now, manifest));
        Assert.Null(SurveyFeedbackExportExecution.RestoreCompleted(
            request, readyState, version, 0, token, Now, Now, manifest));
        Assert.Null(SurveyFeedbackExportExecution.RestoreCompleted(
            request, readyState, version - 1, attempts, token, Now, Now, manifest));
        Assert.Null(SurveyFeedbackExportExecution.RestoreCompleted(
            request, readyState, version, attempts, Guid.Empty, Now, Now, manifest));
        Assert.Null(SurveyFeedbackExportExecution.RestoreCompleted(
            request, readyState, version, attempts, Guid.NewGuid(), Now, Now, manifest));
        Assert.Null(SurveyFeedbackExportExecution.RestoreCompleted(
            request, readyState, version, attempts, token, request.ExpiresAtUtc, request.ExpiresAtUtc, manifest));
        Assert.Null(SurveyFeedbackExportExecution.RestoreCompleted(
            request, readyState, version, attempts, token, Now, Now.AddMinutes(1), manifest));
        Assert.Null(SurveyFeedbackExportExecution.RestoreCompleted(
            request, SurveyFeedbackExportExecutionState.Revoked, version, attempts, token, Now, Now, manifest));
        Assert.Null(SurveyFeedbackExportExecution.RestoreCompleted(
            request, SurveyFeedbackExportExecutionState.Expired, version + 1, attempts, token, Now, Now, manifest));
        Assert.Null(SurveyFeedbackExportExecution.RestoreCompleted(
            request, readyState, version, attempts, token, Now, Now, manifest[..3]));
        Assert.Null(SurveyFeedbackExportExecution.RestoreCompleted(
            request, readyState, version, attempts, token, Now, Now, [manifest[0], manifest[0], .. manifest[2..]]));
        Assert.Null(SurveyFeedbackExportExecution.RestoreCompleted(
            request, readyState, version, attempts, token, Now, Now,
            [manifest[0] with { TenantId = Guid.NewGuid() }, .. manifest[1..]]));
        Assert.Null(SurveyFeedbackExportExecution.RestoreCompleted(
            request, readyState, version, attempts, token, Now, Now,
            [manifest[0] with { SourceDigest = new string('B', 64) }, .. manifest[1..]]));
    }

    private static SurveyFeedbackExportRequest Request(Guid? tenant = null, string mode = "aggregate",
        string? digest = null, DateTimeOffset? expiry = null) =>
        SurveyFeedbackExportRequest.Prepare(Guid.NewGuid(), tenant ?? Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(),
            mode, "[\"questionLabel\"]", digest ?? SourceDigest, "synthetic-request", expiry ?? Now.AddMinutes(30));

    private static SurveyFeedbackExportExecution Queue() => SurveyFeedbackExportExecution.Queue(Request(), Now);

    private static SurveyFeedbackExportExecution Claim() =>
        Assert.IsType<SurveyFeedbackExportExecution>(Queue().TryClaim(Now, TimeSpan.FromMinutes(2)));

    private static SurveyFeedbackExportArtifactManifest[] Manifest(SurveyFeedbackExportExecution claimed) =>
        Enum.GetValues<SurveyFeedbackExportArtifactFormat>().Select(format => new SurveyFeedbackExportArtifactManifest(
            claimed.TenantId, claimed.ExportRequestId, claimed.ClaimToken!.Value, format, Guid.NewGuid(),
            100, new string('C', 64), claimed.SourceDigest)).ToArray();
}
