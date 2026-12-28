using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    public partial class CanonicalizeSharedRegistrationCapacityCheck : Migration
    {
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // Flatten the BETWEEN expansions into explicit AND operands so PostgreSQL
            // deparse/reparse during logical dump and restore preserves the definition.
            migrationBuilder.DropCheckConstraint(
                name: "CK_shared_registration_links_capacity",
                table: "shared_registration_links");

            migrationBuilder.AddCheckConstraint(
                name: "CK_shared_registration_links_capacity",
                table: "shared_registration_links",
                sql: "\"RegistrationLimit\" >= 1 AND \"RegistrationLimit\" <= 500 AND \"RegistrationCount\" >= 0 AND \"RegistrationCount\" <= \"RegistrationLimit\" AND \"VersionNo\" > 0");
        }

        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropCheckConstraint(
                name: "CK_shared_registration_links_capacity",
                table: "shared_registration_links");

            migrationBuilder.AddCheckConstraint(
                name: "CK_shared_registration_links_capacity",
                table: "shared_registration_links",
                sql: "\"RegistrationLimit\" BETWEEN 1 AND 500 AND \"RegistrationCount\" BETWEEN 0 AND \"RegistrationLimit\" AND \"VersionNo\" > 0");
        }
    }
}
