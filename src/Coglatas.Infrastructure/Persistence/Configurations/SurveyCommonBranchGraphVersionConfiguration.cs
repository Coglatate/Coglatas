using Coglatas.Domain.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Coglatas.Infrastructure.Persistence.Configurations;

public sealed class SurveyCommonBranchGraphVersionConfiguration : IEntityTypeConfiguration<SurveyCommonBranchGraphVersion>
{
    public void Configure(EntityTypeBuilder<SurveyCommonBranchGraphVersion> builder)
    {
        builder.ToTable("survey_common_branch_graph_versions", table => table.HasCheckConstraint(
            "CK_survey_common_branch_graph_digest", """ "SnapshotDigest" ~ '^[0-9a-f]{64}$' """));
        builder.ConfigureEntity();
        builder.Property(row => row.SnapshotDigest).HasMaxLength(64);
        builder.HasIndex(row => new { row.TenantId, row.CommonVersionId, row.SnapshotId }).IsUnique()
            .HasDatabaseName("UX_aq_common_branch_graph_source");
        builder.HasIndex(row => new { row.TenantId, row.CommonVersionId, row.Id })
            .HasDatabaseName("IX_aq_common_branch_graph_history");
        builder.HasOne<FormVersion>().WithMany()
            .HasForeignKey(row => new { row.CommonVersionId, row.TenantId, row.FormDefinitionId })
            .HasPrincipalKey(version => new { version.Id, version.TenantId, version.FormDefinitionId })
            .OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<SurveyBranchReviewSnapshot>().WithMany()
            .HasForeignKey(row => new { row.SnapshotId, row.TenantId, row.FormDefinitionId })
            .HasPrincipalKey(snapshot => new { snapshot.Id, snapshot.TenantId, snapshot.FormDefinitionId })
            .OnDelete(DeleteBehavior.Restrict);
        foreach (var property in builder.Metadata.GetProperties())
            property.SetAfterSaveBehavior(PropertySaveBehavior.Throw);
    }
}
