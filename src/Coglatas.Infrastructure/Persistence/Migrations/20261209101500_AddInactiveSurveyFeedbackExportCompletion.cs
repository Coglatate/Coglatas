using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddInactiveSurveyFeedbackExportCompletion : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<Guid>(
                name: "ExecutionCompletedClaimToken",
                table: "survey_feedback_export_requests",
                type: "uuid",
                nullable: true);

            migrationBuilder.DropCheckConstraint(
                name: "ck_survey_feedback_export_requests_execution",
                table: "survey_feedback_export_requests");

            migrationBuilder.AddCheckConstraint(
                name: "ck_survey_feedback_export_requests_execution",
                table: "survey_feedback_export_requests",
                sql: "( \"ExecutionState\" IS NULL AND \"ExecutionVersionNo\" IS NULL AND \"ExecutionAttemptCount\" IS NULL AND \"ExecutionClaimToken\" IS NULL AND \"ExecutionClaimExpiresAtUtc\" IS NULL AND \"ExecutionLastTransitionAtUtc\" IS NULL AND \"ExecutionCompletedClaimToken\" IS NULL ) OR ( \"ExecutionState\" IS NOT NULL AND \"ExecutionState\" IN (0, 1, 2, 3, 4, 5, 6) AND \"ExecutionVersionNo\" IS NOT NULL AND \"ExecutionVersionNo\" > 0 AND \"ExecutionAttemptCount\" IS NOT NULL AND \"ExecutionAttemptCount\" >= 0 AND \"ExecutionAttemptCount\" <= \"ExecutionVersionNo\" - 1 AND \"ExecutionLastTransitionAtUtc\" IS NOT NULL AND ((\"ExecutionState\" = 6 AND \"ExecutionLastTransitionAtUtc\" >= \"ExpiresAtUtc\") OR (\"ExecutionState\" <> 6 AND \"ExecutionLastTransitionAtUtc\" < \"ExpiresAtUtc\")) AND ((\"ExecutionState\" = 1 AND \"ExecutionAttemptCount\" > 0 AND \"ExecutionClaimToken\" IS NOT NULL AND \"ExecutionClaimToken\" <> '00000000-0000-0000-0000-000000000000'::uuid AND \"ExecutionClaimExpiresAtUtc\" IS NOT NULL AND \"ExecutionClaimExpiresAtUtc\" > \"ExecutionLastTransitionAtUtc\" AND \"ExecutionClaimExpiresAtUtc\" <= \"ExpiresAtUtc\") OR (\"ExecutionState\" <> 1 AND \"ExecutionClaimToken\" IS NULL AND \"ExecutionClaimExpiresAtUtc\" IS NULL)) AND (\"ExecutionState\" = 0 OR \"ExecutionVersionNo\" > 1) AND (\"ExecutionState\" <> 0 OR \"ExecutionAttemptCount\" > 0 OR \"ExecutionVersionNo\" = 1) AND (\"ExecutionState\" <> 3 OR \"ExecutionAttemptCount\" > 0) AND ((\"ExecutionCompletedClaimToken\" IS NULL AND \"ExecutionState\" <> 2) OR (\"ExecutionCompletedClaimToken\" IS NOT NULL AND \"ExecutionCompletedClaimToken\" <> '00000000-0000-0000-0000-000000000000'::uuid AND \"ExecutionState\" IN (2, 5, 6) AND \"ExecutionAttemptCount\" > 0 AND \"ExecutionVersionNo\" >= 3 AND \"ExecutionAttemptCount\" <= \"ExecutionVersionNo\" - 2)) )");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                LOCK TABLE public.survey_feedback_export_requests IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM public.survey_feedback_export_requests WHERE "ExecutionCompletedClaimToken" IS NOT NULL) THEN
                        RAISE EXCEPTION 'Cannot remove the AQ completed artifact claim while recorded completions exist'
                            USING ERRCODE = '23514';
                    END IF;
                END;
                $$;
                """);

            migrationBuilder.DropCheckConstraint(
                name: "ck_survey_feedback_export_requests_execution",
                table: "survey_feedback_export_requests");

            migrationBuilder.DropColumn(
                name: "ExecutionCompletedClaimToken",
                table: "survey_feedback_export_requests");

            migrationBuilder.AddCheckConstraint(
                name: "ck_survey_feedback_export_requests_execution",
                table: "survey_feedback_export_requests",
                sql: "( \"ExecutionState\" IS NULL AND \"ExecutionVersionNo\" IS NULL AND \"ExecutionAttemptCount\" IS NULL AND \"ExecutionClaimToken\" IS NULL AND \"ExecutionClaimExpiresAtUtc\" IS NULL AND \"ExecutionLastTransitionAtUtc\" IS NULL ) OR ( \"ExecutionState\" IS NOT NULL AND \"ExecutionState\" IN (0, 1, 3, 4, 5, 6) AND \"ExecutionVersionNo\" IS NOT NULL AND \"ExecutionVersionNo\" > 0 AND \"ExecutionAttemptCount\" IS NOT NULL AND \"ExecutionAttemptCount\" >= 0 AND \"ExecutionAttemptCount\" <= \"ExecutionVersionNo\" - 1 AND \"ExecutionLastTransitionAtUtc\" IS NOT NULL AND ((\"ExecutionState\" = 6 AND \"ExecutionLastTransitionAtUtc\" >= \"ExpiresAtUtc\") OR (\"ExecutionState\" <> 6 AND \"ExecutionLastTransitionAtUtc\" < \"ExpiresAtUtc\")) AND ((\"ExecutionState\" = 1 AND \"ExecutionAttemptCount\" > 0 AND \"ExecutionClaimToken\" IS NOT NULL AND \"ExecutionClaimToken\" <> '00000000-0000-0000-0000-000000000000'::uuid AND \"ExecutionClaimExpiresAtUtc\" IS NOT NULL AND \"ExecutionClaimExpiresAtUtc\" > \"ExecutionLastTransitionAtUtc\" AND \"ExecutionClaimExpiresAtUtc\" <= \"ExpiresAtUtc\") OR (\"ExecutionState\" <> 1 AND \"ExecutionClaimToken\" IS NULL AND \"ExecutionClaimExpiresAtUtc\" IS NULL)) AND (\"ExecutionState\" = 0 OR \"ExecutionVersionNo\" > 1) AND (\"ExecutionState\" <> 0 OR \"ExecutionAttemptCount\" > 0 OR \"ExecutionVersionNo\" = 1) AND (\"ExecutionState\" <> 3 OR \"ExecutionAttemptCount\" > 0) )");
        }
    }
}
