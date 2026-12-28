# ADR ? Contract engineering for HTTP APIs

Proposed for owner review under #766 and #772. Applies to code-first HTTP contracts. Existing SignalR and CSRF boundary checks remain authoritative for those surfaces. Production dependency decisions stay with #804.

## Decision and ownership

| Layer | Authority and review obligation |
| --- | --- |
| Backend | Controllers own HTTP mapping. Application and Domain own authorization, validation and state transitions. Persistence owns atomicity and version enforcement. |
| Canonical description | Export ASP.NET Core OpenAPI 3.1 from the reviewed Web build. Request DTOs, actual serializer configuration, response metadata and narrowly scoped transformers feed it. Correct discrepancies at source. Runtime evidence establishes observed behavior and the specification establishes intended behavior. |
| Extraction | Existing SEC-01 exporter and both verifiers. Normalize object keys for review, preserve array order and the raw artifact. Never edit an export. |
| Semantics | Operation owners test validation order, redaction, omitted fields, policy and persistence. Shared vectors illustrate intent. |
| Compatibility | Compare route, method, media, parameters, status, headers, security, referenced schemas and IDs. Review semantic changes even on a zero diff. |
| Generation | Optional isolated DTO-only experiments from an allowlist. Generated artifacts are disposable. No generator type crosses a public application port. |
| Adapters | Handwritten code owns authentication, authorization-sensitive UX, retry, cancellation, cache, version, error normalization, intent and mapping. External connectors follow the same rule. |
| Runtime | Real HTTP and migrated PostgreSQL tests verify selected branches. Require production identity and platform evidence before extrapolating. |
| Agent context | Extract transitive contract slices. Implementation links and review prompts are supplemental. Revisit code and tests for behavior. |

A separate handwritten design-first specification would duplicate ownership across hundreds of endpoints. Unannotated inference misses IActionResult branches and local converters. Use verified metadata where inference fails. Avoid a general SDK generator or a generator-owned backing store. Both add replacement costs and neither defines command semantics.

## Adding and moving operations

Publish the HTTP method, version, resource, success and failure media including bodyless cases, request constraints, authorization and paging defaults. Document concurrency tokens, replay limits and streaming lifetime where relevant. Verify against a real consumer. For the first ID use V + major (default 1), PascalCase route segments after api, ById for each variable and HTTP verb. Literal actions carry additional intent. Examples include `V1TasksByIdPatch` and `V1WorkspacesGet`. Changes to handler names and placeholder names leave the default unchanged. Keep existing explicit IDs, including the four survey IDs. Use explicit endpoint names recognized by OpenAPI or an earlier operation transformer when relocating, disambiguating or preserving published names. Verify the export. Never reuse a retired ID. When both routes coexist, keep the old ID on the deprecated route and name the successor separately. Deprecation alone never renames a method. Verify case-insensitive uniqueness. Review every ledger rename as a potential generated-source break including newly assigned names replacing generator defaults.

## Mutation standard

Use three states only for presence-sensitive members. Keep omits the key, Clear writes JSON null, Set writes a validated value. Task PATCH applies this to goal, deliverable, constraints and deadlineAt. Angular maps empty brief input to Clear. Preserve expectedVersion, title, priority and progressPercent on every request. Validate the version before retrying. A conflict requires rereading and reconciling user intent. Reject invalid Set(null) before mapping. Use a presence-aware writer or explicit object projection at the final serialization boundary. Never serialize a default-filled DTO over that projection. This protocol uses ordinary JSON. JSON Patch, Merge Patch and nullable DTOs alone do not implement it.

Check [shared vectors](../../frontend/src/app/features/projects/task-intent.json), ProjectsController.UpdateTask, TaskCommandService.UpdateDetailsAsync, TaskUpdateDetailsRequestContractTests, WorkspaceAndTaskContractOnPostgreSql and projects.task-brief-contract.spec.ts together. Test invalid input, canceled sends, anonymous calls, other tenants, stale replay and concurrent writes with a fresh database read. No service validation attributes were added. The required list reflects successful command preconditions. Nullable binding types and numeric strings remain broader than successful input. Trimming and ordered dates need semantic verification.

## Reproduction and review

From the repository root with the pinned SDK, Node 24, Bash and Python 3, run the following. Use separate clean base and head checkouts for exports. Save the base outside the head build outputs. Use a disposable database account allowed to create test databases and set POSTGRES_TEST_CONNECTION_STRING for the provider test.

```sh
dotnet build src/Coglatas.Web -c Release -p:OpenApiGenerateDocuments=false -p:RestoreLockedMode=true
bash scripts/ci/generate-security-openapi-from-prebuilt.sh artifacts/current.json
spec=artifacts/current.json
tool=scripts/contracts/review.mjs
node "$tool" normalize "$spec" > artifacts/normalized.json
node "$tool" check "$spec" --coglatas
node "$tool" diff artifacts/base.json "$spec" > artifacts/diff.json
node "$tool" extract "$spec" diff artifacts/diff.json
node "$tool" extract "$spec" id V1TasksByIdPatch --pretty
node "$tool" extract "$spec" route 'PATCH /api/tasks/{taskItemId}'
node "$tool" extract "$spec" domain Workspaces
node "$tool" extract "$spec" resource tasks
node "$tool" extract "$spec" schema OptionalString --spec
node scripts/contracts/audit.mjs "$spec" artifacts/inventory scripts/contracts/ledger.json
node --test scripts/contracts/review.test.mjs
dotnet test tests/Coglatas.Tests -c Release --filter 'FullyQualifiedName~WorkspaceAndTaskContractOnPostgreSql|FullyQualifiedName~TaskUpdateDetailsRequestContractTests'
npm --prefix frontend ci --ignore-scripts
npm --prefix frontend test -- --include=src/app/features/projects/projects.task-brief-contract.spec.ts
```

The extractor reads the export locally. Give the agent only the output. Use the exact tag from operations.ndjson for domain. Diff extraction selects affected operations present in the supplied export. Use the base for removals. Unsupported external refs fail closed. Use --spec for OpenAPI only. Inspect the delta paths and before/after values. This structural classifier flags potential breaks conservatively and cannot prove directional compatibility, runtime policy or domain semantics. Check array changes manually.

For an existing endpoint, locate its operation by route or ID and inspect the extracted
request, status/media branches and referenced schemas before changing the handler. Inspect
the handler and its HTTP tests for runtime behavior the slice cannot establish. For a new
operation, verify its ID and extract the candidate after export. For a shared schema
change, use the diff's affected operations to select consumer tests. For Task PATCH,
verify omission, null and a value independently against the Keep / Clear / Set standard.
Re-export after the change, compare against the unchanged PR base, and attach the delta
and focused runtime results to the review. Use the existing implementation workflow for
internal changes and compare exports when a refactor touches metadata discovery.

Audit outputs operations.ndjson, schemas.ndjson, domains.json, summary.json, debt.json and a compact ID and finding ledger. Historical flags are review work. Compare against the base ledger before accepting any change to it. Require a linked owner decision, scope and expiry for exceptions. Retire resolved entries. Never regenerate the baseline to silence a warning. Existing export checks remain active. Duplicate IDs fail export. PR inventory review reuses the routed build and remains advisory. Consider blocking new unresolved findings only after owner review and cross-platform parity. No generated drift enforcement.

## Adoption and rollback

Review metadata and ID commits independently. Revert the ID transformer and registration together if consumer naming regresses, restoring the previous ledger. Roll back metadata per operation and re-export. Switch any pilot back to the native DTO adapter at composition, remove its tool and rerun identical port tests. No database or deployment migration. Keep Candidate E, Refitter and Kiota experimental pending the [qualification gates](https://github.com/Coglatate/Coglatas/issues/3864).
