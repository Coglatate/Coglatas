using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddWorkspaceSurveySubmissionReview : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<bool>(
                name: "RequiresConfirmation",
                table: "workspace_survey_publications",
                type: "boolean",
                nullable: false,
                defaultValue: false);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                LOCK TABLE workspace_survey_publications IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM workspace_survey_publications WHERE "RequiresConfirmation") THEN
                        RAISE EXCEPTION 'Cannot downgrade while Workspace Survey submission review is required.'
                            USING ERRCODE = 'check_violation';
                    END IF;
                END $$;
                """);

            migrationBuilder.DropColumn(
                name: "RequiresConfirmation",
                table: "workspace_survey_publications");
        }
    }
}
