using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class BindWorkspaceSurveyPublicEntry : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropCheckConstraint(
                name: "CK_survey_public_codes_subject",
                table: "survey_public_codes");

            migrationBuilder.DropCheckConstraint(
                name: "CK_form_submissions_shape",
                table: "form_submissions");

            migrationBuilder.AddColumn<Guid>(
                name: "WorkspaceSurveyPublicationId",
                table: "survey_public_codes",
                type: "uuid",
                nullable: true);

            migrationBuilder.AlterColumn<Guid>(
                name: "SurveyTargetId",
                table: "submission_idempotency",
                type: "uuid",
                nullable: true,
                oldClrType: typeof(Guid),
                oldType: "uuid");

            migrationBuilder.AddColumn<Guid>(
                name: "WorkspaceSurveyPublicationId",
                table: "submission_idempotency",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<Guid>(
                name: "WorkspaceSurveyPublicationId",
                table: "form_submissions",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddUniqueConstraint(
                name: "AK_workspace_survey_publications_Id_TenantId",
                table: "workspace_survey_publications",
                columns: new[] { "Id", "TenantId" });

            migrationBuilder.AddUniqueConstraint(
                name: "AK_workspace_survey_publications_Id_TenantId_FormDefinitionId",
                table: "workspace_survey_publications",
                columns: new[] { "Id", "TenantId", "FormDefinitionId" });

            migrationBuilder.CreateIndex(
                name: "IX_survey_public_codes_TenantId_WorkspaceSurveyPublicationId",
                table: "survey_public_codes",
                columns: new[] { "TenantId", "WorkspaceSurveyPublicationId" },
                unique: true,
                filter: " \"WorkspaceSurveyPublicationId\" IS NOT NULL AND \"RevokedAtUtc\" IS NULL ");

            migrationBuilder.CreateIndex(
                name: "IX_survey_public_codes_WorkspaceSurveyPublicationId_TenantId",
                table: "survey_public_codes",
                columns: new[] { "WorkspaceSurveyPublicationId", "TenantId" });

            migrationBuilder.AddCheckConstraint(
                name: "CK_survey_public_codes_subject",
                table: "survey_public_codes",
                sql: "num_nonnulls(\"EventId\", \"SurveyTargetId\", \"WorkspaceSurveyPublicationId\") = 1");

            migrationBuilder.CreateIndex(
                name: "IX_submission_idempotency_TenantId_WorkspaceSurveyPublicationI~",
                table: "submission_idempotency",
                columns: new[] { "TenantId", "WorkspaceSurveyPublicationId", "KeyDigest" },
                unique: true,
                filter: " \"WorkspaceSurveyPublicationId\" IS NOT NULL ");

            migrationBuilder.CreateIndex(
                name: "IX_submission_idempotency_WorkspaceSurveyPublicationId_TenantId",
                table: "submission_idempotency",
                columns: new[] { "WorkspaceSurveyPublicationId", "TenantId" });

            migrationBuilder.AddCheckConstraint(
                name: "CK_submission_idempotency_subject",
                table: "submission_idempotency",
                sql: "num_nonnulls(\"SurveyTargetId\", \"WorkspaceSurveyPublicationId\") = 1");

            migrationBuilder.CreateIndex(
                name: "IX_form_submissions_TenantId_WorkspaceSurveyPublicationId_Subm~",
                table: "form_submissions",
                columns: new[] { "TenantId", "WorkspaceSurveyPublicationId", "SubmittedAtUtc", "Id" },
                filter: " \"WorkspaceSurveyPublicationId\" IS NOT NULL ");

            migrationBuilder.CreateIndex(
                name: "IX_form_submissions_WorkspaceSurveyPublicationId_TenantId_Form~",
                table: "form_submissions",
                columns: new[] { "WorkspaceSurveyPublicationId", "TenantId", "FormDefinitionId" });

            migrationBuilder.AddCheckConstraint(
                name: "CK_form_submissions_shape",
                table: "form_submissions",
                sql: "(\"SurveyTargetId\" IS NULL AND \"PublishedSurveySchemaId\" IS NULL AND\n    (\"WorkspaceSurveyPublicationId\" IS NULL OR \"RespondentUserId\" IS NULL)) OR\n(\"SurveyTargetId\" IS NOT NULL AND \"PublishedSurveySchemaId\" IS NOT NULL AND\n    \"WorkspaceSurveyPublicationId\" IS NULL AND \"RespondentUserId\" IS NULL)");

            migrationBuilder.AddForeignKey(
                name: "FK_form_submissions_workspace_survey_publications_WorkspaceSur~",
                table: "form_submissions",
                columns: new[] { "WorkspaceSurveyPublicationId", "TenantId", "FormDefinitionId" },
                principalTable: "workspace_survey_publications",
                principalColumns: new[] { "Id", "TenantId", "FormDefinitionId" },
                onDelete: ReferentialAction.Restrict);

            migrationBuilder.AddForeignKey(
                name: "FK_submission_idempotency_workspace_survey_publications_Worksp~",
                table: "submission_idempotency",
                columns: new[] { "WorkspaceSurveyPublicationId", "TenantId" },
                principalTable: "workspace_survey_publications",
                principalColumns: new[] { "Id", "TenantId" },
                onDelete: ReferentialAction.Restrict);

            migrationBuilder.AddForeignKey(
                name: "FK_survey_public_codes_workspace_survey_publications_Workspace~",
                table: "survey_public_codes",
                columns: new[] { "WorkspaceSurveyPublicationId", "TenantId" },
                principalTable: "workspace_survey_publications",
                principalColumns: new[] { "Id", "TenantId" },
                onDelete: ReferentialAction.Restrict);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                LOCK TABLE form_submissions, submission_idempotency, survey_public_codes IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM form_submissions WHERE "WorkspaceSurveyPublicationId" IS NOT NULL)
                        OR EXISTS (SELECT 1 FROM submission_idempotency WHERE "WorkspaceSurveyPublicationId" IS NOT NULL)
                        OR EXISTS (SELECT 1 FROM survey_public_codes WHERE "WorkspaceSurveyPublicationId" IS NOT NULL) THEN
                        RAISE EXCEPTION 'Cannot remove Workspace Survey public entry history while bindings exist'
                            USING ERRCODE = '23514';
                    END IF;
                END;
                $$;
                """);

            migrationBuilder.DropForeignKey(
                name: "FK_form_submissions_workspace_survey_publications_WorkspaceSur~",
                table: "form_submissions");

            migrationBuilder.DropForeignKey(
                name: "FK_submission_idempotency_workspace_survey_publications_Worksp~",
                table: "submission_idempotency");

            migrationBuilder.DropForeignKey(
                name: "FK_survey_public_codes_workspace_survey_publications_Workspace~",
                table: "survey_public_codes");

            migrationBuilder.DropUniqueConstraint(
                name: "AK_workspace_survey_publications_Id_TenantId",
                table: "workspace_survey_publications");

            migrationBuilder.DropUniqueConstraint(
                name: "AK_workspace_survey_publications_Id_TenantId_FormDefinitionId",
                table: "workspace_survey_publications");

            migrationBuilder.DropIndex(
                name: "IX_survey_public_codes_TenantId_WorkspaceSurveyPublicationId",
                table: "survey_public_codes");

            migrationBuilder.DropIndex(
                name: "IX_survey_public_codes_WorkspaceSurveyPublicationId_TenantId",
                table: "survey_public_codes");

            migrationBuilder.DropCheckConstraint(
                name: "CK_survey_public_codes_subject",
                table: "survey_public_codes");

            migrationBuilder.DropIndex(
                name: "IX_submission_idempotency_TenantId_WorkspaceSurveyPublicationI~",
                table: "submission_idempotency");

            migrationBuilder.DropIndex(
                name: "IX_submission_idempotency_WorkspaceSurveyPublicationId_TenantId",
                table: "submission_idempotency");

            migrationBuilder.DropCheckConstraint(
                name: "CK_submission_idempotency_subject",
                table: "submission_idempotency");

            migrationBuilder.DropIndex(
                name: "IX_form_submissions_TenantId_WorkspaceSurveyPublicationId_Subm~",
                table: "form_submissions");

            migrationBuilder.DropIndex(
                name: "IX_form_submissions_WorkspaceSurveyPublicationId_TenantId_Form~",
                table: "form_submissions");

            migrationBuilder.DropCheckConstraint(
                name: "CK_form_submissions_shape",
                table: "form_submissions");

            migrationBuilder.DropColumn(
                name: "WorkspaceSurveyPublicationId",
                table: "survey_public_codes");

            migrationBuilder.DropColumn(
                name: "WorkspaceSurveyPublicationId",
                table: "submission_idempotency");

            migrationBuilder.DropColumn(
                name: "WorkspaceSurveyPublicationId",
                table: "form_submissions");

            migrationBuilder.AlterColumn<Guid>(
                name: "SurveyTargetId",
                table: "submission_idempotency",
                type: "uuid",
                nullable: false,
                defaultValue: new Guid("00000000-0000-0000-0000-000000000000"),
                oldClrType: typeof(Guid),
                oldType: "uuid",
                oldNullable: true);

            migrationBuilder.AddCheckConstraint(
                name: "CK_survey_public_codes_subject",
                table: "survey_public_codes",
                sql: "num_nonnulls(\"EventId\", \"SurveyTargetId\") = 1");

            migrationBuilder.AddCheckConstraint(
                name: "CK_form_submissions_shape",
                table: "form_submissions",
                sql: "(\"SurveyTargetId\" IS NULL AND \"PublishedSurveySchemaId\" IS NULL) OR\n(\"SurveyTargetId\" IS NOT NULL AND \"PublishedSurveySchemaId\" IS NOT NULL AND \"RespondentUserId\" IS NULL)");
        }
    }
}
