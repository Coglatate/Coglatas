using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddInactiveSurveyFeedbackExportExecution : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "ExecutionAttemptCount",
                table: "survey_feedback_export_requests",
                type: "integer",
                nullable: true);

            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "ExecutionClaimExpiresAtUtc",
                table: "survey_feedback_export_requests",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<Guid>(
                name: "ExecutionClaimToken",
                table: "survey_feedback_export_requests",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "ExecutionLastTransitionAtUtc",
                table: "survey_feedback_export_requests",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "ExecutionState",
                table: "survey_feedback_export_requests",
                type: "integer",
                nullable: true);

            migrationBuilder.AddColumn<long>(
                name: "ExecutionVersionNo",
                table: "survey_feedback_export_requests",
                type: "bigint",
                nullable: true);

            migrationBuilder.AddCheckConstraint(
                name: "ck_survey_feedback_export_requests_execution",
                table: "survey_feedback_export_requests",
                sql: "( \"ExecutionState\" IS NULL AND \"ExecutionVersionNo\" IS NULL AND \"ExecutionAttemptCount\" IS NULL AND \"ExecutionClaimToken\" IS NULL AND \"ExecutionClaimExpiresAtUtc\" IS NULL AND \"ExecutionLastTransitionAtUtc\" IS NULL ) OR ( \"ExecutionState\" IS NOT NULL AND \"ExecutionState\" IN (0, 1, 3, 4, 5, 6) AND \"ExecutionVersionNo\" IS NOT NULL AND \"ExecutionVersionNo\" > 0 AND \"ExecutionAttemptCount\" IS NOT NULL AND \"ExecutionAttemptCount\" >= 0 AND \"ExecutionAttemptCount\" <= \"ExecutionVersionNo\" - 1 AND \"ExecutionLastTransitionAtUtc\" IS NOT NULL AND ((\"ExecutionState\" = 6 AND \"ExecutionLastTransitionAtUtc\" >= \"ExpiresAtUtc\") OR (\"ExecutionState\" <> 6 AND \"ExecutionLastTransitionAtUtc\" < \"ExpiresAtUtc\")) AND ((\"ExecutionState\" = 1 AND \"ExecutionAttemptCount\" > 0 AND \"ExecutionClaimToken\" IS NOT NULL AND \"ExecutionClaimToken\" <> '00000000-0000-0000-0000-000000000000'::uuid AND \"ExecutionClaimExpiresAtUtc\" IS NOT NULL AND \"ExecutionClaimExpiresAtUtc\" > \"ExecutionLastTransitionAtUtc\" AND \"ExecutionClaimExpiresAtUtc\" <= \"ExpiresAtUtc\") OR (\"ExecutionState\" <> 1 AND \"ExecutionClaimToken\" IS NULL AND \"ExecutionClaimExpiresAtUtc\" IS NULL)) AND (\"ExecutionState\" = 0 OR \"ExecutionVersionNo\" > 1) AND (\"ExecutionState\" <> 0 OR \"ExecutionAttemptCount\" > 0 OR \"ExecutionVersionNo\" = 1) AND (\"ExecutionState\" <> 3 OR \"ExecutionAttemptCount\" > 0) )");

            migrationBuilder.CreateIndex(
                name: "IX_survey_feedback_export_requests_execution_poll",
                table: "survey_feedback_export_requests",
                columns: new[] { "TenantId", "ExecutionState", "ExecutionClaimExpiresAtUtc", "ExpiresAtUtc" },
                filter: "\"ExecutionState\" IS NOT NULL");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // Legacy requests are left untouched. Refuse to discard recorded
            // execution history, including cancelled or expired checkpoints.
            migrationBuilder.Sql("""
                LOCK TABLE public.survey_feedback_export_requests IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM public.survey_feedback_export_requests WHERE "ExecutionVersionNo" IS NOT NULL) THEN
                        RAISE EXCEPTION 'Cannot remove the AQ export execution checkpoint while recorded executions exist'
                            USING ERRCODE = '23514';
                    END IF;
                END;
                $$;
                """);

            migrationBuilder.DropIndex(
                name: "IX_survey_feedback_export_requests_execution_poll",
                table: "survey_feedback_export_requests");

            migrationBuilder.DropCheckConstraint(
                name: "ck_survey_feedback_export_requests_execution",
                table: "survey_feedback_export_requests");

            migrationBuilder.DropColumn(
                name: "ExecutionAttemptCount",
                table: "survey_feedback_export_requests");

            migrationBuilder.DropColumn(
                name: "ExecutionClaimExpiresAtUtc",
                table: "survey_feedback_export_requests");

            migrationBuilder.DropColumn(
                name: "ExecutionClaimToken",
                table: "survey_feedback_export_requests");

            migrationBuilder.DropColumn(
                name: "ExecutionLastTransitionAtUtc",
                table: "survey_feedback_export_requests");

            migrationBuilder.DropColumn(
                name: "ExecutionState",
                table: "survey_feedback_export_requests");

            migrationBuilder.DropColumn(
                name: "ExecutionVersionNo",
                table: "survey_feedback_export_requests");
        }
    }
}
