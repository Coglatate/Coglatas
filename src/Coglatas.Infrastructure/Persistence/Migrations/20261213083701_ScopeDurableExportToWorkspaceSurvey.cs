using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class ScopeDurableExportToWorkspaceSurvey : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AlterColumn<Guid>(
                name: "PresentationId",
                table: "survey_feedback_export_requests",
                type: "uuid",
                nullable: true,
                oldClrType: typeof(Guid),
                oldType: "uuid");

            migrationBuilder.AddColumn<Guid>(
                name: "FormDefinitionId",
                table: "survey_feedback_export_requests",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<Guid>(
                name: "FormVersionId",
                table: "survey_feedback_export_requests",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<Guid>(
                name: "WorkspaceSurveyPublicationId",
                table: "survey_feedback_export_requests",
                type: "uuid",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_survey_feedback_export_requests_FormVersionId_TenantId_Form~",
                table: "survey_feedback_export_requests",
                columns: new[] { "FormVersionId", "TenantId", "FormDefinitionId" });

            migrationBuilder.CreateIndex(
                name: "IX_survey_feedback_export_requests_WorkspaceSurveyPublicationI~",
                table: "survey_feedback_export_requests",
                columns: new[] { "WorkspaceSurveyPublicationId", "TenantId", "FormDefinitionId" });

            migrationBuilder.AddCheckConstraint(
                name: "CK_survey_feedback_export_requests_source",
                table: "survey_feedback_export_requests",
                sql: "(\"PresentationId\" IS NOT NULL AND \"WorkspaceSurveyPublicationId\" IS NULL AND \"FormDefinitionId\" IS NULL AND \"FormVersionId\" IS NULL) OR\n(\"PresentationId\" IS NULL AND \"WorkspaceSurveyPublicationId\" IS NOT NULL AND \"FormDefinitionId\" IS NOT NULL AND \"FormVersionId\" IS NOT NULL)");

            migrationBuilder.AddForeignKey(
                name: "FK_survey_feedback_export_requests_form_versions_FormVersionId~",
                table: "survey_feedback_export_requests",
                columns: new[] { "FormVersionId", "TenantId", "FormDefinitionId" },
                principalTable: "form_versions",
                principalColumns: new[] { "Id", "TenantId", "FormDefinitionId" },
                onDelete: ReferentialAction.Restrict);

            migrationBuilder.AddForeignKey(
                name: "FK_survey_feedback_export_requests_workspace_survey_publicatio~",
                table: "survey_feedback_export_requests",
                columns: new[] { "WorkspaceSurveyPublicationId", "TenantId", "FormDefinitionId" },
                principalTable: "workspace_survey_publications",
                principalColumns: new[] { "Id", "TenantId", "FormDefinitionId" },
                onDelete: ReferentialAction.Restrict);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                LOCK TABLE survey_feedback_export_requests IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM survey_feedback_export_requests WHERE "WorkspaceSurveyPublicationId" IS NOT NULL) THEN
                        RAISE EXCEPTION 'Cannot remove the Workspace Survey export scope while export requests exist'
                            USING ERRCODE = '23514';
                    END IF;
                END;
                $$;
                """);

            migrationBuilder.DropForeignKey(
                name: "FK_survey_feedback_export_requests_form_versions_FormVersionId~",
                table: "survey_feedback_export_requests");

            migrationBuilder.DropForeignKey(
                name: "FK_survey_feedback_export_requests_workspace_survey_publicatio~",
                table: "survey_feedback_export_requests");

            migrationBuilder.DropIndex(
                name: "IX_survey_feedback_export_requests_FormVersionId_TenantId_Form~",
                table: "survey_feedback_export_requests");

            migrationBuilder.DropIndex(
                name: "IX_survey_feedback_export_requests_WorkspaceSurveyPublicationI~",
                table: "survey_feedback_export_requests");

            migrationBuilder.DropCheckConstraint(
                name: "CK_survey_feedback_export_requests_source",
                table: "survey_feedback_export_requests");

            migrationBuilder.DropColumn(
                name: "FormDefinitionId",
                table: "survey_feedback_export_requests");

            migrationBuilder.DropColumn(
                name: "FormVersionId",
                table: "survey_feedback_export_requests");

            migrationBuilder.DropColumn(
                name: "WorkspaceSurveyPublicationId",
                table: "survey_feedback_export_requests");

            migrationBuilder.AlterColumn<Guid>(
                name: "PresentationId",
                table: "survey_feedback_export_requests",
                type: "uuid",
                nullable: false,
                defaultValue: new Guid("00000000-0000-0000-0000-000000000000"),
                oldClrType: typeof(Guid),
                oldType: "uuid",
                oldNullable: true);
        }
    }
}
