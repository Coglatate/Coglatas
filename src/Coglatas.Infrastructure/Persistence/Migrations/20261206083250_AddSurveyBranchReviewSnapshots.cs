using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddSurveyBranchReviewSnapshots : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "survey_branch_review_snapshots",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    FormDefinitionId = table.Column<Guid>(type: "uuid", nullable: false),
                    SourceDraftId = table.Column<Guid>(type: "uuid", nullable: false),
                    SourceDraftRevision = table.Column<long>(type: "bigint", nullable: false),
                    CreatedAtUtc = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    FormatVersion = table.Column<int>(type: "integer", nullable: false),
                    SnapshotJson = table.Column<string>(type: "text", nullable: false),
                    Digest = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_survey_branch_review_snapshots", x => x.Id);
                    table.CheckConstraint("CK_survey_branch_review_snapshots_format", " \"FormatVersion\" > 0 ");
                    table.CheckConstraint("CK_survey_branch_review_snapshots_payload", " octet_length(\"SnapshotJson\") BETWEEN 1 AND 4194304 ");
                    table.CheckConstraint("CK_survey_branch_review_snapshots_revision", " \"SourceDraftRevision\" > 0 ");
                    table.ForeignKey(
                        name: "FK_survey_branch_review_snapshots_form_definitions_FormDefinit~",
                        columns: x => new { x.FormDefinitionId, x.TenantId },
                        principalTable: "form_definitions",
                        principalColumns: new[] { "Id", "TenantId" },
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_aq_branch_review_form_history",
                table: "survey_branch_review_snapshots",
                columns: new[] { "TenantId", "FormDefinitionId", "Id" });

            migrationBuilder.CreateIndex(
                name: "IX_survey_branch_review_snapshots_FormDefinitionId_TenantId",
                table: "survey_branch_review_snapshots",
                columns: new[] { "FormDefinitionId", "TenantId" });

            migrationBuilder.CreateIndex(
                name: "IX_survey_branch_review_snapshots_TenantId",
                table: "survey_branch_review_snapshots",
                column: "TenantId");

            migrationBuilder.CreateIndex(
                name: "UX_aq_branch_review_source_revision",
                table: "survey_branch_review_snapshots",
                columns: new[] { "TenantId", "FormDefinitionId", "SourceDraftId", "SourceDraftRevision" },
                unique: true);

            migrationBuilder.Sql("""
                CREATE TRIGGER survey_branch_review_snapshots_immutable
                BEFORE UPDATE OR DELETE ON survey_branch_review_snapshots
                FOR EACH ROW EXECUTE FUNCTION guard_survey_publication_immutability();
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                LOCK TABLE survey_branch_review_snapshots IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM survey_branch_review_snapshots) THEN
                        RAISE EXCEPTION 'Cannot remove the AQ branch review snapshot table while it contains frozen reviews'
                            USING ERRCODE = '23514';
                    END IF;
                END;
                $$;
                """);
            migrationBuilder.DropTable(
                name: "survey_branch_review_snapshots");
        }
    }
}
