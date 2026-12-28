using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class PinWorkspaceSurveyBranches : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "WorkspaceBranchSnapshotJson",
                table: "form_versions",
                type: "text",
                nullable: true);

            migrationBuilder.AddCheckConstraint(
                name: "CK_form_versions_workspace_branch_bytes",
                table: "form_versions",
                sql: " \"WorkspaceBranchSnapshotJson\" IS NULL OR octet_length(\"WorkspaceBranchSnapshotJson\") BETWEEN 1 AND 65536 ");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropCheckConstraint(
                name: "CK_form_versions_workspace_branch_bytes",
                table: "form_versions");

            migrationBuilder.DropColumn(
                name: "WorkspaceBranchSnapshotJson",
                table: "form_versions");
        }
    }
}
