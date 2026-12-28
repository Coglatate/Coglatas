using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddSurveyDefaultTemplatePolicies : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddUniqueConstraint(
                name: "AK_survey_template_versions_Id_TemplateId_TenantId",
                table: "survey_template_versions",
                columns: new[] { "Id", "TemplateId", "TenantId" });

            migrationBuilder.CreateTable(
                name: "survey_creation_intents",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    ActorId = table.Column<Guid>(type: "uuid", nullable: false),
                    IntentId = table.Column<Guid>(type: "uuid", nullable: false),
                    FormId = table.Column<Guid>(type: "uuid", nullable: false),
                    RequestDigest = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_survey_creation_intents", x => x.Id);
                    table.ForeignKey(
                        name: "FK_survey_creation_intents_form_definitions_FormId_TenantId",
                        columns: x => new { x.FormId, x.TenantId },
                        principalTable: "form_definitions",
                        principalColumns: new[] { "Id", "TenantId" },
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "survey_default_template_policies",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    WorkspaceId = table.Column<Guid>(type: "uuid", nullable: true),
                    Mode = table.Column<string>(type: "character varying(16)", maxLength: 16, nullable: false),
                    TemplateId = table.Column<Guid>(type: "uuid", nullable: true),
                    TemplateVersionId = table.Column<Guid>(type: "uuid", nullable: true),
                    Revision = table.Column<long>(type: "bigint", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_survey_default_template_policies", x => x.Id);
                    table.CheckConstraint("CK_survey_default_template_policies_mode", "(\"Mode\" IN ('Default', 'Required') AND \"TemplateId\" IS NOT NULL AND \"TemplateVersionId\" IS NOT NULL)\nOR (\"Mode\" = 'Disabled' AND \"TemplateId\" IS NULL AND \"TemplateVersionId\" IS NULL)\nOR (\"Mode\" = 'Inherit' AND \"WorkspaceId\" IS NOT NULL AND \"TemplateId\" IS NULL AND \"TemplateVersionId\" IS NULL)");
                    table.CheckConstraint("CK_survey_default_template_policies_revision", " \"Revision\" > 0 ");
                    table.ForeignKey(
                        name: "FK_survey_default_template_policies_survey_template_versions_T~",
                        columns: x => new { x.TemplateVersionId, x.TemplateId, x.TenantId },
                        principalTable: "survey_template_versions",
                        principalColumns: new[] { "Id", "TemplateId", "TenantId" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_survey_default_template_policies_tenants_TenantId",
                        column: x => x.TenantId,
                        principalTable: "tenants",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_survey_default_template_policies_workspaces_WorkspaceId_Ten~",
                        columns: x => new { x.WorkspaceId, x.TenantId },
                        principalTable: "workspaces",
                        principalColumns: new[] { "Id", "TenantId" },
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_survey_creation_intents_FormId_TenantId",
                table: "survey_creation_intents",
                columns: new[] { "FormId", "TenantId" });

            migrationBuilder.CreateIndex(
                name: "IX_survey_creation_intents_TenantId",
                table: "survey_creation_intents",
                column: "TenantId");

            migrationBuilder.CreateIndex(
                name: "IX_survey_creation_intents_TenantId_ActorId_IntentId",
                table: "survey_creation_intents",
                columns: new[] { "TenantId", "ActorId", "IntentId" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_survey_creation_intents_TenantId_FormId",
                table: "survey_creation_intents",
                columns: new[] { "TenantId", "FormId" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_survey_default_template_policies_TemplateVersionId_Template~",
                table: "survey_default_template_policies",
                columns: new[] { "TemplateVersionId", "TemplateId", "TenantId" });

            migrationBuilder.CreateIndex(
                name: "IX_survey_default_template_policies_TenantId",
                table: "survey_default_template_policies",
                column: "TenantId");

            migrationBuilder.CreateIndex(
                name: "IX_survey_default_template_policies_TenantId_WorkspaceId",
                table: "survey_default_template_policies",
                columns: new[] { "TenantId", "WorkspaceId" },
                unique: true)
                .Annotation("Npgsql:NullsDistinct", false);

            migrationBuilder.CreateIndex(
                name: "IX_survey_default_template_policies_WorkspaceId_TenantId",
                table: "survey_default_template_policies",
                columns: new[] { "WorkspaceId", "TenantId" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "survey_creation_intents");

            migrationBuilder.DropTable(
                name: "survey_default_template_policies");

            migrationBuilder.DropUniqueConstraint(
                name: "AK_survey_template_versions_Id_TemplateId_TenantId",
                table: "survey_template_versions");
        }
    }
}
