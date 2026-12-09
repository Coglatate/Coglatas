using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddInactiveSurveyFeedbackExportArtifactReservations : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "survey_feedback_export_artifact_reservations",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    ClaimToken = table.Column<Guid>(type: "uuid", nullable: false),
                    ContentLength = table.Column<long>(type: "bigint", nullable: false),
                    ContentSha256 = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    ExportRequestId = table.Column<Guid>(type: "uuid", nullable: false),
                    Format = table.Column<int>(type: "integer", nullable: false),
                    RequesterId = table.Column<Guid>(type: "uuid", nullable: false),
                    ReservedAtUtc = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    SourceDigest = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_survey_feedback_export_artifact_reservations", x => x.Id);
                    table.CheckConstraint("CK_aq_export_reservation_digest", "\"ContentSha256\" ~ '^[0-9A-Fa-f]{64}$' AND \"SourceDigest\" ~ '^[0-9A-Fa-f]{64}$'");
                    table.CheckConstraint("CK_aq_export_reservation_format", "\"Format\" IN (0, 1, 2, 3)");
                    table.CheckConstraint("CK_aq_export_reservation_identity", "\"Id\" <> '00000000-0000-0000-0000-000000000000'::uuid AND \"ClaimToken\" <> '00000000-0000-0000-0000-000000000000'::uuid");
                    table.CheckConstraint("CK_aq_export_reservation_length", "\"ContentLength\" BETWEEN 1 AND 2097152");
                    table.ForeignKey(
                        name: "FK_aq_export_reservation_request",
                        columns: x => new { x.ExportRequestId, x.TenantId, x.RequesterId },
                        principalTable: "survey_feedback_export_requests",
                        principalColumns: new[] { "Id", "TenantId", "RequesterId" },
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_survey_feedback_export_artifact_reservations_TenantId",
                table: "survey_feedback_export_artifact_reservations",
                column: "TenantId");

            migrationBuilder.CreateIndex(
                name: "IX_aq_export_reservation_request",
                table: "survey_feedback_export_artifact_reservations",
                columns: new[] { "ExportRequestId", "TenantId", "RequesterId" });

            migrationBuilder.CreateIndex(
                name: "UX_aq_export_reservation_claim_format",
                table: "survey_feedback_export_artifact_reservations",
                columns: new[] { "TenantId", "ExportRequestId", "ClaimToken", "Format" },
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // The durable ledger is needed to reconcile storage after a restart.
            // Do not remove recorded reservations even when the request expired.
            migrationBuilder.Sql("""
                LOCK TABLE public.survey_feedback_export_artifact_reservations IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM public.survey_feedback_export_artifact_reservations) THEN
                        RAISE EXCEPTION 'Cannot remove recorded AQ export artifact reservations'
                            USING ERRCODE = '23514';
                    END IF;
                END;
                $$;
                """);

            migrationBuilder.DropTable(
                name: "survey_feedback_export_artifact_reservations");
        }
    }
}
