# Task details authority through commit

Draft for #3867, #3872 and #3904. The [IAM ordering target](https://github.com/Coglatate/Coglatas/blob/8f2ba73f425b649991c4c0c9ff81679da023ee33/docs/verification/project-authorization-commit.md) places the details PATCH among protected writes because deadline changes, watch reconciliation and parent updates can accompany ordinary edits.

## Protected scope

`ProjectsController.UpdateTask` calls `TaskCommandService.UpdateDetailsAsync`. The command requires an independent Task details transaction. It fails closed without the adapter. The host binds the adapter to the scoped PostgreSQL context. The existing `AuthorizedTaskAsync`, Project visibility and `CanUpdateTask` decisions run inside its serializable snapshot. Existing version checks, validation, parent updates, audit, invalidations, watches, notification staging and response projection run before transaction completion. Failures roll back, including a failed result returned after staging. Staging errors for the Task details audit propagate to the transaction owner.

The Task row update protects the task's own assignment, creator, state and scope. Before commit the adapter also locks the Project and reuses the [activation guard](project-activation-authority.md) for the actor's current positive paths. These cover the account and supplied session, tenant and membership, Project and bound Group workspaces and actor memberships, Group and actor role, and explicit Project role. Only activation needs every Project member. The Task path validates account and tenant lifecycle and session role inside the transaction and checks session generation, revocation and expiry after waits. Confirmed serialization and deadlock conflicts use the existing stale-version reply. A caller must reauthorize a new attempt.

## Qualification boundary

Two migrated PostgreSQL controls drive PATCH through the Kestrel fixture. A role downgrade wins before the lock or waits behind the committing PATCH. Durable checks cover task content, version, audit and invalidation. The losing PATCH must leave watch and outbox counts unchanged. A subsequent PATCH with the current version must be denied after either order.

This increment covers actor authorization for details PATCH only. It does not establish commit protection for other commands, notification recipient authority at dispatch, newly introduced policy predicates, external writers, response delivery or lock budgets. It does not change generic transaction handling or claim exactly-once behavior after an ambiguous commit. The in-process constructor adds a Task details adapter. Build consumers together.
