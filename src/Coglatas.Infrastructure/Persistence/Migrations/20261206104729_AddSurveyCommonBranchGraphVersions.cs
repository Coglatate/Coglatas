using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddSurveyCommonBranchGraphVersions : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddUniqueConstraint(
                name: "AK_survey_branch_review_snapshots_Id_TenantId_FormDefinitionId",
                table: "survey_branch_review_snapshots",
                columns: new[] { "Id", "TenantId", "FormDefinitionId" });

            migrationBuilder.CreateTable(
                name: "survey_common_branch_graph_versions",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    FormDefinitionId = table.Column<Guid>(type: "uuid", nullable: false),
                    CommonVersionId = table.Column<Guid>(type: "uuid", nullable: false),
                    SnapshotId = table.Column<Guid>(type: "uuid", nullable: false),
                    SnapshotDigest = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    CreatedAtUtc = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_survey_common_branch_graph_versions", x => x.Id);
                    table.CheckConstraint("CK_survey_common_branch_graph_digest", " \"SnapshotDigest\" ~ '^[0-9a-f]{64}$' ");
                    table.ForeignKey(
                        name: "FK_survey_common_branch_graph_versions_form_versions_CommonVer~",
                        columns: x => new { x.CommonVersionId, x.TenantId, x.FormDefinitionId },
                        principalTable: "form_versions",
                        principalColumns: new[] { "Id", "TenantId", "FormDefinitionId" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_survey_common_branch_graph_versions_survey_branch_review_sn~",
                        columns: x => new { x.SnapshotId, x.TenantId, x.FormDefinitionId },
                        principalTable: "survey_branch_review_snapshots",
                        principalColumns: new[] { "Id", "TenantId", "FormDefinitionId" },
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_aq_common_branch_graph_history",
                table: "survey_common_branch_graph_versions",
                columns: new[] { "TenantId", "CommonVersionId", "Id" });

            migrationBuilder.CreateIndex(
                name: "IX_survey_common_branch_graph_versions_CommonVersionId_TenantI~",
                table: "survey_common_branch_graph_versions",
                columns: new[] { "CommonVersionId", "TenantId", "FormDefinitionId" });

            migrationBuilder.CreateIndex(
                name: "IX_survey_common_branch_graph_versions_SnapshotId_TenantId_For~",
                table: "survey_common_branch_graph_versions",
                columns: new[] { "SnapshotId", "TenantId", "FormDefinitionId" });

            migrationBuilder.CreateIndex(
                name: "IX_survey_common_branch_graph_versions_TenantId",
                table: "survey_common_branch_graph_versions",
                column: "TenantId");

            migrationBuilder.CreateIndex(
                name: "UX_aq_common_branch_graph_source",
                table: "survey_common_branch_graph_versions",
                columns: new[] { "TenantId", "CommonVersionId", "SnapshotId" },
                unique: true);

            migrationBuilder.Sql("""
                CREATE TRIGGER survey_common_branch_graph_versions_immutable
                BEFORE UPDATE OR DELETE ON survey_common_branch_graph_versions
                FOR EACH ROW EXECUTE FUNCTION guard_survey_publication_immutability();
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                LOCK TABLE survey_common_branch_graph_versions IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM survey_common_branch_graph_versions) THEN
                        RAISE EXCEPTION 'Cannot remove the AQ common branch graph table while it contains graph versions'
                            USING ERRCODE = '23514';
                    END IF;
                END;
                $$;
                """);

            migrationBuilder.DropTable(
                name: "survey_common_branch_graph_versions");

            migrationBuilder.DropUniqueConstraint(
                name: "AK_survey_branch_review_snapshots_Id_TenantId_FormDefinitionId",
                table: "survey_branch_review_snapshots");
        }
    }
}
