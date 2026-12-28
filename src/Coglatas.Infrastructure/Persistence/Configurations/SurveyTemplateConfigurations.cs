using Coglatas.Domain.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Coglatas.Infrastructure.Persistence.Configurations;

public sealed class SurveyTemplateConfiguration : IEntityTypeConfiguration<SurveyTemplate>
{
    public void Configure(EntityTypeBuilder<SurveyTemplate> builder)
    {
        builder.ToTable("survey_templates", table =>
        {
            // Match PostgreSQL check constraint output before and after logical restore.
            table.HasCheckConstraint("CK_survey_templates_scope",
                """ CAST("Scope" AS text) IN ('Personal', 'Workspace', 'Tenant') AND ("Scope" <> 'Tenant' OR "ScopeId" = "TenantId") """);
            table.HasCheckConstraint("CK_survey_templates_revision", """ "Revision" > 0 """);
        });
        builder.ConfigureEntity();
        builder.Property(row => row.Scope).HasConversion<string>().HasMaxLength(16);
        builder.Property(row => row.Title).HasMaxLength(200);
        builder.Property(row => row.Revision).IsConcurrencyToken();
        builder.HasIndex(row => new { row.TenantId, row.Scope, row.ScopeId, row.Id })
            .HasFilter(""" "RetiredAtUtc" IS NULL """);
    }
}

public sealed class SurveyTemplateInstantiationConfiguration : IEntityTypeConfiguration<SurveyTemplateInstantiation>
{
    public void Configure(EntityTypeBuilder<SurveyTemplateInstantiation> builder)
    {
        builder.ToTable("survey_template_instantiations");
        builder.ConfigureEntity();
        builder.HasIndex(row => new { row.TenantId, row.ActorId, row.IntentId }).IsUnique();
        builder.HasIndex(row => new { row.TenantId, row.FormId }).IsUnique();
        builder.HasOne<SurveyTemplateVersion>().WithMany().HasForeignKey(row => new { row.TemplateVersionId, row.TenantId })
            .HasPrincipalKey(row => new { row.Id, row.TenantId }).OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<FormDefinition>().WithMany().HasForeignKey(row => new { row.FormId, row.TenantId })
            .HasPrincipalKey(row => new { row.Id, row.TenantId }).OnDelete(DeleteBehavior.Restrict);
    }
}

public sealed class SurveyTemplateVersionConfiguration : IEntityTypeConfiguration<SurveyTemplateVersion>
{
    public void Configure(EntityTypeBuilder<SurveyTemplateVersion> builder)
    {
        builder.ToTable("survey_template_versions", table =>
            table.HasCheckConstraint("CK_survey_template_versions_number", """ "Number" > 0 """));
        builder.ConfigureEntity();
        builder.Property(row => row.Title).HasMaxLength(200).Metadata.SetAfterSaveBehavior(PropertySaveBehavior.Throw);
        builder.Property(row => row.SnapshotJson).HasColumnType("text").Metadata.SetAfterSaveBehavior(PropertySaveBehavior.Throw);
        builder.HasIndex(row => new { row.TenantId, row.TemplateId, row.Number }).IsUnique();
        builder.HasOne<SurveyTemplate>().WithMany().HasForeignKey(row => new { row.TemplateId, row.TenantId })
            .HasPrincipalKey(row => new { row.Id, row.TenantId }).OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<FormVersion>().WithMany().HasForeignKey(row => new { row.SourceFormVersionId, row.TenantId })
            .HasPrincipalKey(row => new { row.Id, row.TenantId }).OnDelete(DeleteBehavior.Restrict);
    }
}
