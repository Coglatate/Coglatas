using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    public partial class AddSharedRegistrationOwnSurveyAuthoring : Migration
    {
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<bool>(
                name: "EnableOwnSurveyAuthoring",
                table: "shared_registration_links",
                type: "boolean",
                nullable: false,
                defaultValue: false);
        }

        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // A downgrade must not silently discard an enabled enrollment policy.
            migrationBuilder.Sql("""
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM shared_registration_links WHERE "EnableOwnSurveyAuthoring") THEN
                        RAISE EXCEPTION 'Cannot downgrade an enabled own-survey registration policy.';
                    END IF;
                END $$;
                """);
            migrationBuilder.DropColumn(name: "EnableOwnSurveyAuthoring", table: "shared_registration_links");
        }
    }
}
