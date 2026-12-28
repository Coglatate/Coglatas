using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Coglatas.Domain.Common;

namespace Coglatas.Domain.Entities;

public sealed class SurveyBranchReviewSnapshot : Entity, ITenantEntity
{
    public const int CurrentFormatVersion = 1;
    public const int MaximumSnapshotBytes = 4 * 1024 * 1024;

    private SurveyBranchReviewSnapshot() { }

    public Guid TenantId { get; private init; }
    Guid ITenantEntity.TenantId
    {
        get => TenantId;
        set
        {
            if (value != TenantId)
                throw new InvalidOperationException("Tenant identity is immutable.");
        }
    }

    public Guid FormDefinitionId { get; private init; }
    public Guid SourceDraftId { get; private init; }
    public long SourceDraftRevision { get; private init; }
    public DateTimeOffset CreatedAtUtc { get; private init; }
    public int FormatVersion { get; private init; }
    public string SnapshotJson { get; private init; } = string.Empty;
    public string Digest { get; private set; } = string.Empty;

    public static SurveyBranchReviewSnapshot Freeze(FormDefinition form, SurveyQuestionDraft draft, DateTimeOffset now)
    {
        if (form.Id != draft.FormDefinitionId || form.TenantId != draft.TenantId || draft.SurveyTargetId is not null ||
            draft.ArchivedAtUtc is not null || draft.Revision <= 0)
            throw new ArgumentException("The source must be a current common survey draft.");

        var fields = draft.ReadQuestions().Select(question => question.Field).ToArray();
        var sections = draft.ReadSections().ToArray();
        SurveySections.Validate(sections, fields, publishing: true);
        var branch = draft.CompileSavedBranchRules()
            ?? throw new ArgumentException("Save branch rules before creating a review snapshot.");
        var payload = SurveySchemaSnapshot.WritePart(new Snapshot(fields, sections, JsonSerializer.Deserialize<JsonElement>(branch.Json)));
        RequireBounds(payload);
        var snapshot = new SurveyBranchReviewSnapshot
        {
            TenantId = form.TenantId,
            FormDefinitionId = form.Id,
            SourceDraftId = draft.Id,
            SourceDraftRevision = draft.Revision,
            CreatedAtUtc = now.ToUniversalTime(),
            FormatVersion = CurrentFormatVersion,
            SnapshotJson = payload,
        };
        snapshot.Digest = snapshot.ComputeDigest();
        return snapshot;
    }

    public (IReadOnlyList<SurveyField> Fields, IReadOnlyList<SurveySection> Sections, SurveyBranchSnapshot Branch) Read()
    {
        if (FormatVersion != CurrentFormatVersion)
            throw new InvalidOperationException("The branch review snapshot format is unsupported.");
        RequireBounds(SnapshotJson);
        if (!string.Equals(Digest, ComputeDigest(), StringComparison.Ordinal))
            throw new InvalidOperationException("The branch review snapshot could not be verified.");
        var snapshot = SurveySchemaSnapshot.ReadPart<Snapshot>(SnapshotJson);
        if (snapshot.Fields is not { } fields || snapshot.Sections is not { } sections ||
            snapshot.Layout.ValueKind != JsonValueKind.Object)
            throw new InvalidOperationException("The branch review snapshot is incomplete.");
        SurveySections.Validate(sections, fields, publishing: true);
        return (fields, sections, SurveyBranchSnapshot.ReadForReviewedDraft(snapshot.Layout.GetRawText(), fields));
    }

    public (SurveyBranchSnapshot Branch, string Digest) VerifyComposition(
        SurveyTarget target, PublishedSurveySchema publication, FormVersion common, TargetQuestionSetVersion additional,
        bool allowPublicBranch = false, FormVersion? previousCommon = null, TargetQuestionSetVersion? previousAdditional = null)
    {
        var currentCommon = previousCommon ?? common;
        var currentAdditional = previousAdditional ?? additional;
        if (TenantId != target.TenantId || FormDefinitionId != target.FormDefinitionId ||
            target.PublishedSchemaId != publication.Id || publication.TenantId != target.TenantId ||
            publication.SurveyTargetId != target.Id || publication.FormDefinitionId != FormDefinitionId ||
            (publication.BranchSnapshotJson is not null && (!allowPublicBranch || publication.PublicBranchGraphVersionId is null)) ||
            (publication.BranchSnapshotJson is null && publication.PublicBranchGraphVersionId is not null) ||
            currentCommon.Id != publication.FormVersionId || currentAdditional.Id != publication.TargetQuestionSetVersionId ||
            currentCommon.TenantId != target.TenantId || currentCommon.FormDefinitionId != FormDefinitionId ||
            currentAdditional.TenantId != target.TenantId || currentAdditional.SurveyTargetId != target.Id ||
            common.TenantId != target.TenantId || common.FormDefinitionId != FormDefinitionId ||
            additional.TenantId != target.TenantId || additional.SurveyTargetId != target.Id ||
            common.Number < currentCommon.Number || additional.Number < currentAdditional.Number ||
            ((common.Id != currentCommon.Id || additional.Id != currentAdditional.Id) && publication.PublicBranchGraphVersionId is null))
            throw new ArgumentException("The reviewed branch must match the target's current publication.");

        PublishedSurveySchema.ReadBranchSnapshot(currentCommon.SnapshotJson, currentAdditional.SnapshotJson,
            publication.BranchSnapshotJson, publication.SchemaDigest);
        if (publication.AppearanceSnapshotJson is { } appearance)
            PublishedSurveyAppearance.ReadSnapshot(target, publication, appearance);

        var branch = ReadForCommonVersion(common);
        var additionalFields = SurveySchemaSnapshot.ReadPart<SurveyField[]>(additional.SnapshotJson);
        var composition = branch.AppendLinearFields(additionalFields);
        return (composition, PublishedSurveySchema.ComputeDigest(common.SnapshotJson, additional.SnapshotJson, composition));
    }

    internal SurveyBranchSnapshot ReadForCommonVersion(FormVersion common)
    {
        if (TenantId != common.TenantId || FormDefinitionId != common.FormDefinitionId)
            throw new ArgumentException("The frozen review and common version must belong to the same survey form.");

        var (fields, _, branch) = Read();
        if (!string.Equals(SurveySchemaSnapshot.Write(fields), common.SnapshotJson, StringComparison.Ordinal))
            throw new ArgumentException("The frozen common questions do not match the pinned common version.");
        return branch;
    }

    private string ComputeDigest()
    {
        var input = string.Create(CultureInfo.InvariantCulture,
            $"aq.common-branch-review/{FormatVersion}\n{TenantId:D}\n{FormDefinitionId:D}\n{SourceDraftId:D}\n{SourceDraftRevision}\n{SnapshotJson}");
        return Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(input)));
    }

    private static void RequireBounds(string payload)
    {
        if (Encoding.UTF8.GetByteCount(payload) is 0 or > MaximumSnapshotBytes)
            throw new ArgumentException("The branch review snapshot exceeds its size limit.");
    }

    private sealed record Snapshot(SurveyField[] Fields, SurveySection[] Sections, JsonElement Layout);
}
