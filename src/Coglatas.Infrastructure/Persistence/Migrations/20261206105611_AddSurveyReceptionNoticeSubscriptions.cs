using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddSurveyReceptionNoticeSubscriptions : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "survey_reception_notice_subscriptions",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    EventId = table.Column<Guid>(type: "uuid", nullable: false),
                    UserId = table.Column<Guid>(type: "uuid", nullable: false),
                    Enabled = table.Column<bool>(type: "boolean", nullable: false),
                    VersionNo = table.Column<long>(type: "bigint", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_survey_reception_notice_subscriptions", x => x.Id);
                    table.CheckConstraint("CK_survey_reception_notice_subscription_version", " \"VersionNo\" > 0 ");
                    table.ForeignKey(
                        name: "FK_survey_reception_notice_subscriptions_activity_events_Event~",
                        columns: x => new { x.EventId, x.TenantId },
                        principalTable: "activity_events",
                        principalColumns: new[] { "Id", "TenantId" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_survey_reception_notice_subscriptions_tenant_users_TenantId~",
                        columns: x => new { x.TenantId, x.UserId },
                        principalTable: "tenant_users",
                        principalColumns: new[] { "TenantId", "UserId" },
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_survey_reception_notice_subscriptions_EventId_TenantId",
                table: "survey_reception_notice_subscriptions",
                columns: new[] { "EventId", "TenantId" });

            migrationBuilder.CreateIndex(
                name: "IX_survey_reception_notice_subscriptions_TenantId",
                table: "survey_reception_notice_subscriptions",
                column: "TenantId");

            migrationBuilder.CreateIndex(
                name: "IX_survey_reception_notice_subscriptions_TenantId_UserId",
                table: "survey_reception_notice_subscriptions",
                columns: new[] { "TenantId", "UserId" });

            migrationBuilder.CreateIndex(
                name: "UX_aq_reception_notice_subscription_user",
                table: "survey_reception_notice_subscriptions",
                columns: new[] { "TenantId", "EventId", "UserId" },
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                LOCK TABLE survey_reception_notice_subscriptions IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM survey_reception_notice_subscriptions) THEN
                        RAISE EXCEPTION 'Cannot remove the Event reception notice subscription table while it contains preferences'
                            USING ERRCODE = '23514';
                    END IF;
                END;
                $$;
                """);

            migrationBuilder.DropTable(
                name: "survey_reception_notice_subscriptions");
        }
    }
}
