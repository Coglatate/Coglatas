using Coglatas.Domain.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Coglatas.Infrastructure.Persistence.Configurations;

public sealed class SurveyTestPublicationBindingConfiguration : IEntityTypeConfiguration<SurveyTestPublicationBinding>
{
    public void Configure(EntityTypeBuilder<SurveyTestPublicationBinding> builder)
    {
        builder.ToTable("survey_test_publication_bindings", table =>
        {
            table.HasCheckConstraint("CK_survey_test_publication_bindings_revision", """ "Revision" > 0 """);
            table.HasCheckConstraint("CK_survey_test_publication_bindings_digest", """ "SchemaDigest" ~ '^[0-9a-f]{64}$' """);
        });
        builder.ConfigureEntity();
        builder.Property(row => row.SchemaDigest).HasMaxLength(64);
        builder.HasIndex(row => new { row.TenantId, row.SurveyTargetId, row.Revision }).IsUnique();
        builder.HasOne<PublishedSurveySchema>().WithMany()
            .HasForeignKey(row => new { row.LinearPublicationId, row.TenantId, row.SurveyTargetId, row.FormDefinitionId, FormVersionId = row.CommonVersionId })
            .HasPrincipalKey(schema => new { schema.Id, schema.TenantId, schema.SurveyTargetId, schema.FormDefinitionId, schema.FormVersionId })
            .OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<SurveyCommonBranchGraphVersion>().WithMany()
            .HasForeignKey(row => new { row.BranchGraphVersionId, row.TenantId, row.FormDefinitionId, row.CommonVersionId })
            .HasPrincipalKey(graph => new { graph.Id, graph.TenantId, graph.FormDefinitionId, graph.CommonVersionId })
            .OnDelete(DeleteBehavior.Restrict);
        foreach (var property in builder.Metadata.GetProperties())
            property.SetAfterSaveBehavior(PropertySaveBehavior.Throw);
    }
}
