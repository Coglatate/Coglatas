using Coglatas.Domain.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Coglatas.Infrastructure.Persistence.Configurations;

public sealed class SurveyBranchReviewSnapshotConfiguration : IEntityTypeConfiguration<SurveyBranchReviewSnapshot>
{
    public void Configure(EntityTypeBuilder<SurveyBranchReviewSnapshot> builder)
    {
        builder.ToTable("survey_branch_review_snapshots", table =>
        {
            table.HasCheckConstraint("CK_survey_branch_review_snapshots_revision", """ "SourceDraftRevision" > 0 """);
            table.HasCheckConstraint("CK_survey_branch_review_snapshots_format", """ "FormatVersion" > 0 """);
            table.HasCheckConstraint("CK_survey_branch_review_snapshots_payload",
                $""" octet_length("SnapshotJson") BETWEEN 1 AND {SurveyBranchReviewSnapshot.MaximumSnapshotBytes} """);
        });
        builder.ConfigureEntity();
        builder.Property(row => row.SnapshotJson).HasColumnType("text");
        builder.Property(row => row.Digest).HasMaxLength(64);
        builder.HasIndex(row => new { row.TenantId, row.FormDefinitionId, row.SourceDraftId, row.SourceDraftRevision })
            .IsUnique().HasDatabaseName("UX_aq_branch_review_source_revision");
        builder.HasIndex(row => new { row.TenantId, row.FormDefinitionId, row.Id })
            .HasDatabaseName("IX_aq_branch_review_form_history");
        builder.HasOne<FormDefinition>().WithMany().HasForeignKey(row => new { row.FormDefinitionId, row.TenantId })
            .HasPrincipalKey(form => new { form.Id, form.TenantId }).OnDelete(DeleteBehavior.Restrict);
        foreach (var property in builder.Metadata.GetProperties())
            property.SetAfterSaveBehavior(PropertySaveBehavior.Throw);
    }
}
