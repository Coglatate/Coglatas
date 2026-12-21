-- Disposable schema probe for 20261124084252_AddSurveyPresentationFoundation.
-- psql variables: tap_sql points to the rendered pgTAP distribution,
-- and omit_scope_check is true only for the negative control.
-- Set use_migrated_scope=true to copy the deployed constraint from the
-- disposable database instead of the handwritten expression.
\if :{?use_migrated_scope}
\else
  \set use_migrated_scope false
\endif

BEGIN;
CREATE SCHEMA pgtap_pilot;
CREATE SCHEMA forms_scope_pilot;
SET LOCAL search_path TO pgtap_pilot, public;
\i :tap_sql

CREATE TABLE forms_scope_pilot.form_definitions (
    "WorkspaceId" uuid,
    "GroupId" uuid,
    "ProjectId" uuid
);
\if :use_migrated_scope
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM public."__EFMigrationsHistory"
        WHERE "MigrationId" = '20261124084252_AddSurveyPresentationFoundation'
    ) THEN
        RAISE EXCEPTION 'The disposable database is missing the Forms scope migration';
    END IF;
END $$;
\endif

\if :omit_scope_check
\else
\if :use_migrated_scope
SELECT format('ALTER TABLE forms_scope_pilot.form_definitions ADD CONSTRAINT %I %s',
       conname, pg_get_constraintdef(oid))
FROM pg_catalog.pg_constraint
WHERE conrelid = 'public.form_definitions'::regclass
  AND contype = 'c' AND convalidated AND conname = 'CK_form_definitions_scope'
\gexec
\else
ALTER TABLE forms_scope_pilot.form_definitions
    ADD CONSTRAINT "CK_form_definitions_scope"
    CHECK (num_nonnulls("WorkspaceId", "GroupId", "ProjectId") = 1);
\endif
\endif

SELECT plan(4);
SELECT has_check('forms_scope_pilot', 'form_definitions', 'Form definitions have a scope check');
SELECT lives_ok(
    $$INSERT INTO forms_scope_pilot.form_definitions ("WorkspaceId")
      VALUES ('00000000-0000-0000-0000-000000000001')$$,
    'A single scope is valid');
SELECT throws_ok(
    $$INSERT INTO forms_scope_pilot.form_definitions DEFAULT VALUES$$,
    '23514', NULL, 'An empty scope is rejected');
SELECT throws_ok(
    $$INSERT INTO forms_scope_pilot.form_definitions ("WorkspaceId", "GroupId")
      VALUES ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002')$$,
    '23514', NULL, 'Two scopes are rejected');
-- Compare the same candidate against a direct PostgreSQL catalog assertion.
SELECT 'native catalog: ' || EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'forms_scope_pilot.form_definitions'::regclass
      AND contype = 'c' AND convalidated AND conname = 'CK_form_definitions_scope'
)::text;
SELECT * FROM finish(true);
ROLLBACK;
