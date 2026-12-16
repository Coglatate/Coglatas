using Coglatas.Domain.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Coglatas.Infrastructure.Persistence.Configurations;

public sealed class SurveyDefaultTemplatePolicyConfiguration : IEntityTypeConfiguration<SurveyDefaultTemplatePolicy>
{
    public void Configure(EntityTypeBuilder<SurveyDefaultTemplatePolicy> builder)
    {
        builder.ToTable("survey_default_template_policies", table =>
        {
            table.HasCheckConstraint("CK_survey_default_template_policies_mode",
                """
                ("Mode"::text IN ('Default', 'Required') AND "TemplateId" IS NOT NULL AND "TemplateVersionId" IS NOT NULL)
                OR ("Mode" = 'Disabled' AND "TemplateId" IS NULL AND "TemplateVersionId" IS NULL)
                OR ("Mode" = 'Inherit' AND "WorkspaceId" IS NOT NULL AND "TemplateId" IS NULL AND "TemplateVersionId" IS NULL)
                """);
            table.HasCheckConstraint("CK_survey_default_template_policies_revision", """ "Revision" > 0 """);
        });
        builder.ConfigureEntity();
        builder.Property(row => row.Mode).HasConversion<string>().HasMaxLength(16);
        builder.Property(row => row.Revision).IsConcurrencyToken();
        builder.HasIndex(row => new { row.TenantId, row.WorkspaceId }).IsUnique().AreNullsDistinct(false);
        builder.HasOne<Tenant>().WithMany().HasForeignKey(row => row.TenantId).OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<Workspace>().WithMany().HasForeignKey(row => new { row.WorkspaceId, row.TenantId })
            .HasPrincipalKey(row => new { row.Id, row.TenantId }).OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<SurveyTemplateVersion>().WithMany()
            .HasForeignKey(row => new { row.TemplateVersionId, row.TemplateId, row.TenantId })
            .HasPrincipalKey(row => new { row.Id, row.TemplateId, row.TenantId }).OnDelete(DeleteBehavior.Restrict);
    }
}

public sealed class SurveyCreationIntentConfiguration : IEntityTypeConfiguration<SurveyCreationIntent>
{
    public void Configure(EntityTypeBuilder<SurveyCreationIntent> builder)
    {
        builder.ToTable("survey_creation_intents");
        builder.ConfigureEntity();
        builder.Property(row => row.RequestDigest).HasMaxLength(64);
        builder.HasIndex(row => new { row.TenantId, row.ActorId, row.IntentId }).IsUnique();
        builder.HasIndex(row => new { row.TenantId, row.FormId }).IsUnique();
        builder.HasOne<FormDefinition>().WithMany().HasForeignKey(row => new { row.FormId, row.TenantId })
            .HasPrincipalKey(row => new { row.Id, row.TenantId }).OnDelete(DeleteBehavior.Restrict);
    }
}
