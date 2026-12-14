using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddWorkspaceSurveyPublication : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "workspace_survey_publications",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    FormDefinitionId = table.Column<Guid>(type: "uuid", nullable: false),
                    FormVersionId = table.Column<Guid>(type: "uuid", nullable: false),
                    IsReceptionOpen = table.Column<bool>(type: "boolean", nullable: false),
                    VersionNo = table.Column<long>(type: "bigint", nullable: false),
                    CreatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_workspace_survey_publications", x => x.Id);
                    table.ForeignKey(
                        name: "FK_workspace_survey_publications_form_versions_FormVersionId_T~",
                        columns: x => new { x.FormVersionId, x.TenantId, x.FormDefinitionId },
                        principalTable: "form_versions",
                        principalColumns: new[] { "Id", "TenantId", "FormDefinitionId" },
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_workspace_survey_publications_FormVersionId_TenantId_FormDe~",
                table: "workspace_survey_publications",
                columns: new[] { "FormVersionId", "TenantId", "FormDefinitionId" });

            migrationBuilder.CreateIndex(
                name: "IX_workspace_survey_publications_TenantId",
                table: "workspace_survey_publications",
                column: "TenantId");

            migrationBuilder.CreateIndex(
                name: "IX_workspace_survey_publications_TenantId_FormDefinitionId",
                table: "workspace_survey_publications",
                columns: new[] { "TenantId", "FormDefinitionId" },
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                LOCK TABLE workspace_survey_publications IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM workspace_survey_publications) THEN
                        RAISE EXCEPTION 'Cannot remove Workspace Survey publication history while publications exist'
                            USING ERRCODE = '23514';
                    END IF;
                END;
                $$;
                """);

            migrationBuilder.DropTable(
                name: "workspace_survey_publications");
        }
    }
}
