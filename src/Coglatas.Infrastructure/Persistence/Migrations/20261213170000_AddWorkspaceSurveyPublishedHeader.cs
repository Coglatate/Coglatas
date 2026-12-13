using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddWorkspaceSurveyPublishedHeader : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "survey_published_headers",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    WorkspaceSurveyPublicationId = table.Column<Guid>(type: "uuid", nullable: false),
                    FormDefinitionId = table.Column<Guid>(type: "uuid", nullable: false),
                    FormVersionId = table.Column<Guid>(type: "uuid", nullable: false),
                    PublicationRevision = table.Column<long>(type: "bigint", nullable: false),
                    WorkspaceId = table.Column<Guid>(type: "uuid", nullable: false),
                    SourceFileObjectId = table.Column<Guid>(type: "uuid", nullable: false),
                    SourceFileVersionId = table.Column<Guid>(type: "uuid", nullable: false),
                    SourceSharingVersion = table.Column<long>(type: "bigint", nullable: false),
                    SourceClassification = table.Column<string>(type: "character varying(40)", maxLength: 40, nullable: false),
                    SourceContentSha256 = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    RepresentationSha256 = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    IsDecorative = table.Column<bool>(type: "boolean", nullable: false),
                    AlternativeText = table.Column<string>(type: "character varying(500)", maxLength: 500, nullable: false),
                    Placement = table.Column<int>(type: "integer", nullable: false),
                    Crop = table.Column<string>(type: "jsonb", nullable: true),
                    Representation = table.Column<byte[]>(type: "bytea", nullable: false),
                    AuthorizedByUserId = table.Column<Guid>(type: "uuid", nullable: false),
                    AuthorizedAtUtc = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    RevokedAtUtc = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    CreatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_survey_published_headers", x => x.Id);
                    table.CheckConstraint("CK_survey_published_headers_representation", "octet_length(\"Representation\") BETWEEN 1 AND 2097152");
                    table.ForeignKey(
                        name: "FK_survey_published_headers_form_versions_FormVersionId_Tenant~",
                        columns: x => new { x.FormVersionId, x.TenantId, x.FormDefinitionId },
                        principalTable: "form_versions",
                        principalColumns: new[] { "Id", "TenantId", "FormDefinitionId" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_survey_published_headers_workspace_survey_publications_Work~",
                        columns: x => new { x.WorkspaceSurveyPublicationId, x.TenantId, x.FormDefinitionId },
                        principalTable: "workspace_survey_publications",
                        principalColumns: new[] { "Id", "TenantId", "FormDefinitionId" },
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_survey_published_headers_FormVersionId_TenantId_FormDefinit~",
                table: "survey_published_headers",
                columns: new[] { "FormVersionId", "TenantId", "FormDefinitionId" });

            migrationBuilder.CreateIndex(
                name: "IX_survey_published_headers_TenantId",
                table: "survey_published_headers",
                column: "TenantId");

            migrationBuilder.CreateIndex(
                name: "IX_survey_published_headers_TenantId_SourceFileObjectId",
                table: "survey_published_headers",
                columns: new[] { "TenantId", "SourceFileObjectId" });

            migrationBuilder.CreateIndex(
                name: "IX_survey_published_headers_TenantId_WorkspaceSurveyPublicatio~",
                table: "survey_published_headers",
                columns: new[] { "TenantId", "WorkspaceSurveyPublicationId" },
                unique: true,
                filter: " \"RevokedAtUtc\" IS NULL ");

            migrationBuilder.CreateIndex(
                name: "IX_survey_published_headers_WorkspaceSurveyPublicationId_Tenan~",
                table: "survey_published_headers",
                columns: new[] { "WorkspaceSurveyPublicationId", "TenantId", "FormDefinitionId" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM survey_published_headers) THEN
                        RAISE EXCEPTION 'Workspace Survey image approval history must be preserved.';
                    END IF;
                END $$;
                """);
            migrationBuilder.DropTable(
                name: "survey_published_headers");
        }
    }
}
