\set ON_ERROR_STOP on

BEGIN;

CREATE TEMP TABLE shell_graph_assertion (valid boolean NOT NULL CHECK (valid)) ON COMMIT DROP;
INSERT INTO shell_graph_assertion
SELECT :'disposable' = 'yes'
       AND current_database() ~ '^coglatas_shell_3734_[a-f0-9]{10}$'
       AND NOT EXISTS (SELECT 1 FROM sessions)
       AND NOT EXISTS (SELECT 1 FROM workspaces WHERE "Slug" = 'shell-3734-alpha-alternate');

CREATE TEMP TABLE shell_roles ON COMMIT DROP AS
SELECT a."Id" AS alpha_id, b."Id" AS beta_id,
       aw."Id" AS alpha_workspace_id, bw."Id" AS beta_workspace_id,
       member."Id" AS dual_id, restricted."Id" AS denied_id, owner."Id" AS expiry_id,
       p."Id" AS project_id, t."Id" AS task_id, t."Title" AS task_heading,
       c."Id" AS conversation_id, c."Title" AS conversation_heading
FROM tenants a
JOIN tenants b ON b."Slug" = 'security-beta' AND b."Status" = 'Active' AND b."DeletedAt" IS NULL
JOIN workspaces aw ON aw."TenantId" = a."Id" AND aw."Slug" = 'sec02-alpha-workspace'
JOIN workspaces bw ON bw."TenantId" = b."Id" AND bw."Slug" = 'sec02-beta-workspace'
JOIN users member ON member."Email" = 'security-alpha-member@example.test'
JOIN users restricted ON restricted."Email" = 'security-alpha-restricted@example.test'
JOIN users owner ON owner."Email" = 'security-alpha-owner@example.test'
JOIN projects p ON p."TenantId" = a."Id" AND p."WorkspaceId" = aw."Id" AND p."Slug" = 'sec02-alpha-project'
JOIN task_items t ON t."TenantId" = a."Id" AND t."ProjectId" = p."Id" AND t."Title" = 'SEC02 ALPHA PRIVATE TASK CANARY'
JOIN conversations c ON c."TenantId" = a."Id" AND c."WorkspaceId" = aw."Id" AND c."ProjectId" = p."Id"
  AND c."Title" = 'SEC02 ALPHA PRIVATE CONVERSATION CANARY' AND NOT c."IsArchived"
WHERE a."Slug" = 'security-alpha' AND a."Status" = 'Active' AND a."DeletedAt" IS NULL
  AND aw."Status" = 'Active' AND aw."DeletedAt" IS NULL
  AND bw."Status" = 'Active' AND bw."DeletedAt" IS NULL
  AND member."DeletedAt" IS NULL AND member."SystemRole" IN ('NormalUser', 'User')
  AND restricted."DeletedAt" IS NULL AND restricted."SystemRole" IN ('NormalUser', 'User')
  AND owner."DeletedAt" IS NULL AND owner."SystemRole" IN ('NormalUser', 'User');

INSERT INTO shell_graph_assertion SELECT count(*) = 1 FROM shell_roles;
INSERT INTO shell_graph_assertion
SELECT EXISTS (SELECT 1 FROM tenant_users WHERE "TenantId" = r.alpha_id AND "UserId" = r.dual_id AND "Status" = 'Active' AND "Role" = 'Member')
   AND EXISTS (SELECT 1 FROM tenant_users WHERE "TenantId" = r.alpha_id AND "UserId" = r.denied_id AND "Status" = 'Active' AND "Role" = 'Guest')
   AND EXISTS (SELECT 1 FROM tenant_users WHERE "TenantId" = r.alpha_id AND "UserId" = r.expiry_id AND "Status" = 'Active' AND "Role" = 'Owner')
   AND NOT EXISTS (SELECT 1 FROM tenant_users WHERE "TenantId" = r.beta_id AND "UserId" IN (r.dual_id, r.denied_id, r.expiry_id))
FROM shell_roles r;

-- Match the ordinary Member-to-Staff Test role transition in TenantSelectionHostedHttpTests.
INSERT INTO tenant_users ("Id", "TenantId", "UserId", "Role", "Status", "JoinedAt", "CreatedAt")
SELECT gen_random_uuid(), beta_id, dual_id, 'Staff', 'Active', now(), now() FROM shell_roles;
INSERT INTO workspace_members ("Id", "TenantId", "WorkspaceId", "UserId", "Role", "Status", "JoinedAt", "CreatedAt")
SELECT gen_random_uuid(), beta_id, beta_workspace_id, dual_id, 'Member', 'Active', now(), now() FROM shell_roles;

-- This alternate Workspace exists only to exercise explicit preference and route priority.
INSERT INTO workspaces ("Id", "TenantId", "Name", "Slug", "Status", "CreatedByUserId", "CreatedAt")
SELECT :'alternate_workspace_id'::uuid, alpha_id, 'Shell 3734 Alternate Workspace', 'shell-3734-alpha-alternate',
       'Active', expiry_id, now() FROM shell_roles;
INSERT INTO workspace_members ("Id", "TenantId", "WorkspaceId", "UserId", "Role", "Status", "JoinedAt", "CreatedAt")
SELECT gen_random_uuid(), r.alpha_id, :'alternate_workspace_id'::uuid, m.user_id, m.role, 'Active', now(), now()
FROM shell_roles r CROSS JOIN LATERAL (VALUES (r.dual_id, 'Member'), (r.expiry_id, 'Owner')) AS m(user_id, role);

SELECT json_build_object(
  'alpha', json_build_object('id', alpha_id, 'slug', 'security-alpha', 'workspaceIds', json_build_array(alpha_workspace_id, :'alternate_workspace_id'::uuid)),
  'beta', json_build_object('id', beta_id, 'slug', 'security-beta', 'workspaceIds', json_build_array(beta_workspace_id)),
  'alphaConversationId', conversation_id, 'alphaConversationHeading', conversation_heading,
  'alphaProjectId', project_id, 'alphaTaskId', task_id, 'alphaTaskHeading', task_heading)
FROM shell_roles;

COMMIT;
