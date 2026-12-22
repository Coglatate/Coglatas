using System.Text.Json;
using Coglatas.Domain.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Coglatas.Infrastructure.Persistence.Configurations;

public sealed class SurveyPublishedHeaderConfiguration : IEntityTypeConfiguration<SurveyPublishedHeader>
{
    public void Configure(EntityTypeBuilder<SurveyPublishedHeader> builder)
    {
        builder.ToTable("survey_published_headers", table =>
        {
            table.HasCheckConstraint("CK_survey_published_headers_representation",
                """octet_length("Representation") BETWEEN 1 AND 2097152""");
            table.HasCheckConstraint("CK_survey_published_headers_scope",
                """
                ("WorkspaceSurveyPublicationId" IS NOT NULL AND "SurveyTargetId" IS NULL AND "PublishedSurveySchemaId" IS NULL) OR
                ("WorkspaceSurveyPublicationId" IS NULL AND "SurveyTargetId" IS NOT NULL AND "PublishedSurveySchemaId" IS NOT NULL)
                """);
        });
        builder.ConfigureEntity();
        builder.Property(header => header.SourceClassification).HasConversion<string>().HasMaxLength(40).IsRequired();
        builder.Property(header => header.SourceContentSha256).HasMaxLength(64).IsRequired();
        builder.Property(header => header.RepresentationSha256).HasMaxLength(64).IsRequired();
        builder.Property(header => header.AlternativeText).HasMaxLength(500).IsRequired();
        builder.Property(header => header.Representation).IsRequired();
        builder.Property(header => header.Crop).HasConversion(
            crop => JsonSerializer.Serialize(crop, (JsonSerializerOptions?)null),
            json => JsonSerializer.Deserialize<FormDesignCrop>(json, (JsonSerializerOptions?)null)).HasColumnType("jsonb");
        builder.HasIndex(header => new { header.TenantId, header.WorkspaceSurveyPublicationId }).IsUnique()
            .HasFilter(""" "RevokedAtUtc" IS NULL """);
        builder.HasIndex(header => new { header.TenantId, header.SurveyTargetId }).IsUnique()
            .HasFilter(""" "SurveyTargetId" IS NOT NULL AND "RevokedAtUtc" IS NULL """);
        builder.HasOne<WorkspaceSurveyPublication>().WithMany()
            .HasForeignKey(header => new { header.WorkspaceSurveyPublicationId, header.TenantId, header.FormDefinitionId })
            .HasPrincipalKey(publication => new { WorkspaceSurveyPublicationId = publication.Id, publication.TenantId, publication.FormDefinitionId })
            .OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<FormVersion>().WithMany()
            .HasForeignKey(header => new { header.FormVersionId, header.TenantId, header.FormDefinitionId })
            .HasPrincipalKey(version => new { FormVersionId = version.Id, version.TenantId, version.FormDefinitionId })
            .OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<PublishedSurveySchema>().WithMany()
            .HasForeignKey(header => new { header.PublishedSurveySchemaId, header.TenantId, header.SurveyTargetId,
                header.FormDefinitionId, header.FormVersionId })
            .HasPrincipalKey(schema => new { schema.Id, schema.TenantId, schema.SurveyTargetId, schema.FormDefinitionId, schema.FormVersionId })
            .OnDelete(DeleteBehavior.Restrict);
        builder.HasIndex(header => new { header.TenantId, header.SourceFileObjectId });
    }
}
