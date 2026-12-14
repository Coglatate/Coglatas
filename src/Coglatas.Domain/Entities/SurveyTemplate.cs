using Coglatas.Domain.Common;

namespace Coglatas.Domain.Entities;

public enum SurveyTemplateScope { Personal, Workspace, Tenant }

public sealed class SurveyTemplate : Entity, ITenantEntity
{
    private SurveyTemplate() { }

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
    public SurveyTemplateScope Scope { get; private init; }
    public Guid ScopeId { get; private init; }
    public long Revision { get; private set; }
    public Guid PublishedVersionId { get; private set; }
    public string Title { get; private set; } = string.Empty;
    public DateTimeOffset? RetiredAtUtc { get; private set; }

    public static SurveyTemplate Create(Guid tenantId, SurveyTemplateScope scope, Guid scopeId)
    {
        if (tenantId == Guid.Empty || scopeId == Guid.Empty || !Enum.IsDefined(scope) ||
            (scope == SurveyTemplateScope.Tenant && scopeId != tenantId))
            throw new ArgumentException("A survey template needs a valid owning scope.");

        return new SurveyTemplate { TenantId = tenantId, Scope = scope, ScopeId = scopeId };
    }

    public SurveyTemplateVersion Publish(long expectedRevision, FormVersion source, string title, DateTimeOffset now)
    {
        if (RetiredAtUtc is not null)
            throw new InvalidOperationException("A retired template cannot publish a version.");
        if (source.TenantId != TenantId)
            throw new ArgumentException("The template source must belong to the same tenant.", nameof(source));
        ArgumentException.ThrowIfNullOrWhiteSpace(title);
        if (title.Length > 200 || title.Contains('\0'))
            throw new ArgumentException("A template title must contain at most 200 characters.", nameof(title));

        var revision = SurveyVersion.Next(Revision, expectedRevision);
        var version = SurveyTemplateVersion.Create(this, source, revision, title, now);
        Revision = revision;
        PublishedVersionId = version.Id;
        Title = version.Title;
        return version;
    }

    public void Retire(long expectedRevision, DateTimeOffset now)
    {
        if (RetiredAtUtc is not null)
            throw new InvalidOperationException("The template is already retired.");

        Revision = SurveyVersion.Next(Revision, expectedRevision);
        RetiredAtUtc = now.ToUniversalTime();
    }
}

public sealed class SurveyTemplateVersion : Entity, ITenantEntity
{
    private SurveyTemplateVersion() { }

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
    public Guid TemplateId { get; private init; }
    public Guid SourceFormVersionId { get; private init; }
    public long Number { get; private init; }
    public string Title { get; private init; } = string.Empty;
    public string SnapshotJson { get; private init; } = string.Empty;
    public DateTimeOffset PublishedAtUtc { get; private init; }

    internal static SurveyTemplateVersion Create(SurveyTemplate template, FormVersion source, long number,
        string title, DateTimeOffset now) =>
        new()
        {
            TenantId = template.TenantId, TemplateId = template.Id, SourceFormVersionId = source.Id,
            Number = number, Title = title.Trim(), SnapshotJson = source.SnapshotJson, PublishedAtUtc = now.ToUniversalTime()
        };

    public IReadOnlyList<SurveyField> ReadFields() => SurveySchemaSnapshot.ReadPart<SurveyField[]>(SnapshotJson);
}

public sealed class SurveyTemplateInstantiation : Entity, ITenantEntity
{
    private SurveyTemplateInstantiation() { }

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
    public Guid ActorId { get; private init; }
    public Guid IntentId { get; private init; }
    public Guid TemplateVersionId { get; private init; }
    public Guid FormId { get; private init; }

    public static SurveyTemplateInstantiation Record(FormDefinition form, SurveyTemplateVersion version, Guid intentId)
    {
        if (form.TenantId != version.TenantId || intentId == Guid.Empty)
            throw new ArgumentException("A template instantiation needs a valid intent in its tenant.");

        return new SurveyTemplateInstantiation
        {
            TenantId = form.TenantId, ActorId = form.CreatedByUserId, IntentId = intentId,
            TemplateVersionId = version.Id, FormId = form.Id
        };
    }
}
