using Coglatas.Domain.Common;

namespace Coglatas.Domain.Entities;

/// <summary>One immutable revision of the isolated Test publication selection.</summary>
public sealed class SurveyTestPublicationBinding : Entity, ITenantEntity
{
    private SurveyTestPublicationBinding() { }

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

    public Guid SurveyTargetId { get; private init; }
    public Guid FormDefinitionId { get; private init; }
    public Guid CommonVersionId { get; private init; }
    public Guid LinearPublicationId { get; private init; }
    public Guid BranchGraphVersionId { get; private init; }
    public Guid PublishedByUserId { get; private init; }
    public long Revision { get; private init; }
    public string SchemaDigest { get; private init; } = string.Empty;
    public DateTimeOffset PublishedAtUtc { get; private init; }

    public static SurveyTestPublicationBinding Pin(SurveyTarget target, PublishedSurveySchema linear,
        FormVersion common, TargetQuestionSetVersion additional, SurveyCommonBranchGraphVersion graph,
        SurveyBranchReviewSnapshot review, string expectedSchemaDigest, SurveyTestPublicationBinding? previous,
        Guid actorId, DateTimeOffset now)
    {
        ArgumentOutOfRangeException.ThrowIfEqual(actorId, Guid.Empty);
        if (graph.TenantId != target.TenantId || graph.FormDefinitionId != target.FormDefinitionId ||
            graph.CommonVersionId != common.Id || graph.SnapshotId != review.Id ||
            !string.Equals(graph.SnapshotDigest, review.Digest, StringComparison.Ordinal) ||
            now < graph.CreatedAtUtc || now < linear.PublishedAtUtc)
            throw new ArgumentException("The reviewed graph must match the exact common version.");

        if (previous is not null && (previous.TenantId != target.TenantId || previous.SurveyTargetId != target.Id ||
            now < previous.PublishedAtUtc))
            throw new ArgumentException("A new binding must follow this target's current Test binding.");

        var composition = review.VerifyComposition(target, linear, common, additional);
        if (!string.Equals(composition.Digest, expectedSchemaDigest, StringComparison.Ordinal))
            throw new ArgumentException("The reviewed composition digest does not match.");

        var componentFields = common.Fields.OrderBy(field => field.SortOrder)
            .Concat(additional.Fields.OrderBy(field => field.SortOrder)).ToArray();
        if (!linear.Fields.OrderBy(field => field.SortOrder).Select(field => field.FormFieldDefinitionId)
                .SequenceEqual(componentFields.Select(field => field.Id)))
            throw new ArgumentException("The component field identities do not match the linear publication.");

        composition.Branch.RequirePublishedFields(componentFields.Select(field => field.ToSurveyField()).ToArray());
        return new SurveyTestPublicationBinding
        {
            TenantId = target.TenantId,
            SurveyTargetId = target.Id,
            FormDefinitionId = target.FormDefinitionId,
            CommonVersionId = common.Id,
            LinearPublicationId = linear.Id,
            BranchGraphVersionId = graph.Id,
            PublishedByUserId = actorId,
            Revision = checked((previous?.Revision ?? 0) + 1),
            SchemaDigest = composition.Digest,
            PublishedAtUtc = now.ToUniversalTime()
        };
    }
}
