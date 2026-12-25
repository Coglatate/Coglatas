using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    public partial class AddWorkspaceSurveyOwnerSharing : Migration
    {
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<bool>(
                name: "WorkspaceAdministratorsExcluded",
                table: "form_definitions",
                type: "boolean",
                nullable: false,
                defaultValue: false);
            migrationBuilder.AddColumn<bool>(
                name: "WorkspaceTeachersExcluded",
                table: "form_definitions",
                type: "boolean",
                nullable: false,
                defaultValue: false);
            migrationBuilder.AddColumn<long>(
                name: "WorkspaceSharingRevision",
                table: "form_definitions",
                type: "bigint",
                nullable: false,
                defaultValue: 1L);
        }

        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM form_definitions WHERE "WorkspaceTeachersExcluded" OR "WorkspaceAdministratorsExcluded") THEN
                        RAISE EXCEPTION 'Cannot downgrade an active Workspace Survey privacy policy.';
                    END IF;
                END $$;
                """);
            migrationBuilder.DropColumn(name: "WorkspaceSharingRevision", table: "form_definitions");
            migrationBuilder.DropColumn(name: "WorkspaceTeachersExcluded", table: "form_definitions");
            migrationBuilder.DropColumn(name: "WorkspaceAdministratorsExcluded", table: "form_definitions");
        }
    }
}
