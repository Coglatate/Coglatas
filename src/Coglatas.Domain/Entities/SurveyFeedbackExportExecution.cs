namespace Coglatas.Domain.Entities;

public enum SurveyFeedbackExportExecutionState
{
    Queued = 0,
    Building = 1,
    Ready = 2,
    Failed = 3,
    Cancelled = 4,
    Revoked = 5,
    Expired = 6
}

public enum SurveyFeedbackExportArtifactFormat
{
    Csv = 0,
    Json = 1,
    Xlsx = 2,
    Pdf = 3
}

/// <summary>
/// Metadata for an artifact produced by one execution claim. It is not a
/// download grant, an authorization decision, or a storage path.
/// </summary>
public sealed record SurveyFeedbackExportArtifactManifest(
    Guid TenantId,
    Guid ExportRequestId,
    Guid ClaimToken,
    SurveyFeedbackExportArtifactFormat Format,
    Guid ArtifactId,
    long ContentLength,
    string ContentSha256,
    string SourceDigest);

/// <summary>
/// Inactive, immutable execution state for an existing feedback export request.
/// A persistence adapter must condition every transition on VersionNo, commit
/// manifests and readiness together, and recheck authorization at execution
/// and delivery. This model does not register a worker or expose artifacts.
/// </summary>
public sealed record SurveyFeedbackExportExecution
{
    private SurveyFeedbackExportExecution() { }

    public Guid TenantId { get; private init; }
    public Guid ExportRequestId { get; private init; }
    public Guid? PresentationId { get; private init; }
    public Guid? WorkspaceSurveyPublicationId { get; private init; }
    public Guid? FormVersionId { get; private init; }
    public Guid RequesterId { get; private init; }
    public string Mode { get; private init; } = "";
    public string SourceDigest { get; private init; } = "";
    public DateTimeOffset ExpiresAtUtc { get; private init; }
    public SurveyFeedbackExportExecutionState State { get; private init; }
    public Guid? ClaimToken { get; private init; }
    public DateTimeOffset? ClaimExpiresAtUtc { get; private init; }
    public Guid? CompletedClaimToken { get; private init; }
    public DateTimeOffset? CompletedAtUtc { get; private init; }
    public DateTimeOffset LastTransitionAtUtc { get; private init; }
    public long VersionNo { get; private init; }
    public int AttemptCount { get; private init; }
    public IReadOnlyList<SurveyFeedbackExportArtifactManifest> Artifacts { get; private init; } = [];

    public static SurveyFeedbackExportExecution Queue(SurveyFeedbackExportRequest request, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(request);
        now = now.ToUniversalTime();
        if (!HasValidIdentity(request) || request.ExpiresAtUtc <= now)
            throw new ArgumentException("A current export request with a valid immutable identity is required.", nameof(request));

        return new SurveyFeedbackExportExecution
        {
            TenantId = request.TenantId,
            ExportRequestId = request.Id,
            PresentationId = request.PresentationId,
            WorkspaceSurveyPublicationId = request.WorkspaceSurveyPublicationId,
            FormVersionId = request.FormVersionId,
            RequesterId = request.RequesterId,
            Mode = request.Mode,
            SourceDigest = request.SourceDigest,
            ExpiresAtUtc = request.ExpiresAtUtc.ToUniversalTime(),
            State = SurveyFeedbackExportExecutionState.Queued,
            LastTransitionAtUtc = now,
            VersionNo = 1
        };
    }

    /// <summary>
    /// Rehydrate the inactive, pre-completion checkpoint. Ready and manifests
    /// require the separate durable reservation and completion transaction.
    /// Invalid persisted combinations fail closed rather than creating new work.
    /// </summary>
    public static SurveyFeedbackExportExecution? RestorePending(
        SurveyFeedbackExportRequest request, SurveyFeedbackExportExecutionState state,
        long versionNo, int attemptCount, Guid? claimToken, DateTimeOffset? claimExpiresAtUtc,
        DateTimeOffset lastTransitionAtUtc)
    {
        if (!HasValidIdentity(request) || versionNo < 1 || attemptCount < 0 ||
            attemptCount > versionNo - 1 ||
            state is not (SurveyFeedbackExportExecutionState.Queued or SurveyFeedbackExportExecutionState.Building or
                SurveyFeedbackExportExecutionState.Failed or SurveyFeedbackExportExecutionState.Cancelled or
                SurveyFeedbackExportExecutionState.Revoked or SurveyFeedbackExportExecutionState.Expired) ||
            (state != SurveyFeedbackExportExecutionState.Queued && versionNo == 1) ||
            (state == SurveyFeedbackExportExecutionState.Queued && attemptCount == 0 && versionNo != 1) ||
            (state == SurveyFeedbackExportExecutionState.Failed && attemptCount == 0) ||
            (state == SurveyFeedbackExportExecutionState.Expired
                ? lastTransitionAtUtc < request.ExpiresAtUtc
                : lastTransitionAtUtc >= request.ExpiresAtUtc))
            return null;

        if (state == SurveyFeedbackExportExecutionState.Building)
        {
            if (attemptCount == 0 || claimToken is null || claimToken == Guid.Empty ||
                claimExpiresAtUtc is null || claimExpiresAtUtc <= lastTransitionAtUtc ||
                claimExpiresAtUtc > request.ExpiresAtUtc)
                return null;
        }
        else if (claimToken is not null || claimExpiresAtUtc is not null)
        {
            return null;
        }

        return new SurveyFeedbackExportExecution
        {
            TenantId = request.TenantId,
            ExportRequestId = request.Id,
            PresentationId = request.PresentationId,
            WorkspaceSurveyPublicationId = request.WorkspaceSurveyPublicationId,
            FormVersionId = request.FormVersionId,
            RequesterId = request.RequesterId,
            Mode = request.Mode,
            SourceDigest = request.SourceDigest,
            ExpiresAtUtc = request.ExpiresAtUtc.ToUniversalTime(),
            State = state,
            ClaimToken = claimToken,
            ClaimExpiresAtUtc = claimExpiresAtUtc?.ToUniversalTime(),
            LastTransitionAtUtc = lastTransitionAtUtc.ToUniversalTime(),
            VersionNo = versionNo,
            AttemptCount = attemptCount
        };
    }

    /// <summary>
    /// Restore a previously committed complete manifest. The persistence adapter
    /// must supply the recorded completion identity and its matching reservation
    /// set from one consistent snapshot. Reservation alone does not establish
    /// completion, storage integrity, or delivery authority.
    /// </summary>
    public static SurveyFeedbackExportExecution? RestoreCompleted(
        SurveyFeedbackExportRequest request, SurveyFeedbackExportExecutionState state,
        long versionNo, int attemptCount, Guid completedClaimToken,
        DateTimeOffset completedAtUtc, DateTimeOffset lastTransitionAtUtc,
        IReadOnlyList<SurveyFeedbackExportArtifactManifest?> artifacts)
    {
        ArgumentNullException.ThrowIfNull(artifacts);
        if (!HasValidIdentity(request) || attemptCount <= 0 ||
            state is not (SurveyFeedbackExportExecutionState.Ready or
                SurveyFeedbackExportExecutionState.Revoked or SurveyFeedbackExportExecutionState.Expired) ||
            versionNo < (long)attemptCount + (state == SurveyFeedbackExportExecutionState.Ready ? 2 : 3) ||
            completedAtUtc >= request.ExpiresAtUtc || completedAtUtc > lastTransitionAtUtc ||
            (state == SurveyFeedbackExportExecutionState.Ready && completedAtUtc != lastTransitionAtUtc) ||
            (state == SurveyFeedbackExportExecutionState.Expired
                ? lastTransitionAtUtc < request.ExpiresAtUtc
                : lastTransitionAtUtc >= request.ExpiresAtUtc))
            return null;

        var manifest = ValidateManifest(request.TenantId, request.Id, request.SourceDigest,
            completedClaimToken, artifacts);
        if (manifest is null)
            return null;

        return new SurveyFeedbackExportExecution
        {
            TenantId = request.TenantId,
            ExportRequestId = request.Id,
            PresentationId = request.PresentationId,
            WorkspaceSurveyPublicationId = request.WorkspaceSurveyPublicationId,
            FormVersionId = request.FormVersionId,
            RequesterId = request.RequesterId,
            Mode = request.Mode,
            SourceDigest = request.SourceDigest,
            ExpiresAtUtc = request.ExpiresAtUtc.ToUniversalTime(),
            State = state,
            CompletedClaimToken = completedClaimToken,
            CompletedAtUtc = completedAtUtc.ToUniversalTime(),
            LastTransitionAtUtc = lastTransitionAtUtc.ToUniversalTime(),
            VersionNo = versionNo,
            AttemptCount = attemptCount,
            Artifacts = manifest
        };
    }

    private static bool HasValidIdentity(SurveyFeedbackExportRequest request) =>
        request.Id != Guid.Empty && request.TenantId != Guid.Empty &&
        request.HasValidSource && request.RequesterId != Guid.Empty &&
        request.Mode is "aggregate" or "detail" && IsSha256(request.SourceDigest);

    public SurveyFeedbackExportExecution? TryClaim(DateTimeOffset now, TimeSpan lease)
    {
        ArgumentOutOfRangeException.ThrowIfLessThanOrEqual(lease, TimeSpan.Zero);
        now = now.ToUniversalTime();
        if (!CanAdvance(now) || State is not (SurveyFeedbackExportExecutionState.Queued or SurveyFeedbackExportExecutionState.Building) ||
            (State == SurveyFeedbackExportExecutionState.Building && ClaimExpiresAtUtc > now))
            return null;

        return this with
        {
            State = SurveyFeedbackExportExecutionState.Building,
            ClaimToken = Guid.NewGuid(),
            ClaimExpiresAtUtc = BoundedLeaseEnd(now, lease),
            LastTransitionAtUtc = now,
            VersionNo = checked(VersionNo + 1),
            AttemptCount = checked(AttemptCount + 1)
        };
    }

    public bool OwnsClaim(Guid token, DateTimeOffset now) =>
        token != Guid.Empty && CanAdvance(now) && State == SurveyFeedbackExportExecutionState.Building &&
        ClaimToken == token && ClaimExpiresAtUtc > now;

    public SurveyFeedbackExportExecution? TryRenewClaim(Guid token, DateTimeOffset now, TimeSpan lease)
    {
        ArgumentOutOfRangeException.ThrowIfLessThanOrEqual(lease, TimeSpan.Zero);
        now = now.ToUniversalTime();
        if (!OwnsClaim(token, now))
            return null;
        var end = BoundedLeaseEnd(now, lease);
        if (end <= ClaimExpiresAtUtc)
            return null;

        return this with
        {
            ClaimExpiresAtUtc = end,
            LastTransitionAtUtc = now,
            VersionNo = checked(VersionNo + 1)
        };
    }

    public SurveyFeedbackExportExecution? TryComplete(
        Guid token, DateTimeOffset now, IReadOnlyList<SurveyFeedbackExportArtifactManifest?> artifacts)
    {
        ArgumentNullException.ThrowIfNull(artifacts);
        now = now.ToUniversalTime();
        if (!OwnsClaim(token, now))
            return null;

        var manifest = ValidateManifest(TenantId, ExportRequestId, SourceDigest, token, artifacts);
        if (manifest is null)
            return null;

        return Transition(SurveyFeedbackExportExecutionState.Ready, now) with
        {
            CompletedClaimToken = token,
            CompletedAtUtc = now,
            Artifacts = manifest
        };
    }

    private static IReadOnlyList<SurveyFeedbackExportArtifactManifest>? ValidateManifest(
        Guid tenantId, Guid requestId, string sourceDigest, Guid token,
        IReadOnlyList<SurveyFeedbackExportArtifactManifest?> artifacts)
    {
        if (token == Guid.Empty || artifacts.Count != 4)
            return null;

        var manifest = new List<SurveyFeedbackExportArtifactManifest>(4);
        foreach (var item in artifacts)
        {
            if (manifest.Count == 4 || item is null || item.TenantId != tenantId ||
                item.ExportRequestId != requestId || item.ClaimToken != token ||
                !Enum.IsDefined(item.Format) || item.ArtifactId == Guid.Empty || item.ContentLength <= 0 ||
                !IsSha256(item.ContentSha256) || !string.Equals(item.SourceDigest, sourceDigest, StringComparison.Ordinal))
                return null;

            manifest.Add(item);
        }

        if (manifest.Count != 4 || manifest.Select(item => item.Format).Distinct().Count() != 4 ||
            manifest.Select(item => item.ArtifactId).Distinct().Count() != 4)
            return null;

        return manifest.AsReadOnly();
    }

    public SurveyFeedbackExportExecution? TryReleaseForRetry(Guid token, DateTimeOffset now) =>
        OwnsClaim(token, now) ? Transition(SurveyFeedbackExportExecutionState.Queued, now) : null;

    public SurveyFeedbackExportExecution? TryFail(Guid token, DateTimeOffset now) =>
        OwnsClaim(token, now) ? Transition(SurveyFeedbackExportExecutionState.Failed, now) : null;

    public SurveyFeedbackExportExecution? TryFailExhausted(int maximumAttempts, DateTimeOffset now) =>
        maximumAttempts > 0 && AttemptCount >= maximumAttempts && CanAdvance(now) &&
        (State == SurveyFeedbackExportExecutionState.Queued ||
         (State == SurveyFeedbackExportExecutionState.Building && ClaimExpiresAtUtc <= now))
            ? Transition(SurveyFeedbackExportExecutionState.Failed, now)
            : null;

    // The caller is responsible for the current requester/operator authority.
    public SurveyFeedbackExportExecution? TryCancel(DateTimeOffset now) =>
        CanAdvance(now) && State is SurveyFeedbackExportExecutionState.Queued or SurveyFeedbackExportExecutionState.Building
            ? Transition(SurveyFeedbackExportExecutionState.Cancelled, now)
            : null;

    public SurveyFeedbackExportExecution? TryRevoke(DateTimeOffset now) =>
        CanAdvance(now) && IsLive ? Transition(SurveyFeedbackExportExecutionState.Revoked, now) : null;

    public SurveyFeedbackExportExecution? TryExpire(DateTimeOffset now) =>
        IsLive && now >= ExpiresAtUtc && now >= LastTransitionAtUtc
            ? Transition(SurveyFeedbackExportExecutionState.Expired, now)
            : null;

    private bool IsLive => State is SurveyFeedbackExportExecutionState.Queued or
        SurveyFeedbackExportExecutionState.Building or SurveyFeedbackExportExecutionState.Ready;

    private bool CanAdvance(DateTimeOffset now) => now >= LastTransitionAtUtc && now < ExpiresAtUtc;

    private DateTimeOffset BoundedLeaseEnd(DateTimeOffset now, TimeSpan lease) =>
        lease >= ExpiresAtUtc - now ? ExpiresAtUtc : now + lease;

    // Preserve completed manifest identities on revocation/expiry for later
    // restart-safe cleanup. Neither this state nor its manifest authorizes delivery.
    private SurveyFeedbackExportExecution Transition(SurveyFeedbackExportExecutionState state, DateTimeOffset now) =>
        this with
        {
            State = state,
            ClaimToken = null,
            ClaimExpiresAtUtc = null,
            LastTransitionAtUtc = now.ToUniversalTime(),
            VersionNo = checked(VersionNo + 1)
        };

    private static bool IsSha256(string value) => value is { Length: 64 } && value.All(Uri.IsHexDigit);
}
