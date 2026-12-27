\set ON_ERROR_STOP on

BEGIN;

CREATE TEMP TABLE shell_expiry_preflight (allowed boolean NOT NULL CHECK (allowed)) ON COMMIT DROP;
INSERT INTO shell_expiry_preflight
SELECT :'disposable' = 'yes'
       AND current_database() ~ '^coglatas_shell_3734_[a-f0-9]{10}$'
       AND (:'email' = 'security-alpha-owner@example.test' OR :'email' ~ '^shell-3734-expiry-[a-z0-9-]+@example\.test$');

CREATE TEMP TABLE shell_expiry_result (affected integer NOT NULL CHECK (affected = 1)) ON COMMIT DROP;
WITH target AS MATERIALIZED (
  SELECT s."Id"
  FROM sessions s
  JOIN users u ON u."Id" = s."UserId"
  WHERE u."NormalizedEmail" = upper(:'email')
    AND u."DeletedAt" IS NULL
    AND u."Status" = 'Active'
    AND u."SystemRole" IN ('NormalUser', 'User')
    AND s."RevokedAt" IS NULL
    AND s."ExpiresAt" > now()
  FOR UPDATE OF s
), updated AS (
  UPDATE sessions s
  SET "ExpiresAt" = now() - interval '1 minute'
  WHERE s."Id" IN (SELECT "Id" FROM target)
    AND (SELECT count(*) FROM target) = 1
    AND s."RevokedAt" IS NULL
    AND s."ExpiresAt" > now()
  RETURNING s."Id"
)
INSERT INTO shell_expiry_result SELECT count(*) FROM updated;
SELECT affected FROM shell_expiry_result;

COMMIT;
