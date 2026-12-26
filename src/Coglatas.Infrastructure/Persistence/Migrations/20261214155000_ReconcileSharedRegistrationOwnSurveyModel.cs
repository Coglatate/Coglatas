using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    // The prior migrations already own all DDL. Record the combined target
    // model after the independently landed own-survey policy column.
    public partial class ReconcileSharedRegistrationOwnSurveyModel : Migration
    {
        protected override void Up(MigrationBuilder migrationBuilder)
        {
        }

        protected override void Down(MigrationBuilder migrationBuilder)
        {
        }
    }
}
