using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Coglatas.Infrastructure.Persistence.Migrations;

/// <summary>
/// Authentication-boundary relations accessed only by the federation repository.
/// They are SQL-managed, following the existing source-policy document precedent.
/// No credentials, provider tokens, or school-specific values are seeded.
/// </summary>
[DbContext(typeof(AppDbContext))]
[Migration("20261208100000_AddFederatedIdentityPersistence")]
public sealed class AddFederatedIdentityPersistence : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            CREATE TABLE federated_identity_connections (
                "Id" uuid PRIMARY KEY,
                "TenantId" uuid NOT NULL REFERENCES tenants ("Id") ON DELETE RESTRICT,
                "Issuer" varchar(512) COLLATE "C" NOT NULL,
                "ClientId" varchar(512) COLLATE "C" NOT NULL,
                "AllowedHostedDomains" text[] NOT NULL,
                "Enabled" boolean NOT NULL DEFAULT FALSE,
                "CreatedAtUtc" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
                CONSTRAINT "CK_federated_connection_nonempty" CHECK (
                    length("Issuer") > 0 AND length("ClientId") > 0
                    AND cardinality("AllowedHostedDomains") > 0
                    AND array_ndims("AllowedHostedDomains") = 1
                    AND array_position("AllowedHostedDomains", NULL) IS NULL
                    AND array_position("AllowedHostedDomains", '') IS NULL
                )
            );
            CREATE INDEX "IX_federated_connections_TenantId"
                ON federated_identity_connections ("TenantId");

            CREATE TABLE federated_identity_links (
                "Issuer" varchar(512) COLLATE "C" NOT NULL,
                "Subject" varchar(255) COLLATE "C" NOT NULL,
                "UserId" uuid NOT NULL,
                "LinkedAtUtc" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
                CONSTRAINT "PK_federated_identity_links" PRIMARY KEY ("Issuer", "Subject"),
                CONSTRAINT "CK_federated_link_nonempty" CHECK (length("Issuer") > 0 AND length("Subject") > 0),
                -- The new User is tracked by EF while its link is staged directly
                -- in the same PostgreSQL transaction. Enforce existence at commit.
                CONSTRAINT "FK_federated_links_users" FOREIGN KEY ("UserId")
                    REFERENCES users ("Id") ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED
            );
            CREATE INDEX "IX_federated_links_UserId" ON federated_identity_links ("UserId");

            CREATE FUNCTION reject_federated_link_mutation() RETURNS trigger AS $$
            BEGIN
                RAISE EXCEPTION 'Federated identity ownership cannot be modified by this schema'
                    USING ERRCODE = '23514';
            END;
            $$ LANGUAGE plpgsql;
            CREATE TRIGGER "TR_federated_link_ownership_immutable"
                BEFORE UPDATE OR DELETE ON federated_identity_links
                FOR EACH ROW EXECUTE FUNCTION reject_federated_link_mutation();
            """);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        // A deployment rollback must not strand passwordless accounts by silently
        // discarding their only identity mapping. A populated downgrade requires
        // a separately reviewed migration/recovery plan.
        migrationBuilder.Sql("""
            DO $$
            BEGIN
                LOCK TABLE federated_identity_links, federated_identity_connections IN ACCESS EXCLUSIVE MODE;
                IF EXISTS (SELECT 1 FROM federated_identity_links) OR
                   EXISTS (SELECT 1 FROM federated_identity_connections) THEN
                    RAISE EXCEPTION 'Federated identity downgrade requires an empty configuration and link store';
                END IF;
            END;
            $$;
            DROP TABLE federated_identity_links;
            DROP FUNCTION reject_federated_link_mutation();
            DROP TABLE federated_identity_connections;
            """);
    }
}
