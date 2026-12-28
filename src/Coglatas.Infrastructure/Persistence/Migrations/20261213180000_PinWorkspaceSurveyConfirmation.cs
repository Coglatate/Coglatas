using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class PinWorkspaceSurveyConfirmation : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "WorkspaceConfirmationMessage",
                table: "form_versions",
                type: "character varying(1000)",
                maxLength: 1000,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "WorkspaceConfirmationMessage",
                table: "form_definitions",
                type: "character varying(1000)",
                maxLength: 1000,
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM form_definitions WHERE "WorkspaceConfirmationMessage" IS NOT NULL) OR
                       EXISTS (SELECT 1 FROM form_versions WHERE "WorkspaceConfirmationMessage" IS NOT NULL) THEN
                        RAISE EXCEPTION 'Cannot downgrade while Workspace Survey confirmation messages exist.'
                            USING ERRCODE = 'check_violation';
                    END IF;
                END $$;
                """);

            migrationBuilder.DropColumn(
                name: "WorkspaceConfirmationMessage",
                table: "form_versions");

            migrationBuilder.DropColumn(
                name: "WorkspaceConfirmationMessage",
                table: "form_definitions");
        }
    }
}
