using Coglatas.Domain.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Coglatas.Infrastructure.Persistence.Configurations;

public sealed class SurveyFeedbackExportRequestConfiguration : IEntityTypeConfiguration<SurveyFeedbackExportRequest>
{
    public void Configure(EntityTypeBuilder<SurveyFeedbackExportRequest> builder)
    {
        builder.ToTable("survey_feedback_export_requests", table =>
        {
            table.HasCheckConstraint("ck_survey_feedback_export_requests_mode", "\"Mode\"::text = ANY(ARRAY['aggregate'::text, 'detail'::text])");
            table.HasCheckConstraint(FeedbackExportExecutionColumns.CheckName, FeedbackExportExecutionColumns.CheckSql);
            table.HasCheckConstraint("CK_survey_feedback_export_requests_source", """
                ("PresentationId" IS NOT NULL AND "WorkspaceSurveyPublicationId" IS NULL AND "FormDefinitionId" IS NULL AND "FormVersionId" IS NULL) OR
                ("PresentationId" IS NULL AND "WorkspaceSurveyPublicationId" IS NOT NULL AND "FormDefinitionId" IS NOT NULL AND "FormVersionId" IS NOT NULL)
                """);
        });
        builder.ConfigureAuditableEntity();
        builder.Property(item => item.Mode).HasMaxLength(16).IsRequired();
        builder.Property(item => item.ColumnsJson).HasMaxLength(240).IsRequired();
        builder.Property(item => item.PublicationVersionRef).HasMaxLength(128);
        builder.Property(item => item.SourceDigest).HasMaxLength(64).IsRequired();
        builder.Property(item => item.ReceiptRequestId).HasMaxLength(128).IsRequired();
        builder.HasAlternateKey(item => new { item.Id, item.TenantId, item.RequesterId });
        builder.HasIndex(item => new { item.TenantId, item.RequesterId, item.ExpiresAtUtc });
        builder.Property<int?>(FeedbackExportExecutionColumns.StateColumn);
        builder.Property<long?>(FeedbackExportExecutionColumns.VersionColumn).IsConcurrencyToken();
        builder.Property<int?>(FeedbackExportExecutionColumns.AttemptColumn);
        builder.Property<Guid?>(FeedbackExportExecutionColumns.ClaimColumn);
        builder.Property<DateTimeOffset?>(FeedbackExportExecutionColumns.LeaseColumn);
        builder.Property<DateTimeOffset?>(FeedbackExportExecutionColumns.TransitionColumn);
        builder.Property<Guid?>(FeedbackExportExecutionColumns.CompletedClaimColumn);
        builder.Property<DateTimeOffset?>(FeedbackExportExecutionColumns.CompletedAtColumn);
        builder.HasIndex(nameof(SurveyFeedbackExportRequest.TenantId), FeedbackExportExecutionColumns.StateColumn,
                FeedbackExportExecutionColumns.LeaseColumn, nameof(SurveyFeedbackExportRequest.ExpiresAtUtc))
            .HasDatabaseName(FeedbackExportExecutionColumns.IndexName)
            .HasFilter(FeedbackExportExecutionColumns.IndexFilter);
        builder.HasOne<Presentation>().WithMany()
            .HasForeignKey(item => new { item.PresentationId, item.TenantId })
            .HasPrincipalKey(item => new { item.Id, item.TenantId })
            .OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<WorkspaceSurveyPublication>().WithMany()
            .HasForeignKey(item => new { item.WorkspaceSurveyPublicationId, item.TenantId, item.FormDefinitionId })
            .HasPrincipalKey(item => new { item.Id, item.TenantId, item.FormDefinitionId })
            .OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<FormVersion>().WithMany()
            .HasForeignKey(item => new { item.FormVersionId, item.TenantId, item.FormDefinitionId })
            .HasPrincipalKey(item => new { item.Id, item.TenantId, item.FormDefinitionId })
            .OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<User>().WithMany()
            .HasForeignKey(item => item.RequesterId)
            .OnDelete(DeleteBehavior.Restrict);
    }
}

public sealed class SurveyFeedbackExportGrantConfiguration : IEntityTypeConfiguration<SurveyFeedbackExportGrant>
{
    public void Configure(EntityTypeBuilder<SurveyFeedbackExportGrant> builder)
    {
        builder.ToTable("survey_feedback_export_grants");
        builder.ConfigureAuditableEntity();
        builder.Property(item => item.ReceiptRequestId).HasMaxLength(128).IsRequired();
        builder.HasIndex(item => new { item.TenantId, item.RecipientUserId, item.ExpiresAtUtc });
        builder.HasOne<SurveyFeedbackExportRequest>().WithMany()
            .HasForeignKey(item => new { item.ExportRequestId, item.TenantId, item.RecipientUserId })
            .HasPrincipalKey(item => new { item.Id, item.TenantId, item.RequesterId })
            .OnDelete(DeleteBehavior.Cascade);
    }
}

internal static class FeedbackExportExecutionColumns
{
    internal const string StateColumn = "ExecutionState";
    internal const string VersionColumn = "ExecutionVersionNo";
    internal const string AttemptColumn = "ExecutionAttemptCount";
    internal const string ClaimColumn = "ExecutionClaimToken";
    internal const string LeaseColumn = "ExecutionClaimExpiresAtUtc";
    internal const string TransitionColumn = "ExecutionLastTransitionAtUtc";
    internal const string CompletedClaimColumn = "ExecutionCompletedClaimToken";
    internal const string CompletedAtColumn = "ExecutionCompletedAtUtc";
    internal const string CheckName = "ck_survey_feedback_export_requests_execution";
    internal const string IndexName = "IX_survey_feedback_export_requests_execution_poll";
    internal const string IndexFilter = "\"ExecutionState\" IS NOT NULL";
    internal const string CheckSql = """
        (
            "ExecutionState" IS NULL AND "ExecutionVersionNo" IS NULL AND "ExecutionAttemptCount" IS NULL
            AND "ExecutionClaimToken" IS NULL AND "ExecutionClaimExpiresAtUtc" IS NULL
            AND "ExecutionLastTransitionAtUtc" IS NULL AND "ExecutionCompletedClaimToken" IS NULL
            AND "ExecutionCompletedAtUtc" IS NULL
        ) OR (
            "ExecutionState" IS NOT NULL AND "ExecutionState" IN (0, 1, 2, 3, 4, 5, 6)
            AND "ExecutionVersionNo" IS NOT NULL AND "ExecutionVersionNo" > 0
            AND "ExecutionAttemptCount" IS NOT NULL AND "ExecutionAttemptCount" >= 0
            AND "ExecutionAttemptCount" <= "ExecutionVersionNo" - 1
            AND "ExecutionLastTransitionAtUtc" IS NOT NULL
            AND (("ExecutionState" = 6 AND "ExecutionLastTransitionAtUtc" >= "ExpiresAtUtc")
                OR ("ExecutionState" <> 6 AND "ExecutionLastTransitionAtUtc" < "ExpiresAtUtc"))
            AND (
                ("ExecutionCompletedClaimToken" IS NULL AND "ExecutionCompletedAtUtc" IS NULL
                    AND "ExecutionState" IN (0, 1, 3, 4, 5, 6)
                    AND (("ExecutionState" = 1 AND "ExecutionAttemptCount" > 0
                        AND "ExecutionClaimToken" IS NOT NULL
                        AND "ExecutionClaimToken" <> '00000000-0000-0000-0000-000000000000'::uuid
                        AND "ExecutionClaimExpiresAtUtc" IS NOT NULL
                        AND "ExecutionClaimExpiresAtUtc" > "ExecutionLastTransitionAtUtc"
                        AND "ExecutionClaimExpiresAtUtc" <= "ExpiresAtUtc")
                        OR ("ExecutionState" <> 1 AND "ExecutionClaimToken" IS NULL
                            AND "ExecutionClaimExpiresAtUtc" IS NULL))
                    AND ("ExecutionState" = 0 OR "ExecutionVersionNo" > 1)
                    AND ("ExecutionState" <> 0 OR "ExecutionAttemptCount" > 0 OR "ExecutionVersionNo" = 1)
                    AND ("ExecutionState" <> 3 OR "ExecutionAttemptCount" > 0))
                OR ("ExecutionCompletedClaimToken" IS NOT NULL AND "ExecutionCompletedAtUtc" IS NOT NULL
                    AND "ExecutionCompletedClaimToken" <> '00000000-0000-0000-0000-000000000000'::uuid
                    AND "ExecutionState" IN (2, 5, 6) AND "ExecutionAttemptCount" > 0
                    AND "ExecutionClaimToken" IS NULL AND "ExecutionClaimExpiresAtUtc" IS NULL
                    AND "ExecutionCompletedAtUtc" < "ExpiresAtUtc"
                    AND "ExecutionCompletedAtUtc" <= "ExecutionLastTransitionAtUtc"
                    AND (("ExecutionState" = 2 AND "ExecutionCompletedAtUtc" = "ExecutionLastTransitionAtUtc"
                            AND "ExecutionVersionNo" >= "ExecutionAttemptCount"::bigint + 2)
                        OR ("ExecutionState" IN (5, 6)
                            AND "ExecutionVersionNo" >= "ExecutionAttemptCount"::bigint + 3)))
            )
        )
        """;
}
