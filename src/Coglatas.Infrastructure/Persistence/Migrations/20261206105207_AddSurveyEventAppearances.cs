using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddSurveyEventAppearances : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "survey_event_appearances",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    EventId = table.Column<Guid>(type: "uuid", nullable: false),
                    Revision = table.Column<long>(type: "bigint", nullable: false),
                    TokensJson = table.Column<string>(type: "character varying(512)", maxLength: 512, nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_survey_event_appearances", x => x.Id);
                    table.CheckConstraint("CK_survey_event_appearances_revision", "\"Revision\" > 0");
                    table.CheckConstraint("CK_survey_event_appearances_tokens", "octet_length(\"TokensJson\") BETWEEN 2 AND 512");
                    table.ForeignKey(
                        name: "FK_survey_event_appearances_activity_events_EventId_TenantId",
                        columns: x => new { x.EventId, x.TenantId },
                        principalTable: "activity_events",
                        principalColumns: new[] { "Id", "TenantId" },
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_survey_event_appearances_EventId_TenantId",
                table: "survey_event_appearances",
                columns: new[] { "EventId", "TenantId" });

            migrationBuilder.CreateIndex(
                name: "IX_survey_event_appearances_TenantId",
                table: "survey_event_appearances",
                column: "TenantId");

            migrationBuilder.CreateIndex(
                name: "IX_survey_event_appearances_TenantId_EventId",
                table: "survey_event_appearances",
                columns: new[] { "TenantId", "EventId" },
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "survey_event_appearances");
        }
    }
}
