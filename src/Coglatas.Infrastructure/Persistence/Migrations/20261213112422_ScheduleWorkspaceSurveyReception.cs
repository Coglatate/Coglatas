using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class ScheduleWorkspaceSurveyReception : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "ReceptionClosesAtUtc",
                table: "workspace_survey_publications",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "ReceptionOpensAtUtc",
                table: "workspace_survey_publications",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddCheckConstraint(
                name: "CK_workspace_survey_publications_reception_window",
                table: "workspace_survey_publications",
                sql: " \"ReceptionOpensAtUtc\" IS NULL OR \"ReceptionClosesAtUtc\" IS NULL OR \"ReceptionOpensAtUtc\" < \"ReceptionClosesAtUtc\" ");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropCheckConstraint(
                name: "CK_workspace_survey_publications_reception_window",
                table: "workspace_survey_publications");

            migrationBuilder.DropColumn(
                name: "ReceptionClosesAtUtc",
                table: "workspace_survey_publications");

            migrationBuilder.DropColumn(
                name: "ReceptionOpensAtUtc",
                table: "workspace_survey_publications");
        }
    }
}
