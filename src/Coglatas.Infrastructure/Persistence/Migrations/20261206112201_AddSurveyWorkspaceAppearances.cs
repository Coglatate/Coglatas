using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddSurveyWorkspaceAppearances : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "survey_workspace_appearances",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    WorkspaceId = table.Column<Guid>(type: "uuid", nullable: false),
                    Revision = table.Column<long>(type: "bigint", nullable: false),
                    TokensJson = table.Column<string>(type: "character varying(512)", maxLength: 512, nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_survey_workspace_appearances", x => x.Id);
                    table.CheckConstraint("CK_survey_workspace_appearances_revision", "\"Revision\" > 0");
                    table.CheckConstraint("CK_survey_workspace_appearances_tokens", "octet_length(\"TokensJson\") BETWEEN 2 AND 512");
                    table.ForeignKey(
                        name: "FK_survey_workspace_appearances_workspaces_WorkspaceId_TenantId",
                        columns: x => new { x.WorkspaceId, x.TenantId },
                        principalTable: "workspaces",
                        principalColumns: new[] { "Id", "TenantId" },
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_survey_workspace_appearances_TenantId",
                table: "survey_workspace_appearances",
                column: "TenantId");

            migrationBuilder.CreateIndex(
                name: "IX_survey_workspace_appearances_TenantId_WorkspaceId",
                table: "survey_workspace_appearances",
                columns: new[] { "TenantId", "WorkspaceId" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_survey_workspace_appearances_WorkspaceId_TenantId",
                table: "survey_workspace_appearances",
                columns: new[] { "WorkspaceId", "TenantId" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "survey_workspace_appearances");
        }
    }
}
