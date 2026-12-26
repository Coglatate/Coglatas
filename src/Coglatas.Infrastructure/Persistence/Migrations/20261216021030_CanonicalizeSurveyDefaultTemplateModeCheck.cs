using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class CanonicalizeSurveyDefaultTemplateModeCheck : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // Match the comparison and array element types before PostgreSQL deparses the check.
            // This keeps the definition stable when pg_restore parses it again.
            migrationBuilder.DropCheckConstraint(
                name: "CK_survey_default_template_policies_mode",
                table: "survey_default_template_policies");

            migrationBuilder.AddCheckConstraint(
                name: "CK_survey_default_template_policies_mode",
                table: "survey_default_template_policies",
                sql: "(\"Mode\"::text IN ('Default', 'Required') AND \"TemplateId\" IS NOT NULL AND \"TemplateVersionId\" IS NOT NULL)\nOR (\"Mode\" = 'Disabled' AND \"TemplateId\" IS NULL AND \"TemplateVersionId\" IS NULL)\nOR (\"Mode\" = 'Inherit' AND \"WorkspaceId\" IS NOT NULL AND \"TemplateId\" IS NULL AND \"TemplateVersionId\" IS NULL)");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropCheckConstraint(
                name: "CK_survey_default_template_policies_mode",
                table: "survey_default_template_policies");

            migrationBuilder.AddCheckConstraint(
                name: "CK_survey_default_template_policies_mode",
                table: "survey_default_template_policies",
                sql: "(\"Mode\" IN ('Default', 'Required') AND \"TemplateId\" IS NOT NULL AND \"TemplateVersionId\" IS NOT NULL)\nOR (\"Mode\" = 'Disabled' AND \"TemplateId\" IS NULL AND \"TemplateVersionId\" IS NULL)\nOR (\"Mode\" = 'Inherit' AND \"WorkspaceId\" IS NOT NULL AND \"TemplateId\" IS NULL AND \"TemplateVersionId\" IS NULL)");
        }
    }
}
