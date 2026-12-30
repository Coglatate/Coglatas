# Project activation and earlier loss of authority

Draft for #3867, #3899 and #3904. The [ordering decision recorded in the IAM creation draft](https://github.com/Coglatate/Coglatas/blob/8f2ba73f425b649991c4c0c9ff81679da023ee33/docs/verification/project-authorization-commit.md) includes activation. An earlier committed loss of required authority must prevent a protected commit. The creation implementation remains separate.

## Correspondence

The host resolves the tenant, authenticates the cookie through `DbSessionCookieAuthenticationEvents` and validates session, account and role. `ProjectActivationController` delegates the authorized POST to `ProjectActivationService`. The command requires an active account, tenant and memberships, current parent state, the existing `CanManageProject` decision, a matching version and an eligible draft. Roles, Group fallback and visibility remain in Application. Request-time checks alone cannot authorize commit.

`ProjectActivationUnitOfWork` receives the exact tenant, Project, actor and session from that command. This changes an in-process adapter signature. Build the Application and Infrastructure together. Activation owns a clean tracking context and refreshes already loaded authority rows inside its serializable transaction. A pre-existing dirty context is rejected before any save or clear. The Project update protects its visibility, version, state and parent references. After staging and saving the workflow, ProjectGeneral, audit and outbox, but before commit, the adapter locks the rows supporting positive decisions.

| Fact | Row coverage |
| --- | --- |
| Identity | Account, supplied session, tenant and tenant membership |
| Contribution and governance | Project and bound Group workspaces, actor memberships, Group and Group membership |
| Explicit authority and initial participants | Existing Project membership rows, including the actor |

A changed or deleted row since the snapshot causes a serialization failure on the locking read. Later writers wait behind a shared lock through commit or rollback. This includes benign updates, such as an overlapping session touch. It can conservatively reject a still-authorized command. The primary clock samples expiry **after** lock waits. Generation and revocation are checked at that point. A cookie requires a session. Direct service fixtures without a session receive no session assurance. New predicates based on missing rows, external policy or grants would require a fresh writer inventory. This does not guarantee ordering of newly inserted participants.

The existing conflict handling rolls back, clears staged state and returns HTTP 409 on confirmed serialization failure or deadlock. No automatic retry runs. A new request must pass all checks again. Unknown commit outcomes, load, lock budgets and all writer permutations remain open. The [bounded IAM model](https://github.com/Coglatate/Coglatas/tree/03c4c74739761f3890f48b066e00c315f15a82f4/experiments/iam/order) represents a single competing writer and abstract effects. Its lock interval corresponds to successful acquisition through transaction completion. It does not model PostgreSQL snapshot conflicts, multiple supporting rows, identity tracking or actual delivery.

## Provider controls

`ProjectActivationAuthorityHostedHttpTests` uses migrated isolated databases, Kestrel, cookies and CSRF. A database-only barrier stops the Project update before the final check or defers the pause until commit. The test observes actual blocking through `pg_blocking_pids`. Independent writers change persisted roles, membership or session state. Untracked reads check the durable result and a fresh request retests authority after role or membership loss. The writers use direct EF mutations, so they do not qualify administrative APIs. Run this class and the WPC02D and WpcFinal01 controls with `POSTGRES_TEST_CONNECTION_STRING` present.

Task PATCH still calls `TaskCommandService.UpdateDetailsAsync` and `AuthorizedTaskAsync` before `CommitAsync` stages the task, watches, audit, notifications and invalidations. `SaveTaskCommandAsync` checks persistence conflicts. An unrelated role change need not conflict with the Task row. That path needs its own authority set, including assignment and workflow dependencies, before any commit-order credit. Neither the activation guard nor a Task version alone proves that property.
