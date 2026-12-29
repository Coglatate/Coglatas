# Modification contracts and Phase III-B schedules

## What ownership means

Logical stewards define invariants and permitted commands. Infrastructure persists the data and maintains the shared migration sequence with affected stewards. A coordinator may stage several commands in one unit of work. Approval to invoke a specific command depends on current IAM and resource authority. The registry proposes no blanket SQL rights. Table-level read and write approvals and exceptions remain unknown until the owners review them.

Use the command, API, guard, test and failure obligations in cross-owner-write-classification.json. Treat controller links as source entry points. A controller can expose several routes while a repository method may serve several commands. Confirm service selection and provider effects per trace. Qualification requires a fresh connection after the operation and a second actor for competing changes.

| Coordinator and resources | Proposed boundary | Required outcome |
| --- | --- | --- |
| Project activation, workflow, General, audit, required invalidations | Project coordinates Task provisioning and Messaging inside the existing unit of work | Exactly one canonical effect set, or no success effects |
| Task commands, assignment, checklist, label, dependency and watch state | Task port behind the current Project adapter | Same Project and Task version outcomes, notification deduplication and stale rejection |
| Plan replacement, revision, steps, Task version | Planning snapshot operation under Task command commit | Revisions, current pointer, version, audit and invalidation agree at commit |
| Task intervention, execution scope and Project activity | Project scope and activity operations under command coordinator | No successor without its scope snapshot, activity and required invalidation |
| Audit export job, file placeholder, tenant quota | Audit command with Files reservation and Tenant job operation | One authorized reservation and queued audit on retry, no orphan |
| Message, attachment and link | Messaging commit with authorized Files reservation | Denied attachments leave no partial message or durable byte leak |
| Forms receipt, key and audit | Forms transaction with Audit append | No duplicate effects on retry, capacity and expiry decisions remain authoritative |
| Group or channel membership | Resource service validates authority and stages membership | Removal affects subsequent writes and recipient selection |
| Security and success audit, Outbox | Explicit append contracts in originating transaction | Require durable mandatory effects before acknowledgement |

## Project activation and revocation

Read ProjectActivationService.cs lines 78–127 and 163–203, ProjectActivationTaskWorkflow.cs lines 211–215 and ProjectActivationUnitOfWork.cs lines 21–110. The service checks active tenant, account and memberships, Project scope and CanManageProject. It stages General, workflow, activation, ProjectActivated and ProjectChangedAsync. The relational unit of work rejects ambient transactions, uses Serializable, saves once, commits or rolls back and clears on failure. This does not prove the authorization evidence is still valid in commit order. Keep [IAM Phase IV](https://github.com/Coglatate/Coglatas/issues/3867) authoritative for supporting paths and semantics. [#3892](https://github.com/Coglatate/Coglatas/pull/3892) addresses Project creation and list scope separately.

1. Start activation with tracked stale account, sole grant and membership instances. Pause after the authority check. In another session revoke the sole authority, remove the Workspace membership, suspend the user or disable the tenant. Establish commit order and inspect persistent outcomes. Under the proposed commit-order rule a revocation committed first must prevent activation. Test loss followed by restoration and a continuously valid alternate path against the IAM decision table.
2. Run the opposite ordering. Verify actual blocking with pg_blocking_pids, controlled deadlines and cancellation, then one success and denial of a fresh unauthorized operation. Record serialization and retry results with their underlying transactions.
3. Race stale versions, competing activation and client retry after uncertain commit. Inject failure at workflow stage creation, mandatory audit, Outbox append and final commit. Assert General membership, Task stages, Project state, audit and required invalidations together. Observe a new context after rollback.
4. Repeat admission checks at invitation acceptance, group and channel removal and Task execution. Test revocation against export generation and subsequent download separately. A prior allowed creation cannot authorize future access.

Reuse Wpc02DActivationTransactionPostgreSqlTests, Wpc02DProjectActivationPostgreSqlTests and the [earlier provider checkpoint](https://github.com/Coglatate/Coglatas/issues/3904#issuecomment-8192568461) as starting evidence. They do not settle this entire matrix.

## Restricted export audit gap

StudentRecordService.cs lines 134–139 and 156–159 save grant issuance and build state before calling AuditExportAllowAsync. Lines 490–524 stage the allow records. DbAuditLogger.LogAsync at lines 51–120 stages rows and handles exceptions by action. StudentRecordsController.cs lines 30–49 delegates to the service. A durable follow-up flush and atomic success audit are unproven. Inspect the complete request pipeline and any surrounding transaction before assigning a production failure. For issue, build and download, verify persisted audit identity, grant state and denial privacy after disposal. Inject audit failure and concurrent field-access revocation. If mandatory durability is confirmed, require the responsible operation to coordinate the grant and required audit before returning success. Keep the product unchanged pending authorization.

No physical isolation or eventual-consistency change is proposed. Phase III-C requires verified coordinator contracts, owner-approved migration and rollback obligations, equivalent API behavior and evidence of independent deployment need.
