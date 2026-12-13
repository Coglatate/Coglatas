using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddSurveyTestPublicationBindings : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddUniqueConstraint(
                name: "AK_survey_common_branch_graph_versions_Id_TenantId_FormDefinit~",
                table: "survey_common_branch_graph_versions",
                columns: new[] { "Id", "TenantId", "FormDefinitionId", "CommonVersionId" });

            migrationBuilder.CreateTable(
                name: "survey_test_publication_bindings",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    SurveyTargetId = table.Column<Guid>(type: "uuid", nullable: false),
                    FormDefinitionId = table.Column<Guid>(type: "uuid", nullable: false),
                    CommonVersionId = table.Column<Guid>(type: "uuid", nullable: false),
                    LinearPublicationId = table.Column<Guid>(type: "uuid", nullable: false),
                    BranchGraphVersionId = table.Column<Guid>(type: "uuid", nullable: false),
                    PublishedByUserId = table.Column<Guid>(type: "uuid", nullable: false),
                    Revision = table.Column<long>(type: "bigint", nullable: false),
                    SchemaDigest = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    PublishedAtUtc = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_survey_test_publication_bindings", x => x.Id);
                    table.CheckConstraint("CK_survey_test_publication_bindings_digest", " \"SchemaDigest\" ~ '^[0-9a-f]{64}$' ");
                    table.CheckConstraint("CK_survey_test_publication_bindings_revision", " \"Revision\" > 0 ");
                    table.ForeignKey(
                        name: "FK_survey_test_publication_bindings_published_survey_schemas_L~",
                        columns: x => new { x.LinearPublicationId, x.TenantId, x.SurveyTargetId, x.FormDefinitionId, x.CommonVersionId },
                        principalTable: "published_survey_schemas",
                        principalColumns: new[] { "Id", "TenantId", "SurveyTargetId", "FormDefinitionId", "FormVersionId" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_survey_test_publication_bindings_survey_common_branch_graph~",
                        columns: x => new { x.BranchGraphVersionId, x.TenantId, x.FormDefinitionId, x.CommonVersionId },
                        principalTable: "survey_common_branch_graph_versions",
                        principalColumns: new[] { "Id", "TenantId", "FormDefinitionId", "CommonVersionId" },
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_survey_test_publication_bindings_BranchGraphVersionId_Tenan~",
                table: "survey_test_publication_bindings",
                columns: new[] { "BranchGraphVersionId", "TenantId", "FormDefinitionId", "CommonVersionId" });

            migrationBuilder.CreateIndex(
                name: "IX_survey_test_publication_bindings_LinearPublicationId_Tenant~",
                table: "survey_test_publication_bindings",
                columns: new[] { "LinearPublicationId", "TenantId", "SurveyTargetId", "FormDefinitionId", "CommonVersionId" });

            migrationBuilder.CreateIndex(
                name: "IX_survey_test_publication_bindings_TenantId",
                table: "survey_test_publication_bindings",
                column: "TenantId");

            migrationBuilder.CreateIndex(
                name: "IX_survey_test_publication_bindings_TenantId_SurveyTargetId_Re~",
                table: "survey_test_publication_bindings",
                columns: new[] { "TenantId", "SurveyTargetId", "Revision" },
                unique: true);

            migrationBuilder.Sql("""
                CREATE TRIGGER survey_test_publication_bindings_immutable
                BEFORE UPDATE OR DELETE ON survey_test_publication_bindings
                FOR EACH ROW EXECUTE FUNCTION guard_survey_publication_immutability();
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                LOCK TABLE survey_test_publication_bindings IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM survey_test_publication_bindings) THEN
                        RAISE EXCEPTION 'Cannot remove the AQ Test publication binding table while it contains Test publication bindings'
                            USING ERRCODE = '23514';
                    END IF;
                END;
                $$;
                """);

            migrationBuilder.DropTable(
                name: "survey_test_publication_bindings");

            migrationBuilder.DropUniqueConstraint(
                name: "AK_survey_common_branch_graph_versions_Id_TenantId_FormDefinit~",
                table: "survey_common_branch_graph_versions");
        }
    }
}
