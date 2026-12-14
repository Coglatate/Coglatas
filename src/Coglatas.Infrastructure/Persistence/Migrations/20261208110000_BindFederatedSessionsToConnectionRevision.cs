using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Coglatas.Infrastructure.Persistence.Migrations;

/// <summary>Bind sessions to the authority that admitted them without storing provider tokens.</summary>
[DbContext(typeof(AppDbContext))]
[Migration("20261208110000_BindFederatedSessionsToConnectionRevision")]
public sealed class BindFederatedSessionsToConnectionRevision : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            ALTER TABLE federated_identity_connections
                ADD COLUMN "Revision" uuid NOT NULL DEFAULT gen_random_uuid();

            CREATE FUNCTION rotate_federated_connection_revision() RETURNS trigger AS $$
            BEGIN
                IF NEW."Id" IS DISTINCT FROM OLD."Id" OR NEW."TenantId" IS DISTINCT FROM OLD."TenantId" THEN
                    RAISE EXCEPTION 'Federated connection ownership is immutable' USING ERRCODE = '23514';
                END IF;
                IF NEW."Issuer" IS DISTINCT FROM OLD."Issuer"
                    OR NEW."ClientId" IS DISTINCT FROM OLD."ClientId"
                    OR NEW."AllowedHostedDomains" IS DISTINCT FROM OLD."AllowedHostedDomains"
                    OR NEW."Enabled" IS DISTINCT FROM OLD."Enabled"
                    OR NEW."Revision" IS DISTINCT FROM OLD."Revision" THEN
                    NEW."Revision" := gen_random_uuid();
                END IF;
                RETURN NEW;
            END;
            $$ LANGUAGE plpgsql;
            CREATE TRIGGER "TR_federated_connection_revision"
                BEFORE UPDATE ON federated_identity_connections
                FOR EACH ROW EXECUTE FUNCTION rotate_federated_connection_revision();

            ALTER TABLE sessions
                ADD COLUMN "FederatedConnectionId" uuid NULL,
                ADD COLUMN "FederatedConnectionRevision" uuid NULL,
                ADD COLUMN "FederatedIssuer" varchar(512) COLLATE "C" NULL,
                ADD COLUMN "FederatedSubject" varchar(255) COLLATE "C" NULL,
                ADD CONSTRAINT "CK_sessions_federated_binding_complete" CHECK (
                    ("FederatedConnectionId" IS NULL AND "FederatedConnectionRevision" IS NULL
                        AND "FederatedIssuer" IS NULL AND "FederatedSubject" IS NULL)
                    OR ("FederatedConnectionId" IS NOT NULL AND "FederatedConnectionRevision" IS NOT NULL
                        AND "FederatedIssuer" IS NOT NULL AND length("FederatedIssuer") > 0
                        AND "FederatedSubject" IS NOT NULL AND length("FederatedSubject") > 0)
                ),
                ADD CONSTRAINT "FK_sessions_federated_connection"
                    FOREIGN KEY ("FederatedConnectionId")
                    REFERENCES federated_identity_connections ("Id") ON DELETE RESTRICT;

            ALTER TABLE federated_identity_links
                ADD CONSTRAINT "UQ_federated_identity_owner" UNIQUE ("Issuer", "Subject", "UserId");
            ALTER TABLE sessions
                ADD CONSTRAINT "FK_sessions_federated_identity_owner"
                    FOREIGN KEY ("FederatedIssuer", "FederatedSubject", "UserId")
                    REFERENCES federated_identity_links ("Issuer", "Subject", "UserId") ON DELETE RESTRICT;
            CREATE INDEX "IX_sessions_FederatedConnectionId" ON sessions ("FederatedConnectionId");

            -- Prevent legacy federation candidates, if any, from retaining
            -- unbound sessions across this migration. Ordinary local accounts
            -- and their sessions are not affected.
            UPDATE sessions s SET "RevokedAt" = CURRENT_TIMESTAMP
            WHERE s."RevokedAt" IS NULL AND EXISTS (
                SELECT 1 FROM federated_identity_links l JOIN users u ON u."Id" = l."UserId"
                WHERE l."UserId" = s."UserId" AND u."PasswordHash" = ''
            );

            CREATE FUNCTION revoke_sessions_on_federated_membership_loss() RETURNS trigger AS $$
            BEGIN
                IF OLD."Status" = 'Active' THEN
                    IF TG_OP = 'DELETE' THEN
                        UPDATE sessions s SET "RevokedAt" = CURRENT_TIMESTAMP
                        FROM federated_identity_connections c
                        WHERE s."FederatedConnectionId" = c."Id" AND c."TenantId" = OLD."TenantId"
                            AND s."UserId" = OLD."UserId" AND s."RevokedAt" IS NULL;
                    ELSIF NEW."Status" IS DISTINCT FROM OLD."Status"
                        OR NEW."TenantId" IS DISTINCT FROM OLD."TenantId"
                        OR NEW."UserId" IS DISTINCT FROM OLD."UserId" THEN
                        UPDATE sessions s SET "RevokedAt" = CURRENT_TIMESTAMP
                        FROM federated_identity_connections c
                        WHERE s."FederatedConnectionId" = c."Id" AND c."TenantId" = OLD."TenantId"
                            AND s."UserId" = OLD."UserId" AND s."RevokedAt" IS NULL;
                    END IF;
                END IF;
                RETURN NULL;
            END;
            $$ LANGUAGE plpgsql;
            CREATE TRIGGER "TR_federated_membership_loss"
                AFTER UPDATE OF "Status", "TenantId", "UserId" OR DELETE ON tenant_users
                FOR EACH ROW EXECUTE FUNCTION revoke_sessions_on_federated_membership_loss();

            CREATE FUNCTION revoke_sessions_on_federated_tenant_loss() RETURNS trigger AS $$
            BEGIN
                IF OLD."Status" = 'Active' AND OLD."DeletedAt" IS NULL
                    AND (NEW."Status" <> 'Active' OR NEW."DeletedAt" IS NOT NULL) THEN
                    UPDATE sessions s SET "RevokedAt" = CURRENT_TIMESTAMP
                    FROM federated_identity_connections c
                    WHERE s."FederatedConnectionId" = c."Id" AND c."TenantId" = OLD."Id"
                        AND s."RevokedAt" IS NULL;
                END IF;
                RETURN NULL;
            END;
            $$ LANGUAGE plpgsql;
            CREATE TRIGGER "TR_federated_tenant_loss"
                AFTER UPDATE OF "Status", "DeletedAt" ON tenants
                FOR EACH ROW EXECUTE FUNCTION revoke_sessions_on_federated_tenant_loss();
            """);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        // The preceding candidate cannot validate provenance. Do not downgrade
        // with surviving federated sessions, even if already revoked.
        migrationBuilder.Sql("""
            DO $$
            BEGIN
                LOCK TABLE sessions IN ACCESS EXCLUSIVE MODE;
                IF EXISTS (SELECT 1 FROM sessions WHERE "FederatedConnectionId" IS NOT NULL) THEN
                    RAISE EXCEPTION 'Federated session provenance downgrade requires explicit session retirement';
                END IF;
            END;
            $$;

            DROP TRIGGER "TR_federated_tenant_loss" ON tenants;
            DROP FUNCTION revoke_sessions_on_federated_tenant_loss();
            DROP TRIGGER "TR_federated_membership_loss" ON tenant_users;
            DROP FUNCTION revoke_sessions_on_federated_membership_loss();
            DROP INDEX "IX_sessions_FederatedConnectionId";
            ALTER TABLE sessions DROP CONSTRAINT "FK_sessions_federated_identity_owner";
            ALTER TABLE federated_identity_links DROP CONSTRAINT "UQ_federated_identity_owner";
            ALTER TABLE sessions
                DROP CONSTRAINT "FK_sessions_federated_connection",
                DROP CONSTRAINT "CK_sessions_federated_binding_complete",
                DROP COLUMN "FederatedConnectionId",
                DROP COLUMN "FederatedConnectionRevision",
                DROP COLUMN "FederatedIssuer",
                DROP COLUMN "FederatedSubject";
            DROP TRIGGER "TR_federated_connection_revision" ON federated_identity_connections;
            DROP FUNCTION rotate_federated_connection_revision();
            ALTER TABLE federated_identity_connections DROP COLUMN "Revision";
            """);
    }
}
