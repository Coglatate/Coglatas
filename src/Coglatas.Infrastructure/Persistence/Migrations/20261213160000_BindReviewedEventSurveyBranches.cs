using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class BindReviewedEventSurveyBranches : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_published_survey_schema_version_pair",
                table: "published_survey_schemas");

            migrationBuilder.AddColumn<Guid>(
                name: "PublicBranchGraphVersionId",
                table: "published_survey_schemas",
                type: "uuid",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_published_survey_schema_version_pair",
                table: "published_survey_schemas",
                columns: new[] { "SurveyTargetId", "TenantId", "FormVersionId", "TargetQuestionSetVersionId" },
                unique: true,
                filter: "\"PublicBranchGraphVersionId\" IS NULL");

            migrationBuilder.CreateIndex(
                name: "IX_published_survey_schemas_PublicBranchGraphVersionId_TenantI~",
                table: "published_survey_schemas",
                columns: new[] { "PublicBranchGraphVersionId", "TenantId", "FormDefinitionId", "FormVersionId" });

            migrationBuilder.AddCheckConstraint(
                name: "CK_published_survey_schema_public_branch_snapshot",
                table: "published_survey_schemas",
                sql: " \"PublicBranchGraphVersionId\" IS NULL OR \"BranchSnapshotJson\" IS NOT NULL ");

            migrationBuilder.AddForeignKey(
                name: "FK_published_survey_schema_public_branch_graph",
                table: "published_survey_schemas",
                columns: new[] { "PublicBranchGraphVersionId", "TenantId", "FormDefinitionId", "FormVersionId" },
                principalTable: "survey_common_branch_graph_versions",
                principalColumns: new[] { "Id", "TenantId", "FormDefinitionId", "CommonVersionId" },
                onDelete: ReferentialAction.Restrict);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM published_survey_schemas WHERE "PublicBranchGraphVersionId" IS NOT NULL) THEN
                        RAISE EXCEPTION 'Cannot downgrade while Event Survey public branching publications exist.'
                            USING ERRCODE = 'check_violation';
                    END IF;
                END $$;
                """);

            migrationBuilder.DropForeignKey(
                name: "FK_published_survey_schema_public_branch_graph",
                table: "published_survey_schemas");

            migrationBuilder.DropIndex(
                name: "IX_published_survey_schema_version_pair",
                table: "published_survey_schemas");

            migrationBuilder.DropIndex(
                name: "IX_published_survey_schemas_PublicBranchGraphVersionId_TenantI~",
                table: "published_survey_schemas");

            migrationBuilder.DropCheckConstraint(
                name: "CK_published_survey_schema_public_branch_snapshot",
                table: "published_survey_schemas");

            migrationBuilder.DropColumn(
                name: "PublicBranchGraphVersionId",
                table: "published_survey_schemas");

            migrationBuilder.CreateIndex(
                name: "IX_published_survey_schema_version_pair",
                table: "published_survey_schemas",
                columns: new[] { "SurveyTargetId", "TenantId", "FormVersionId", "TargetQuestionSetVersionId" },
                unique: true);
        }
    }
}
