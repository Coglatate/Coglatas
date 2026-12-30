using Coglatas.Domain.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Coglatas.Infrastructure.Persistence.Configurations;

public sealed class SurveyEventReceptionNoticeSequenceConfiguration
    : IEntityTypeConfiguration<SurveyEventReceptionNoticeSequence>
{
    public void Configure(EntityTypeBuilder<SurveyEventReceptionNoticeSequence> builder)
    {
        builder.ToTable("survey_reception_notice_sequences", table =>
            table.HasCheckConstraint("CK_survey_notice_sequence_nonnegative", """ "LastEnrollmentOrdinal" >= 0 """));
        builder.ConfigureEntity();
        builder.Property(row => row.LastEnrollmentOrdinal).IsConcurrencyToken();
        builder.HasIndex(row => new { row.TenantId, row.EventId }).IsUnique();
        builder.HasOne<ActivityEvent>().WithMany()
            .HasForeignKey(row => new { row.EventId, row.TenantId })
            .HasPrincipalKey(activity => new { activity.Id, activity.TenantId })
            .OnDelete(DeleteBehavior.Restrict);
    }
}

public sealed class SurveyReceptionStopNoticeIntentConfiguration : IEntityTypeConfiguration<SurveyReceptionStopNoticeIntent>
{
    public void Configure(EntityTypeBuilder<SurveyReceptionStopNoticeIntent> builder)
    {
        builder.ToTable("survey_reception_stop_notice_intents", table =>
        {
            table.HasCheckConstraint("CK_survey_notice_intent_revision", """ "StopRevision" > 0 AND "VersionNo" > 0 """);
            table.HasCheckConstraint("CK_survey_notice_intent_watermark", """ "EnrollmentWatermark" >= 0 """);
            table.HasCheckConstraint("CK_survey_notice_intent_claim", """
                ("ClaimToken" IS NULL) = ("ClaimExpiresAt" IS NULL)
                AND ("CompletedAt" IS NULL OR "ClaimToken" IS NULL)
                """);
        });
        builder.ConfigureEntity();
        builder.Property(row => row.VersionNo).IsConcurrencyToken();
        builder.HasIndex(row => new { row.TenantId, row.SurveyTargetId, row.StopRevision }).IsUnique();
        builder.HasIndex(row => new { row.TenantId, row.Id })
            .HasFilter(""" "CompletedAt" IS NULL """);
        builder.HasOne<SurveyTarget>().WithMany()
            .HasForeignKey(row => new { row.SurveyTargetId, row.TenantId, row.EventId })
            .HasPrincipalKey(target => new { target.Id, target.TenantId, target.EventId })
            .OnDelete(DeleteBehavior.Restrict);
    }
}
