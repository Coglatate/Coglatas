using Coglatas.Domain.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Coglatas.Infrastructure.Persistence.Configurations;

public sealed class SurveyReceptionNoticeSubscriptionConfiguration : IEntityTypeConfiguration<SurveyReceptionNoticeSubscription>
{
    public void Configure(EntityTypeBuilder<SurveyReceptionNoticeSubscription> builder)
    {
        builder.ToTable("survey_reception_notice_subscriptions", table =>
        {
            table.HasCheckConstraint("CK_survey_reception_notice_subscription_version", """ "VersionNo" > 0 """);
            table.HasCheckConstraint("CK_survey_notice_subscription_ordinal", """ "EnrollmentOrdinal" > 0 """);
        });
        builder.ConfigureEntity();
        builder.Property(row => row.VersionNo).IsConcurrencyToken();
        builder.Property(row => row.EnrollmentOrdinal).ValueGeneratedOnAddOrUpdate();
        builder.HasIndex(row => new { row.TenantId, row.EventId, row.UserId }).IsUnique()
            .HasDatabaseName("UX_aq_reception_notice_subscription_user");
        builder.HasIndex(row => new { row.TenantId, row.EventId, row.EnrollmentOrdinal }).IsUnique()
            .HasDatabaseName("UX_survey_notice_event_enrollment_ordinal");
        builder.HasIndex(row => new { row.TenantId, row.EventId, row.Id })
            .HasFilter(""" "Enabled" """);
        builder.HasOne<ActivityEvent>().WithMany()
            .HasForeignKey(row => new { row.EventId, row.TenantId })
            .HasPrincipalKey(activity => new { activity.Id, activity.TenantId }).OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<TenantUser>().WithMany()
            .HasForeignKey(row => new { row.TenantId, row.UserId })
            .HasPrincipalKey(member => new { member.TenantId, member.UserId }).OnDelete(DeleteBehavior.Restrict);
    }
}
