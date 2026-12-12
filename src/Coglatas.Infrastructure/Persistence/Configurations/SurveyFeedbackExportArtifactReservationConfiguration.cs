using Coglatas.Domain.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Coglatas.Infrastructure.Persistence.Configurations;

public sealed class SurveyFeedbackExportArtifactReservationConfiguration
    : IEntityTypeConfiguration<SurveyFeedbackExportArtifactReservation>
{
    public void Configure(EntityTypeBuilder<SurveyFeedbackExportArtifactReservation> builder)
    {
        builder.ToTable("survey_feedback_export_artifact_reservations", table =>
        {
            table.HasCheckConstraint("CK_aq_export_reservation_format", "\"Format\" IN (0, 1, 2, 3)");
            table.HasCheckConstraint("CK_aq_export_reservation_length", "\"ContentLength\" BETWEEN 1 AND 2097152");
            table.HasCheckConstraint("CK_aq_export_reservation_digest",
                "\"ContentSha256\" ~ '^[0-9A-Fa-f]{64}$' AND \"SourceDigest\" ~ '^[0-9A-Fa-f]{64}$'");
            table.HasCheckConstraint("CK_aq_export_reservation_identity",
                "\"Id\" <> '00000000-0000-0000-0000-000000000000'::uuid AND \"ClaimToken\" <> '00000000-0000-0000-0000-000000000000'::uuid");
        });
        builder.ConfigureEntity();
        builder.Property(row => row.Format).HasConversion<int>();
        builder.Property(row => row.ContentSha256).HasMaxLength(64).IsRequired();
        builder.Property(row => row.SourceDigest).HasMaxLength(64).IsRequired();
        builder.HasIndex(row => new { row.TenantId, row.ExportRequestId, row.ClaimToken, row.Format })
            .IsUnique().HasDatabaseName("UX_aq_export_reservation_claim_format");
        builder.HasIndex(row => new { row.ExportRequestId, row.TenantId, row.RequesterId })
            .HasDatabaseName("IX_aq_export_reservation_request");
        builder.HasOne<SurveyFeedbackExportRequest>().WithMany()
            .HasForeignKey(row => new { row.ExportRequestId, row.TenantId, row.RequesterId })
            .HasPrincipalKey(row => new { row.Id, row.TenantId, row.RequesterId })
            .OnDelete(DeleteBehavior.Restrict)
            .HasConstraintName("FK_aq_export_reservation_request");
    }
}
