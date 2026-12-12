using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddScopedSurveyTemplates : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "survey_templates",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    Scope = table.Column<string>(type: "character varying(16)", maxLength: 16, nullable: false),
                    ScopeId = table.Column<Guid>(type: "uuid", nullable: false),
                    Revision = table.Column<long>(type: "bigint", nullable: false),
                    PublishedVersionId = table.Column<Guid>(type: "uuid", nullable: false),
                    Title = table.Column<string>(type: "character varying(200)", maxLength: 200, nullable: false),
                    RetiredAtUtc = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_survey_templates", x => x.Id);
                    table.UniqueConstraint("AK_survey_templates_Id_TenantId", x => new { x.Id, x.TenantId });
                    table.CheckConstraint("CK_survey_templates_revision", " \"Revision\" > 0 ");
                    table.CheckConstraint("CK_survey_templates_scope", " CAST(\"Scope\" AS text) IN ('Personal', 'Workspace', 'Tenant') AND (\"Scope\" <> 'Tenant' OR \"ScopeId\" = \"TenantId\") ");
                });

            migrationBuilder.CreateTable(
                name: "survey_template_versions",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    TemplateId = table.Column<Guid>(type: "uuid", nullable: false),
                    SourceFormVersionId = table.Column<Guid>(type: "uuid", nullable: false),
                    Number = table.Column<long>(type: "bigint", nullable: false),
                    Title = table.Column<string>(type: "character varying(200)", maxLength: 200, nullable: false),
                    SnapshotJson = table.Column<string>(type: "text", nullable: false),
                    PublishedAtUtc = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_survey_template_versions", x => x.Id);
                    table.UniqueConstraint("AK_survey_template_versions_Id_TenantId", x => new { x.Id, x.TenantId });
                    table.CheckConstraint("CK_survey_template_versions_number", " \"Number\" > 0 ");
                    table.ForeignKey(
                        name: "FK_survey_template_versions_form_versions_SourceFormVersionId_~",
                        columns: x => new { x.SourceFormVersionId, x.TenantId },
                        principalTable: "form_versions",
                        principalColumns: new[] { "Id", "TenantId" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_survey_template_versions_survey_templates_TemplateId_Tenant~",
                        columns: x => new { x.TemplateId, x.TenantId },
                        principalTable: "survey_templates",
                        principalColumns: new[] { "Id", "TenantId" },
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "survey_template_instantiations",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    ActorId = table.Column<Guid>(type: "uuid", nullable: false),
                    IntentId = table.Column<Guid>(type: "uuid", nullable: false),
                    TemplateVersionId = table.Column<Guid>(type: "uuid", nullable: false),
                    FormId = table.Column<Guid>(type: "uuid", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_survey_template_instantiations", x => x.Id);
                    table.ForeignKey(
                        name: "FK_survey_template_instantiations_form_definitions_FormId_Tena~",
                        columns: x => new { x.FormId, x.TenantId },
                        principalTable: "form_definitions",
                        principalColumns: new[] { "Id", "TenantId" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_survey_template_instantiations_survey_template_versions_Tem~",
                        columns: x => new { x.TemplateVersionId, x.TenantId },
                        principalTable: "survey_template_versions",
                        principalColumns: new[] { "Id", "TenantId" },
                        onDelete: ReferentialAction.Restrict);
                });

            CreateTemplateIndex(migrationBuilder, "survey_template_instantiations", false, "FormId", "TenantId");

            CreateTemplateIndex(migrationBuilder, "survey_template_instantiations", false, "TemplateVersionId", "TenantId");

            CreateTemplateIndex(migrationBuilder, "survey_template_instantiations", false, "TenantId");

            CreateTemplateIndex(migrationBuilder, "survey_template_instantiations", true, "TenantId", "ActorId", "IntentId");

            CreateTemplateIndex(migrationBuilder, "survey_template_instantiations", true, "TenantId", "FormId");

            CreateTemplateIndex(migrationBuilder, "survey_template_versions", false, "SourceFormVersionId", "TenantId");

            CreateTemplateIndex(migrationBuilder, "survey_template_versions", false, "TemplateId", "TenantId");

            CreateTemplateIndex(migrationBuilder, "survey_template_versions", false, "TenantId");

            CreateTemplateIndex(migrationBuilder, "survey_template_versions", true, "TenantId", "TemplateId", "Number");

            CreateTemplateIndex(migrationBuilder, "survey_templates", false, "TenantId");

            migrationBuilder.CreateIndex(
                name: "IX_survey_templates_TenantId_Scope_ScopeId_Id",
                table: "survey_templates",
                columns: new[] { "TenantId", "Scope", "ScopeId", "Id" },
                filter: " \"RetiredAtUtc\" IS NULL ");
        }

        private static void CreateTemplateIndex(MigrationBuilder migrationBuilder, string table, bool unique, params string[] columns) =>
            migrationBuilder.CreateIndex($"IX_{table}_{string.Join("_", columns)}", table, columns, unique: unique);

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM survey_templates) THEN
                        RAISE EXCEPTION 'Scoped survey templates and their provenance must be preserved before rollback';
                    END IF;
                END $$;
                """);

            migrationBuilder.DropTable(
                name: "survey_template_instantiations");

            migrationBuilder.DropTable(
                name: "survey_template_versions");

            migrationBuilder.DropTable(
                name: "survey_templates");
        }
    }
}
