using Coglatas.Domain.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Coglatas.Infrastructure.Persistence.Configurations;

public sealed class SurveyFeedbackExportStoredGrantConfiguration : IEntityTypeConfiguration<SurveyFeedbackExportStoredGrant>
{
    public void Configure(EntityTypeBuilder<SurveyFeedbackExportStoredGrant> builder)
    {
        builder.ToTable("survey_feedback_export_stored_grants", table =>
        {
            table.HasCheckConstraint("CK_aq_stored_grant_digest",
                "\"ManifestDigest\" ~ '^[0-9A-Fa-f]{64}$' AND \"SourceDigest\" ~ '^[0-9A-Fa-f]{64}$'");
            table.HasCheckConstraint("CK_aq_stored_grant_identity",
                "\"Id\" <> '00000000-0000-0000-0000-000000000000'::uuid AND \"CompletedClaimToken\" <> '00000000-0000-0000-0000-000000000000'::uuid");
        });
        builder.ConfigureEntity();
        builder.Property(row => row.SourceDigest).HasMaxLength(64).IsRequired();
        builder.Property(row => row.ManifestDigest).HasMaxLength(64).IsRequired();
        builder.Property(row => row.ReceiptRequestId).HasMaxLength(128).IsRequired();
        builder.HasIndex(row => new { row.TenantId, row.RequesterId, row.ExpiresAtUtc })
            .HasDatabaseName("IX_aq_stored_grant_tenant_requester_expiry");
        builder.HasIndex(row => new { row.ExportRequestId, row.TenantId, row.RequesterId })
            .HasDatabaseName("IX_aq_stored_grant_request");
        builder.HasOne<SurveyFeedbackExportRequest>().WithMany()
            .HasForeignKey(row => new { row.ExportRequestId, row.TenantId, row.RequesterId })
            .HasPrincipalKey(row => new { row.Id, row.TenantId, row.RequesterId })
            .OnDelete(DeleteBehavior.Restrict)
            .HasConstraintName("FK_aq_stored_grant_request");
    }
}
