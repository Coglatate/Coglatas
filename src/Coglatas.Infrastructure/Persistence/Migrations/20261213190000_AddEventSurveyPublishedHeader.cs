using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddEventSurveyPublishedHeader : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AlterColumn<Guid>(
                name: "WorkspaceSurveyPublicationId",
                table: "survey_published_headers",
                type: "uuid",
                nullable: true,
                oldClrType: typeof(Guid),
                oldType: "uuid");

            migrationBuilder.AddColumn<Guid>(
                name: "PublishedSurveySchemaId",
                table: "survey_published_headers",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<Guid>(
                name: "SurveyTargetId",
                table: "survey_published_headers",
                type: "uuid",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_survey_published_headers_PublishedSurveySchemaId_TenantId_S~",
                table: "survey_published_headers",
                columns: new[] { "PublishedSurveySchemaId", "TenantId", "SurveyTargetId", "FormDefinitionId", "FormVersionId" });

            migrationBuilder.CreateIndex(
                name: "IX_survey_published_headers_TenantId_SurveyTargetId",
                table: "survey_published_headers",
                columns: new[] { "TenantId", "SurveyTargetId" },
                unique: true,
                filter: " \"SurveyTargetId\" IS NOT NULL AND \"RevokedAtUtc\" IS NULL ");

            migrationBuilder.AddCheckConstraint(
                name: "CK_survey_published_headers_scope",
                table: "survey_published_headers",
                sql: "(\"WorkspaceSurveyPublicationId\" IS NOT NULL AND \"SurveyTargetId\" IS NULL AND \"PublishedSurveySchemaId\" IS NULL) OR\n(\"WorkspaceSurveyPublicationId\" IS NULL AND \"SurveyTargetId\" IS NOT NULL AND \"PublishedSurveySchemaId\" IS NOT NULL)");

            migrationBuilder.AddForeignKey(
                name: "FK_survey_published_headers_published_survey_schemas_Published~",
                table: "survey_published_headers",
                columns: new[] { "PublishedSurveySchemaId", "TenantId", "SurveyTargetId", "FormDefinitionId", "FormVersionId" },
                principalTable: "published_survey_schemas",
                principalColumns: new[] { "Id", "TenantId", "SurveyTargetId", "FormDefinitionId", "FormVersionId" },
                onDelete: ReferentialAction.Restrict);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM survey_published_headers WHERE "SurveyTargetId" IS NOT NULL) THEN
                        RAISE EXCEPTION 'Event Survey image approval history must be preserved.';
                    END IF;
                END $$;
                """);

            migrationBuilder.DropForeignKey(
                name: "FK_survey_published_headers_published_survey_schemas_Published~",
                table: "survey_published_headers");

            migrationBuilder.DropIndex(
                name: "IX_survey_published_headers_PublishedSurveySchemaId_TenantId_S~",
                table: "survey_published_headers");

            migrationBuilder.DropIndex(
                name: "IX_survey_published_headers_TenantId_SurveyTargetId",
                table: "survey_published_headers");

            migrationBuilder.DropCheckConstraint(
                name: "CK_survey_published_headers_scope",
                table: "survey_published_headers");

            migrationBuilder.DropColumn(
                name: "PublishedSurveySchemaId",
                table: "survey_published_headers");

            migrationBuilder.DropColumn(
                name: "SurveyTargetId",
                table: "survey_published_headers");

            migrationBuilder.AlterColumn<Guid>(
                name: "WorkspaceSurveyPublicationId",
                table: "survey_published_headers",
                type: "uuid",
                nullable: false,
                oldClrType: typeof(Guid),
                oldType: "uuid",
                oldNullable: true);
        }
    }
}
