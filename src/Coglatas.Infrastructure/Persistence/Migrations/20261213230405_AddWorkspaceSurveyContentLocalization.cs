using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddWorkspaceSurveyContentLocalization : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "WorkspaceLocalizedContentSnapshotJson",
                table: "form_versions",
                type: "jsonb",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "WorkspaceContentSettingsJson",
                table: "form_definitions",
                type: "jsonb",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                LOCK TABLE form_definitions, form_versions IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM form_definitions WHERE "WorkspaceContentSettingsJson" IS NOT NULL) OR
                       EXISTS (SELECT 1 FROM form_versions WHERE "WorkspaceLocalizedContentSnapshotJson" IS NOT NULL) THEN
                        RAISE EXCEPTION 'Cannot downgrade while Workspace Survey localized content exists.'
                            USING ERRCODE = 'check_violation';
                    END IF;
                END $$;
                """);

            migrationBuilder.DropColumn(
                name: "WorkspaceLocalizedContentSnapshotJson",
                table: "form_versions");

            migrationBuilder.DropColumn(
                name: "WorkspaceContentSettingsJson",
                table: "form_definitions");
        }
    }
}
