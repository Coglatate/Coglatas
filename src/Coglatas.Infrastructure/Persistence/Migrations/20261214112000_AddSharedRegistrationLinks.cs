using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    public partial class AddSharedRegistrationLinks : Migration
    {
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddUniqueConstraint(name: "AK_workspaces_TenantId_Id", table: "workspaces",
                columns: new[] { "TenantId", "Id" });

            migrationBuilder.CreateTable(
                name: "shared_registration_links",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    CreatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    ExpiresAtUtc = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    IssuedAtUtc = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    IssuedByUserId = table.Column<Guid>(type: "uuid", nullable: false),
                    RegistrationCount = table.Column<int>(type: "integer", nullable: false),
                    RegistrationLimit = table.Column<int>(type: "integer", nullable: false),
                    RevokedAtUtc = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    TokenHash = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    VersionNo = table.Column<long>(type: "bigint", nullable: false),
                    WorkspaceId = table.Column<Guid>(type: "uuid", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_shared_registration_links", x => x.Id);
                    table.CheckConstraint("CK_shared_registration_links_capacity", "\"RegistrationLimit\" BETWEEN 1 AND 500 AND \"RegistrationCount\" BETWEEN 0 AND \"RegistrationLimit\" AND \"VersionNo\" > 0");
                    table.CheckConstraint("CK_shared_registration_links_dates", "\"ExpiresAtUtc\" > \"IssuedAtUtc\" AND (\"RevokedAtUtc\" IS NULL OR \"RevokedAtUtc\" >= \"IssuedAtUtc\")");
                    table.CheckConstraint("CK_shared_registration_links_hash", "\"TokenHash\" ~ '^[0-9A-F]{64}$'");
                    table.ForeignKey(name: "FK_shared_registration_links_tenants_TenantId",
                        column: x => x.TenantId, principalTable: "tenants", principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(name: "FK_shared_registration_links_users_IssuedByUserId",
                        column: x => x.IssuedByUserId, principalTable: "users", principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(name: "FK_shared_registration_links_workspaces_TenantId_WorkspaceId",
                        columns: x => new { x.TenantId, x.WorkspaceId }, principalTable: "workspaces",
                        principalColumns: new[] { "TenantId", "Id" }, onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(name: "IX_shared_registration_links_CreatedAt", table: "shared_registration_links", column: "CreatedAt");
            migrationBuilder.CreateIndex(name: "IX_shared_registration_links_IssuedByUserId", table: "shared_registration_links", column: "IssuedByUserId");
            migrationBuilder.CreateIndex(name: "IX_shared_registration_links_TenantId", table: "shared_registration_links", column: "TenantId");
            migrationBuilder.CreateIndex(name: "IX_shared_registration_links_TokenHash", table: "shared_registration_links", column: "TokenHash", unique: true);
            migrationBuilder.CreateIndex(name: "IX_shared_registration_links_scope_issue", table: "shared_registration_links", columns: new[] { "TenantId", "WorkspaceId", "IssuedAtUtc", "Id" });
        }

        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                LOCK TABLE shared_registration_links IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM shared_registration_links) THEN
                        RAISE EXCEPTION 'Shared registration links must be retained before rollback' USING ERRCODE = '23514';
                    END IF;
                END $$;
                """);
            migrationBuilder.DropTable(name: "shared_registration_links");
            migrationBuilder.DropUniqueConstraint(name: "AK_workspaces_TenantId_Id", table: "workspaces");
        }
    }
}
