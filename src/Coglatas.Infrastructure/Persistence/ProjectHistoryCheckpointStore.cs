using System.Collections.Immutable;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Coglatas.Application.ProjectIde.Runtime;
using Coglatas.Domain.ProjectIde;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Infrastructure.Persistence;

/// <summary>Trusted Branch head lookup supplied by explicit history composition.</summary>
public interface IProjectHistoryHeadReader
{
    ValueTask<RevisionRef?> ReadAsync(BranchRef branch, CancellationToken cancellationToken);
}

/// <summary>Loads bounded retained checkpoints from the current development Tenant.</summary>
public sealed class ProjectHistoryCheckpointStore(AppDbContext database, IProjectHistoryHeadReader heads) : IProjectHistoryRuntimeStore
{
    private static readonly JsonSerializerOptions ParentOptions = new()
    {
        RespectRequiredConstructorParameters = true,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow
    };

    public async ValueTask<ProjectHistoryWindow?> CaptureAsync(IReadOnlyList<ProjectHistorySource> sources, RevisionRef? requiredHead,
        CancellationToken cancellationToken)
    {
        if (!await HeadMatchesAsync(requiredHead, cancellationToken))
            return null;

        var records = await ReadMetadataAsync(sources, cancellationToken);
        if (records is null)
            return null;

        if (requiredHead is not null && !await ResolveHistoryAsync(records, requiredHead, cancellationToken))
            return null;

        return new ProjectHistoryWindow(VersionOf(records), records.Values.Select(record => record.Identity));
    }

    public async ValueTask<IReadOnlyList<ProjectHistoryStoredSource>?> LoadAsync(ProjectHistoryWindow window, CancellationToken cancellationToken)
    {
        var metadata = await ReadMetadataAsync(window.Sources, cancellationToken);
        if (metadata is null || VersionOf(metadata) != window.Version)
            return null;

        var results = new List<ProjectHistoryStoredSource>(metadata.Count);
        var remainingSourceBytes = ProjectSourceHistory.MaximumStoredBytes;
        var remainingInputBytes = ProjectSourceHistory.MaximumStoredBytes;
        foreach (var (revision, record) in metadata)
        {
            var tenant = revision.Branch.TenantId.Value;
            if (database.ActiveTenantId != tenant)
                return null;

            var project = revision.Branch.ProjectId.Value;
            var branch = revision.Branch.BranchId.Value;
            var row = await database.Database.SqlQuery<CheckpointBody>($"""
                SELECT "SourceBytes", "InputBytes" FROM projectide_development.projectide_history_checkpoints
                WHERE "TenantId" = {tenant} AND "ProjectId" = {project} AND "BranchId" = {branch}
                  AND "RevisionId" = {revision.RevisionId.Value} AND "VersionId" = {record.Version}
                  AND "DeletedAtUtc" IS NULL AND octet_length("SourceBytes") <= {remainingSourceBytes}
                  AND ("InputBytes" IS NULL OR octet_length("InputBytes") <= {remainingInputBytes})
                """).SingleOrDefaultAsync(cancellationToken);
            if (row?.SourceBytes is null)
                return null;

            remainingSourceBytes -= row.SourceBytes.Length;
            remainingInputBytes -= row.InputBytes?.Length ?? 0;
            try
            {
                var source = ReadCanonical(row.SourceBytes);
                var input = row.InputBytes is null ? null : ReadCanonical(row.InputBytes);
                results.Add(new(ProjectHistoryRevision.MaterializedCheckpoint(revision, record.Sequence, record.Identity.SourceDigest,
                    source, record.Parents, cancellationToken), input));
            }
            catch (FormatException) { return null; }
            catch (ArgumentException) { return null; }
        }
        // A different row may have been tombstoned after its individual body read.
        // Revalidate the complete captured roster before releasing any of the bodies.
        return await IsCurrentAsync(window, null, cancellationToken) ? results.ToImmutableList() : null;
    }

    public async ValueTask<bool> IsCurrentAsync(ProjectHistoryWindow window, RevisionRef? requiredHead, CancellationToken cancellationToken)
    {
        if (!await HeadMatchesAsync(requiredHead, cancellationToken) || database.ActiveTenantId is not { } tenant ||
            window.Sources.Count is 0 or > ProjectSourceHistory.MaximumRecords ||
            window.Sources.Any(source => source.Revision.Branch.TenantId.Value != tenant))
            return false;

        var expected = JsonSerializer.Serialize(window.Sources.Select(source => new
        {
            ProjectId = source.Revision.Branch.ProjectId.Value,
            BranchId = source.Revision.Branch.BranchId.Value,
            RevisionId = source.Revision.RevisionId.Value,
            Context = source.Context.Data.CanonicalText,
            SourceDigest = source.SourceDigest.Value,
            InputDigest = source.InputDigest.Value
        }));
        // Check the complete window in one database statement so its members share one visibility snapshot.
        var retained = await database.Database.SqlQuery<CheckpointVersion>($"""
            SELECT checkpoint."BranchId", checkpoint."RevisionId", checkpoint."VersionId"
            FROM projectide_development.projectide_history_checkpoints AS checkpoint
            JOIN jsonb_to_recordset(CAST({expected} AS jsonb)) AS expected
                ("ProjectId" uuid, "BranchId" uuid, "RevisionId" uuid, "Context" text, "SourceDigest" text, "InputDigest" text)
                ON checkpoint."ProjectId" = expected."ProjectId"
               AND checkpoint."BranchId" = expected."BranchId"
               AND checkpoint."RevisionId" = expected."RevisionId"
               AND checkpoint."Context" = expected."Context"
               AND checkpoint."SourceDigest" = expected."SourceDigest"
               AND checkpoint."InputDigest" = expected."InputDigest"
            WHERE checkpoint."TenantId" = {tenant} AND checkpoint."DeletedAtUtc" IS NULL
            """).ToListAsync(cancellationToken);
        return retained.Count == window.Sources.Count && database.ActiveTenantId == tenant &&
            VersionOf(retained.Select(row => (row.BranchId, row.RevisionId, row.VersionId))) == window.Version;
    }

    public async Task<bool> DeleteAsync(ProjectHistorySource source, Func<CancellationToken, Task<bool>> reauthorize,
        CancellationToken cancellationToken)
    {
        var revision = source.Revision;
        var branch = revision.Branch;
        var tenant = branch.TenantId.Value;
        if (!database.Database.IsNpgsql() || database.ActiveTenantId != tenant)
            return false;

        await using var transaction = await database.Database.BeginTransactionAsync(cancellationToken);
        var changed = await database.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE projectide_development.projectide_history_checkpoints
            SET "SourceBytes" = NULL, "InputBytes" = NULL, "DeletedAtUtc" = statement_timestamp()
            WHERE "TenantId" = {tenant} AND "ProjectId" = {branch.ProjectId.Value} AND "BranchId" = {branch.BranchId.Value}
              AND "RevisionId" = {revision.RevisionId.Value} AND "Context" = {source.Context.Data.CanonicalText}
              AND "SourceDigest" = {source.SourceDigest.Value} AND "InputDigest" = {source.InputDigest.Value}
              AND "DeletedAtUtc" IS NULL
            """, cancellationToken);
        if (changed != 1 || !await reauthorize(cancellationToken) || database.ActiveTenantId != tenant)
            return false;

        await transaction.CommitAsync(cancellationToken);
        return true;
    }

    private async Task<bool> HeadMatchesAsync(RevisionRef? requiredHead, CancellationToken cancellationToken) =>
        requiredHead is null || (database.ActiveTenantId == requiredHead.Branch.TenantId.Value &&
            requiredHead == await heads.ReadAsync(requiredHead.Branch, cancellationToken));

    private async Task<Dictionary<RevisionRef, Checkpoint>?> ReadMetadataAsync(IReadOnlyList<ProjectHistorySource> sources,
        CancellationToken cancellationToken)
    {
        if (sources.Count is 0 or > ProjectSourceHistory.MaximumRecords)
            return null;

        var result = new Dictionary<RevisionRef, Checkpoint>();
        var remainingBytes = ProjectSourceHistory.MaximumStoredBytes;
        foreach (var expected in sources)
        {
            var record = await FindAsync(expected.Revision, cancellationToken);
            if (record?.Identity != expected)
                return null;
            if (result.TryAdd(expected.Revision, record))
                remainingBytes -= ContextBytes(record);
            if (remainingBytes < 0)
                return null;
        }
        return result;
    }

    private async Task<bool> ResolveHistoryAsync(Dictionary<RevisionRef, Checkpoint> records, RevisionRef requiredHead,
        CancellationToken cancellationToken)
    {
        var requested = records.Keys.ToHashSet();
        if (!requested.Contains(requiredHead) || requested.Any(revision => revision.Branch != requiredHead.Branch) ||
            records.Count > ProjectSourceHistory.MaximumReconstructionDepth)
            return false;

        var oldestRequestedSequence = records.Values.Min(record => record.Sequence);
        var remainingBytes = ProjectSourceHistory.MaximumStoredBytes - records.Values.Sum(ContextBytes);
        if (remainingBytes < 0)
            return false;

        var visited = new HashSet<RevisionRef>();
        var pending = new Stack<RevisionRef>();
        pending.Push(requiredHead);
        // Preserve the original total lineage-record budget, even for a merge DAG.
        // The oldest requested checkpoint is the proof boundary, not a demand
        // to reconstruct already compacted ancestry preceding the request.
        while (pending.TryPop(out var current))
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (!visited.Add(current))
                continue;
            var checkpoint = records[current];
            if (checkpoint.Parents.Contains(current) || checkpoint.Parents.Distinct().Count() != checkpoint.Parents.Count ||
                checkpoint.Parents.Any(parent => parent.Branch != requiredHead.Branch))
                return false;

            foreach (var parent in checkpoint.Parents)
            {
                cancellationToken.ThrowIfCancellationRequested();
                if (records.TryGetValue(parent, out var known) && known.Sequence >= checkpoint.Sequence)
                    return false;
                if (checkpoint.Sequence <= oldestRequestedSequence)
                    continue;

                if (!records.TryGetValue(parent, out var parentRecord))
                {
                    if (records.Count >= ProjectSourceHistory.MaximumReconstructionDepth)
                        return false;
                    parentRecord = await FindAsync(parent, cancellationToken);
                    if (parentRecord is null)
                        return false;
                    remainingBytes -= ContextBytes(parentRecord);
                    if (remainingBytes < 0)
                        return false;
                    records.Add(parent, parentRecord);
                }
                // Strictly decreasing same-Branch sequence refuses cycles while
                // allowing a shared ancestor to be visited just once.
                if (parentRecord.Sequence >= checkpoint.Sequence)
                    return false;
                pending.Push(parent);
            }
        }
        return requested.IsSubsetOf(visited);
    }

    private async Task<Checkpoint?> FindAsync(RevisionRef revision, CancellationToken cancellationToken)
    {
        var tenant = revision.Branch.TenantId.Value;
        if (database.ActiveTenantId != tenant)
            return null;

        var row = await database.Database.SqlQuery<CheckpointMetadata>($"""
            SELECT "VersionId", "BranchSequence", "Context", "SourceDigest", "InputDigest", CAST("Parents" AS text) AS "Parents"
            FROM projectide_development.projectide_history_checkpoints
            WHERE "TenantId" = {tenant} AND "ProjectId" = {revision.Branch.ProjectId.Value}
              AND "BranchId" = {revision.Branch.BranchId.Value} AND "RevisionId" = {revision.RevisionId.Value}
              AND "DeletedAtUtc" IS NULL AND octet_length(CAST("Parents" AS text)) <= 2048
            """).SingleOrDefaultAsync(cancellationToken);
        if (row is null || row.VersionId == Guid.Empty)
            return null;

        try
        {
            var context = SourceRevisionContext.Parse(SourceJson.Parse(row.Context));
            if (context.CommittedRevision != revision || context.Data.CanonicalText != row.Context)
                return null;
            var parents = JsonSerializer.Deserialize<ParentLink?[]>(row.Parents, ParentOptions);
            if (parents is null || parents.Length > 8 || parents.Any(parent => parent is null))
                return null;
            var exactParents = parents.Select(parent => new RevisionRef(
                new BranchRef(revision.Branch.TenantId, revision.Branch.ProjectId, new BranchId(parent!.BranchId)),
                new RevisionId(parent.RevisionId))).ToArray();
            return new(row.VersionId, row.BranchSequence, new(context, Digest(row.SourceDigest), Digest(row.InputDigest)), exactParents);
        }
        catch (FormatException) { return null; }
        catch (ArgumentException) { return null; }
        catch (JsonException) { return null; }
        catch (UnsupportedSourceException) { return null; }
    }

    private static ContentDigest Digest(string value) => ContentDigest.Parse(SourceJson.Parse($$"""{"algorithm":"sha-256","value":"{{value}}"}"""));
    private static int ContextBytes(Checkpoint record) => Encoding.UTF8.GetByteCount(record.Identity.Context.Data.CanonicalText);

    private static SourceJson ReadCanonical(byte[] bytes)
    {
        var value = SourceJson.Parse(bytes);
        if (!value.ToCanonicalBytes().AsSpan().SequenceEqual(bytes))
            throw new FormatException("History body is not canonical.");
        return value;
    }

    private static Guid VersionOf(Dictionary<RevisionRef, Checkpoint> records) => VersionOf(records.Values.Select(record =>
        (record.Identity.Revision.Branch.BranchId.Value, record.Identity.Revision.RevisionId.Value, record.Version)));

    private static Guid VersionOf(IEnumerable<(Guid BranchId, Guid RevisionId, Guid Version)> records)
    {
        var version = string.Join('\n', records.Select(record => string.Join('/', record.BranchId, record.RevisionId, record.Version))
            .Order(StringComparer.Ordinal));
        return new Guid(SHA256.HashData(Encoding.UTF8.GetBytes(version)).AsSpan(0, 16));
    }

    private sealed record Checkpoint(Guid Version, long Sequence, ProjectHistorySource Identity, IReadOnlyList<RevisionRef> Parents);
    private sealed record ParentLink(Guid BranchId, Guid RevisionId);

    private sealed record CheckpointMetadata(Guid VersionId, long BranchSequence, string Context, string SourceDigest,
        string InputDigest, string Parents);

    private sealed record CheckpointBody(byte[]? SourceBytes, byte[]? InputBytes);

    private sealed record CheckpointVersion(Guid BranchId, Guid RevisionId, Guid VersionId);
}
