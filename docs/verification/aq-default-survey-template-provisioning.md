# AQ Forms default template provisioning

An approved, published template version can be pinned at the Tenant or Workspace level. A Tenant Required policy takes precedence, followed by the Workspace policy, the Tenant default and blank creation. A Required policy applies at creation time. The editor retains its normal revision and authorization rules.

The authoring service resolves the policy against the target's current Tenant and Workspace. It passes the resolved version to the existing template instantiation path. A pinned reference must remain published and available to the configured scope. An unavailable configured reference fails safely. The authority to create one's own Survey covers the configured default only. Explicit library choices retain their existing authorization checks.

The new Survey uses a copy of the versioned definition. Its owner, sharing, publication and response capabilities follow ordinary Survey rules. The template contributes no access grants, responding users, responses, public entry codes or sharing links. Policy changes and template application use the audited write path. Existing scopes without a policy keep their current creation behavior.

The candidate requires compatibility with owner-sharing privacy changes, native PostgreSQL verification, effective-policy UI coverage and both real-backend Chromium and WebKit enrollment journeys.
