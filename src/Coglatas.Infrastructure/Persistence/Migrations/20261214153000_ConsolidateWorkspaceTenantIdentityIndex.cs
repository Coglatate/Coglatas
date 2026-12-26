using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    public partial class ConsolidateWorkspaceTenantIdentityIndex : Migration
    {
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // WPC already created the same unique key as a standalone index.
            // RESTRICT is intentional: an unexpected dependent on the newer
            // duplicate must fail the migration instead of dropping authority.
            // Attaching the original index preserves its OID and existing FK
            // dependencies, while giving EF its expected constraint name.
            migrationBuilder.Sql("""
                LOCK TABLE public.workspaces IN ACCESS EXCLUSIVE MODE;
                ALTER TABLE public.workspaces
                    DROP CONSTRAINT "AK_workspaces_TenantId_Id" RESTRICT;
                ALTER TABLE public.workspaces
                    ADD CONSTRAINT "AK_workspaces_TenantId_Id"
                    UNIQUE USING INDEX "UX_workspaces_TenantId_Id_wpc02d";
                """);
        }

        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // PostgreSQL cannot detach a UNIQUE constraint from its index.
            // Restore the historical pair and rebind only ordinary validated
            // FKs which depend on this exact index. Refuse unfamiliar metadata.
            // No CASCADE or row mutation is permitted.
            migrationBuilder.Sql("""
                LOCK TABLE public.workspaces IN ACCESS EXCLUSIVE MODE;
                DO $workspace_identity$
                DECLARE
                    key_index oid;
                    drops text[];
                    adds text[];
                    statement text;
                BEGIN
                    SELECT conindid INTO STRICT key_index
                    FROM pg_catalog.pg_constraint
                    WHERE conrelid = 'public.workspaces'::regclass
                      AND conname = 'AK_workspaces_TenantId_Id' AND contype = 'u';

                    IF EXISTS (
                        SELECT 1
                        FROM pg_catalog.pg_constraint c
                        JOIN pg_catalog.pg_class r ON r.oid = c.conrelid
                        JOIN pg_catalog.pg_namespace n ON n.oid = r.relnamespace
                        WHERE c.contype = 'f' AND c.conindid = key_index
                          AND (c.confrelid <> 'public.workspaces'::regclass
                               OR n.nspname <> 'public' OR r.relkind <> 'r'
                               OR r.relispartition OR c.conparentid <> 0
                               OR NOT c.convalidated
                               OR pg_catalog.obj_description(c.oid, 'pg_constraint') IS NOT NULL
                               OR EXISTS (
                                    SELECT 1 FROM pg_catalog.pg_trigger t
                                    WHERE t.tgconstraint = c.oid
                                      AND (NOT t.tgisinternal OR t.tgenabled <> 'O'
                                           OR t.tgparentid <> 0
                                           OR pg_catalog.obj_description(t.oid, 'pg_trigger') IS NOT NULL)))
                    ) THEN
                        RAISE EXCEPTION 'Unsupported workspace key rollback dependency'
                            USING ERRCODE = '23514';
                    END IF;

                    SELECT coalesce(array_agg(
                               format('ALTER TABLE %I.%I DROP CONSTRAINT %I RESTRICT',
                                      n.nspname, r.relname, c.conname) ORDER BY c.oid), ARRAY[]::text[]),
                           coalesce(array_agg(
                               format('ALTER TABLE %I.%I ADD CONSTRAINT %I %s',
                                      n.nspname, r.relname, c.conname,
                                      pg_catalog.pg_get_constraintdef(c.oid, false)) ORDER BY c.oid), ARRAY[]::text[])
                    INTO drops, adds
                    FROM pg_catalog.pg_constraint c
                    JOIN pg_catalog.pg_class r ON r.oid = c.conrelid
                    JOIN pg_catalog.pg_namespace n ON n.oid = r.relnamespace
                    WHERE c.contype = 'f' AND c.conindid = key_index
                      AND c.confrelid = 'public.workspaces'::regclass;

                    FOREACH statement IN ARRAY drops LOOP
                        EXECUTE statement;
                    END LOOP;

                    ALTER TABLE public.workspaces
                        DROP CONSTRAINT "AK_workspaces_TenantId_Id" RESTRICT;
                    CREATE UNIQUE INDEX "UX_workspaces_TenantId_Id_wpc02d"
                        ON public.workspaces ("TenantId", "Id");
                    -- Recreate FKs before adding the duplicate, so the legacy
                    -- standalone index is their unambiguous supporting key.
                    FOREACH statement IN ARRAY adds LOOP
                        EXECUTE statement;
                    END LOOP;
                    ALTER TABLE public.workspaces
                        ADD CONSTRAINT "AK_workspaces_TenantId_Id" UNIQUE ("TenantId", "Id");
                END
                $workspace_identity$;
                """);
        }
    }
}
