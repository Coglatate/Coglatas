using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddInactiveSurveyFeedbackExportStoredGrants : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "survey_feedback_export_stored_grants",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    ExportRequestId = table.Column<Guid>(type: "uuid", nullable: false),
                    RequesterId = table.Column<Guid>(type: "uuid", nullable: false),
                    CompletedClaimToken = table.Column<Guid>(type: "uuid", nullable: false),
                    SourceDigest = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    ManifestDigest = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    ReceiptRequestId = table.Column<string>(type: "character varying(128)", maxLength: 128, nullable: false),
                    ExpiresAtUtc = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_survey_feedback_export_stored_grants", x => x.Id);
                    table.CheckConstraint("CK_aq_stored_grant_digest", "\"ManifestDigest\" ~ '^[0-9A-Fa-f]{64}$' AND \"SourceDigest\" ~ '^[0-9A-Fa-f]{64}$'");
                    table.CheckConstraint("CK_aq_stored_grant_identity", "\"Id\" <> '00000000-0000-0000-0000-000000000000'::uuid AND \"CompletedClaimToken\" <> '00000000-0000-0000-0000-000000000000'::uuid");
                    table.ForeignKey(
                        name: "FK_aq_stored_grant_request",
                        columns: x => new { x.ExportRequestId, x.TenantId, x.RequesterId },
                        principalTable: "survey_feedback_export_requests",
                        principalColumns: new[] { "Id", "TenantId", "RequesterId" },
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_aq_stored_grant_request",
                table: "survey_feedback_export_stored_grants",
                columns: new[] { "ExportRequestId", "TenantId", "RequesterId" });

            migrationBuilder.CreateIndex(
                name: "IX_aq_stored_grant_tenant_requester_expiry",
                table: "survey_feedback_export_stored_grants",
                columns: new[] { "TenantId", "RequesterId", "ExpiresAtUtc" });

            migrationBuilder.CreateIndex(
                name: "IX_survey_feedback_export_stored_grants_TenantId",
                table: "survey_feedback_export_stored_grants",
                column: "TenantId");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // Keep recorded receipts and their audit/idempotency identity.
            migrationBuilder.Sql("""
                LOCK TABLE public.survey_feedback_export_stored_grants IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM public.survey_feedback_export_stored_grants) THEN
                        RAISE EXCEPTION 'Cannot remove recorded AQ stored export grants' USING ERRCODE = '23514';
                    END IF;
                END;
                $$;
                """);
            migrationBuilder.DropTable(
                name: "survey_feedback_export_stored_grants");
        }
    }
}
