# CK-01 and CK-04 backend evidence

Report only, #3901 and #3904. Reproduce from the root of a clean checkout using the pinned .NET SDK and Node 26.
Use a new local output path. Keep generated evidence outside Git.

~~~powershell
node tools/architecture/backend/replay.mjs ../backend-evidence
node tools/architecture/backend/stewardship.mjs ../backend-evidence
~~~

Stop on any error. Repeat the capture after changes. The tool labels working files and build outputs
with HEAD and cannot prove their freshness. No database connection is opened. The stewardship step
checks table coverage, key presence, FK endpoints and representative semantic witnesses including
a false publication control and partial class method resolution. It requires review on schema drift.

## Interpretation

At bfb5a9897da16db04795b6c7b6684aa413d977d6, LANDED evidence includes five production projects,
eight direct project references, seven intra-product assembly references and 828 C# files analyzed.
Web uses Domain through its project graph. Compiled assembly references are direct metadata edges.
Infrastructure uses UI.Core in CoglatasUiCanonicalChangeJournalCoordinator.ValidateExecutionDescriptor
(lines 176-177). CoreActionContracts.TryResolve and InteractionActionKind.Read reject unknown and read-only
execution permits before journal mutation. Preserve those checks and the transactional revision update.
PROPOSED correction to the layer description in docs/CODING_RULES.md is to recognize this specific
renderer-independent contract pending #819 review. Moving the contract requires consumers to agree
on all action semantics. Removing the reference blindly would break compilation.

- Capture.targets records evaluated Compile, ReferencePath, project, package and define inputs.
  backend.jsonl joins PE metadata, lock versions, Roslyn symbols and EF model edges. Package location
  points at the project, with directness from evaluated PackageReference. No central package file is
  assumed. The current reader expects the single net11.0 target and Debug layout.
- compilations.json includes public type names (including nested declarations, excluding accessibility
  checks on their containers) and reconstruction errors. SDK-generated global usings are inputs.
  The capture build writes Application generator output under obj. Only the SDK regex generator
  sources enter semantic reconstruction, supplying the CapabilityGrantService partial implementation.
  The stewardship check rejects missing context, reconstruction errors or generated graph endpoints.
  Other generators are not replayed. Exclude obj callers, migrations and
  same-file symbol edges. Entity and type references target the first ordered declaration for partial
  types. Calls use method documentation IDs where available. Namespaces assume one per file.
- Runtime denotes possible calls or effects. Constructor parameters are injection candidates.
  DI registrations do not establish runtime dispatch. Event evidence identifies selected outbox
  staging, publisher or subscription sites. Reflection, service location, SQL targets, dynamic calls
  and provider transaction methods can remain unresolved. External frameworks are not exhaustively
  expanded. Generated clients, indirect effects, consumers and jobs require separate verification.
- ownership.json records EF entities and logical key properties, migrations.json the registered migration
  IDs. stewardship.json joins PROPOSED module and primary key stewardship, FK directions, DbSet references
  (including write receivers), direct staging calls and potential tracked mutations. A property assignment
  may never commit. Context-level writes, tracking, raw SQL, triggers and application repository calls
  can bypass these heuristics. No approval can be inferred. Null approvals mean unknown. Transaction,
  audit and retention obligations remain unresolved per table pending owner review.

## Persistence and transaction gate

LANDED model observations at the same revision include 147 tables, 306 FKs, 122 migrations and three
Cascade relationships (dependents file_selection_snapshot_items, security_evaluation_rule_results,
survey_feedback_export_grants). 138 mappings have TenantId and 138 have a query filter. Neither
establishes scope safety. The snapshot includes 175 FK edges across proposed owners and 103 tables
with observed direct staging. This is provider model metadata, independent of deployed schema state.
Keep migrations and AppDbContext shared. Require reviewed writer lists before separating persistence,
then qualify equivalent transaction coordination before independent migration ownership.
Block physical separation while cross-owner invariants or inherited tenant scopes lack evidence.

LANDED code trace, inferred from source. ProjectActivationController POST /api/projects/{projectId}/activate
calls ProjectActivationService.ActivateAsync. Lines 74-159 check active account, tenant and Workspace
memberships, Project scope, CanManageProject, expected version and canonical state. Lines 160-219 stage
Project General, workflow, activation, ProjectActivated audit and invalidation. ProjectActivationUnitOfWork
lines 21-94 reject an ambient transaction and use Serializable, one SaveChanges and commit or rollback
and tracker cleanup. Serializable permits an overlapping revocation to serialize after activation even
when it commits first. No final lock and fresh revalidation of every supporting authority path was
established. Treat commit-order authorization as BLOCKED under #3867.

CanonicalProjectCreateService.cs:243 uses the idempotency coordinator. EfCreateIdempotencyCoordinator.cs:74-118
stages the request claim, creation, membership, audit and authorization effects within one relational
transaction. The optional beforeCommit callback elsewhere does not prove invocation here.
PR #3892 at 8f2ba73f425b649991c4c0c9ff81679da023ee33 is PROPOSED. Its reported PostgreSQL lock and
revalidation schedules cover creation and a list snapshot. They cannot qualify activation.

### Required PostgreSQL qualification

Use two independent sessions in disposable migrated PostgreSQL. Inspect persisted state with a fresh
context after both commits. POSTGRES_TEST_CONNECTION_STRING was unavailable during initial capture. See the
[subsequent 21-test run](https://github.com/Coglatate/Coglatas/issues/3904#issuecomment-8192568461)
on b8701883e for separate provider evidence. No activation through-commit pass
or race reproduction is claimed.

| Schedule | Required result and evidence |
| --- | --- |
| Revoke only grant or remove Workspace member after CanManageProject and before activation save, with a tracked old grant | Earlier revocation persists. Deny activation and retain no success effects. Repeat with stale tracked account, disabled tenant, lost and regranted sole path and a continuously valid independent path. |
| Activation locks first | Verify blocking with pg_blocking_pids, then one success and denial on the next request after revocation. Record lock order, timeouts, retries and uncertain commit recovery. |
| Stale version, competing activation, failure after General staging or during invalidation | Reuse Wpc02DProjectActivationPostgreSqlTests. Assert one canonical outcome for competitors and zero partial workflow, audit, invalidation or Project writes on rollback. Add explicit late outbox failure. |
| Duplicate request and concurrent retry | Reuse Wpc02CCanonicalProjectCreatePostgreSqlTests.ConcurrentRetryCommitsOneProjectMembershipAuditAndAuthorizationEvent. Require one claim and effect set. Reject a mismatched fingerprint. Repeat after lost commit acknowledgement. |

Keep transactional effects in process. Do not use asynchronous compensation to resolve missing
commit-order evidence. No schema, product authorization, provider configuration or runtime change.

## Compiler replay

Pass an optional second directory containing a trusted previous capture. The driver
always repeats the locked Web build and evaluates all five projects. Only an exact
match for the clean revision, SDK, analyzer, paths, targets, source including
generator context, evaluated options, references and all five output files allows
reuse. A miss discards the whole semantic observation. Project references share
declaration indexes and EF export, so changing a single source or revision invalidates
all five projects. There is no cross-revision, single-file or remote cache trust.
Keep the evaluated checkout and build outputs intact for current projection checks.
The old pinned historical projection remains a separate mode.

The advisory compiler job on same-repository Phase III drafts compares cold and
warm observations, inventories and projections byte for byte. Inspect its individual
steps and replay.json. A skipped step or a successful workflow conclusion alone
cannot establish equivalence. No product data or database connection is needed.
