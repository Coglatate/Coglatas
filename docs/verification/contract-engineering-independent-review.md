# Independent Contract Engineering adoption review

## Verdict

**#3865: Conditional.** Adopt the generator-independent direction after the draft passes its protected checks, the advisory baseline has an owner, and #3863 records the unresolved API contract debt. The foundation is useful now for local review and targeted evidence. **#3866: Keep experimental.** Qualify a reversible TypeScript read pilot separately. Defer C# client adoption and reject raw generated Task write DTOs for presence-sensitive writes.

| Reviewed revision | Exact commit | Base and merge base |
| --- | --- | --- |
| Main | `54dd6adb65d407fd900d12c78d61261023584f4b` | Remote main |
| [Foundation draft](https://github.com/Coglatate/Coglatas/pull/3865) | `88b682c4309e24cfc7a7ac6ce5b0c36f762ead8f` | Main above |
| [Qualification draft](https://github.com/Coglatate/Coglatas/pull/3866) | `139ad712a9ceb013345de32d7a6863528a6c630b` | Foundation above |

Both drafts were open without submitted reviews or inline comments. The original foundation snapshot had 43 successful, 13 skipped and two failed checks when its runs settled. [ReSharper exited 1](https://github.com/Coglatate/Coglatas/actions/runs/52324874818/job/161830796490). [The isolated security runtime job failed](https://github.com/Coglatate/Coglatas/actions/runs/52324874818/job/161830796167). These results prevent a CI pass verdict. The stacked snapshot had 26 successful and 10 skipped checks and does not supersede either failure. Coordinate the overlapping survey publication correction in [#3860](https://github.com/Coglatate/Coglatas/pull/3860), OpenAPI publisher work and connector fixture work before integration. The original worktrees and historical experiments remain available.

## Subsystem review

| Subsystem | Verdict | Review dimension and evidence |
| --- | --- | --- |
| Ownership and developer workflow | CONDITIONAL PASS | Code-first ownership avoids a second handwritten API catalog. Inspect controller and use case after extracting a slice. Start a new operation by route or resource, and compare against the base when an ID changes or a route disappears. |
| Task and Workspace metadata | CONDITIONAL PASS | Controller annotations add metadata only. Real PostgreSQL HTTP evidence covers Task 200/409, representative error, auth and tenant branches, and the Workspace projection. Coverage still needs negotiated media, a populated archived response and production auth evidence. |
| Operation identity | CONDITIONAL PASS | Exact export confirmed 568 IDs with zero missing or case-insensitive duplicates. Seven C# cases cover placeholder rename, method/resource addition, versioning, input order, explicit overrides and collisions. |
| Inventory | CONDITIONAL PASS | Detects metadata debt independently of SDKs. It classifies review hints and tracks individual changes against the base. Route and field-name heuristics require runtime confirmation. |
| Extraction | CONDITIONAL PASS | Fixed security closure and nested JSON Pointers. Cycles terminate and unsupported refs fail explicitly. See findings ledger for remaining reference and link limits. |
| Semantic comparison | CONDITIONAL PASS | Negative fixtures exercise route, ID, shared validation, security, required parameters and response changes. Human review is required for array edits, runtime policy, and directional compatibility. |
| Mutation semantics | CONDITIONAL PASS | Task fixture preserves native intent through an actual PostgreSQL 18.7 round trip. The raw generated C# boundary fails qualification. |
| Advisory CI | CONDITIONAL PASS | Reuses the same producer artifact. Base-ledger comparison and explicit exporter/verifier routing implemented. Hosted acceptance remains open. |
| Mandatory generation and broad adoption | BLOCKED | Requires compatibility, platform and dependency evidence and owner approval. |

## Operation identity stability

The transformer derives defaults from the HTTP method and path only. Handler, backend implementation method, file, namespace and group refactors are internal changes when the discovered method/path and explicit metadata stay fixed. The document-level tests change input order and implementation metadata. They do not launch twelve separate refactored applications. Registration moves that change grouping prefixes are wire changes. Adding an operation and adding a version are additive wire changes, with collision rejection if two routes normalize to the same name. Changing an explicit name changes generated source. Relocation changes the route and would change the default ID even if its business meaning survives. Preserve the ID explicitly on the replacement when retiring the old route, or retain the previous ID on the deprecated route and give the successor its own ID when both coexist. Keep the existing ledger as review evidence and use conventions plus exceptions. A manual compatibility registry is premature.

Two exports from the clean Windows build produced SHA-256 `77fcf8706fcd5947a35eef2e7723cfc54fc4384b9c4e8c82d64281c9f214d45e`. Both SEC-01 and AV-MIG verifiers passed. Cross-platform and separate clean-checkout byte parity remain open. Compare diffs and retain the previous export when refactoring public identity.

## Debt inventory and shared remediation

The fresh foundation export has 430 paths, 568 operations, 577 schemas, and 394 operations with success-body review flags, down three from the historical main export. There are 402 incomplete and 166 unverified operations under the inventory rules, 22 authorization-review flags, and 568 error-body flags. Zero operations are marked fully verified by static tooling. The audit emits per-domain and whole-document counts. The three success categories partition the current 394 flags, and are triage hints.

| Hint | Operations | Representative pattern | Correction, verification and cost |
| --- | ---: | --- | --- |
| Read review | 144 | Task detail/activity and Workspace membership use result wrappers and return typed payloads behind broad action types | Use declared typed success DTOs at mapping boundaries once observed. Verify selected body, status, paging, serialization and authorization. Medium cost per shared projection. |
| Possible empty | 210 | Create/update/delete actions may return an object, an empty 200, or 204 | Separate actual empty successes from payloads. Require status/body tests before marking an intentional exception. Broad inference creates high compatibility risk. |
| Possible stream | 40 | Files and export routes can return binary data or JSON metadata | Verify content type, stream/file response and headers by branch. A route name is weak evidence. Medium cost per response pattern. |
| Error/authorization | 568 / 22 | Framework 414, challenge and authorization, local envelopes and middleware | Model bodylessness and response shape by source and status. Keep ProblemDetails and local JSON envelopes separate. High cost where feature policies differ. |

No new runtime schema inference was added. Task PATCH and the two Workspace reads are the verified direction for metadata-only remediation. Task request presence requirements describe successful commands. Trimming, numeric strings, nullable binding, priority validation and dates still require runtime evidence before adding stricter schema constraints. The dashboard role has a scoped nullable string representation. Other role DTOs retain their own behavior. The documented Task conflict type is a mirror of the local HTTP result shape, so it needs a paired contract test to catch future drift. Verify cursor wrappers, polymorphism, endpoint filters and custom serializers in separate root-cause batches. The existing baseline is retained. New flags and removed routes are compared by key and cannot cancel each other out through a lower aggregate count.

## Runtime boundaries

The fresh focused run used a disposable migrated PostgreSQL 18.7 instance, real HTTP middleware, test authentication and fresh persistence reads. It covered Keep, Clear and Set, invalid/stale versions, competing updates, unauthorized and cross-tenant denial and a pre-canceled send. It did not establish synchronized contention, in-flight cancellation, production identity, or every unsupported-clear branch. Angular and C# must send omission for Keep, JSON null for Clear and a validated value for Set. For example, a TypeScript adapter can use `{ ...required, ...(intent.kind === 'keep' ? {} : { goal: intent.kind === 'clear' ? null : intent.value }) }`. A C# adapter can populate required keys in a dictionary and add `goal` only for Clear or Set, then send the projected JSON directly. Keep generated read types behind the application port. Enforce the write boundary when a real generated adapter exists, with a port-level negative test that fails if a raw DTO is serialized.

## CI and reproduction

Use the commands in the [ADR](../decisions/contract-engineering.md). Run these additions from the foundation checkout. See the [findings ledger](../../scripts/contracts/independent-review.json) for individual reproduction, verification and remaining risk.

```sh
node --test scripts/contracts/review.test.mjs
node scripts/contracts/review.mjs check artifacts/current.json --coglatas
node scripts/contracts/audit.mjs artifacts/current.json artifacts/review-inventory scripts/contracts/ledger.json
bash scripts/ci/test-route-main-ci-changes.sh
dotnet test tests/Coglatas.Tests -c Release --no-build --no-restore --logger "trx;LogFileName=contract-review-full.trx"
dotnet test tests/Coglatas.Tests -c Release -p:OpenApiGenerateDocuments=false -p:RestoreLockedMode=true --filter 'FullyQualifiedName~OperationIdTests'
dotnet test tests/Coglatas.Tests -c Release -p:OpenApiGenerateDocuments=false -p:RestoreLockedMode=true --filter 'FullyQualifiedName~WorkspaceAndTaskContractOnPostgreSql|FullyQualifiedName~TaskUpdateDetailsRequestContractTests|FullyQualifiedName~UsesOneSignificantRequest'
```

The Release build succeeded with zero warnings/errors. The initial focused runtime run passed 17, skipped zero. ID tests passed 7, skipped zero. The final combined run after fixture cleanup passed all 24 with zero skips. Its fresh export matched the original hash and passed both verifiers. The historical regex timeout was in the non-backtracking mention parser during a comment update. The focused review passed it once. Cause and frequency remain unknown. Keep the historical failure and subsequent full pass separate.

Observed Windows wall times were 15.11 and 11.24 seconds for export plus verifiers, 0.30 seconds for normalization, 0.75 for structural comparison, and 0.12 for a Task slice. An initial comparison timing command split the Windows path and exited 1. The corrected invocation passed. These are single observations. CI marginal cost and cache effectiveness remain unmeasured. Angular/Avalonia model-only changes use their consumer checks. Source and dependency inputs that change the server schema need the server producer. The existing security verifiers remain enforced. The contract review step is advisory, with no generated drift enforcement. Use lightweight focused tests for future consumer routing rather than a full export on every app-model change.

## Independent qualification and approvals

| Component | Decision | Evidence, blockers and rollback |
| --- | --- | --- |
| ADR | Adopt | Owner acceptance through #3865. Revert the guidance if ownership changes. No dependency impact. |
| Metadata corrections | Conditional | Focused provider evidence. Await current CI and outstanding content/authorization evidence. Revert individual metadata changes and re-export. |
| Operation ID conventions | Conditional | Stable for fixed inputs and tested collision rejection. Source changes need review. Revert registration and transformer together if required. |
| Inventory | Adopt | Per-key advisory evidence with unresolved debt. Revert the CLI and associated guidance together. |
| Extraction | Conditional | Current export and targeted fixtures pass. External, top-level path-item refs and linked operations need scoped support before claiming general OpenAPI coverage. Roll back CLI independently. |
| Semantic comparison | Conditional | Conservative structural reporting. Runtime validation and directional review remain necessary. Roll back CLI independently. |
| Mutation standard | Adopt | Native PostgreSQL evidence. Preserve handwritten projection and application-owned intent across any generator change. |
| Advisory CI | Conditional | Reuses the existing build. Await protected checks and exact-head hosted evidence. Revert advisory step without weakening verifiers. |
| Mandatory contract regression checks | Defer | Require baseline ownership, false-positive review, hosted cost and owner approval. |
| TypeScript DTO generation | Pilot | Proposed initial read shape is the Workspace dashboard array behind its Angular mapping boundary. Require a populated test-auth HTTP read vs native DTO, enum/nullable parity, exact package approval and rollback test. Remove the tool and switch back to native mapping. |
| C# read DTO generation | Defer | Standalone projection is promising. Avalonia integration and NSwag supply-chain closure remain open. Keep native transport and projection. |
| C# mutation DTO generation | Reject | Raw nullable Task DTO collapses Keep/Clear. An application adapter or handwritten request remains viable. |
| Candidate E | Experimental | Earlier experiments retained. No adoption evidence. |
| Kiota and alternatives | Retain as alternatives | Reevaluate only for a specific unresolved requirement. Selection remains subject to #804. |
| Repository-wide generation | Defer | 402 incomplete operations, platform and approval gaps. |
| Mandatory generated-code enforcement | Defer | Explicit owner approval and reversible qualified workflows required. |

The isolated TypeScript audit reproduced 33 dependencies and zero reported findings. The exact historical combined lock reproduced six findings, including three critical, among 200 locked packages. The first audit without the matching manifest assessed a smaller graph and is excluded. Existing detailed historical evidence remains in the qualification draft. Reject the combined graph. Current provenance, trust, exact licenses, notices, SBOM and the complete C# dependency closure require [#804](https://github.com/Coglatate/Coglatas/issues/804) review before adoption.

PostgreSQL 19, production auth, cross-platform client verification, Avalonia and external connector qualification remain open. They constrain runtime claims and production pilot scope. Missing Docker/WSL limits Linux parity here. The advisory foundation can proceed through its own approval and CI gates. No host environment changes are required for the local PostgreSQL 18 evidence.

## Development efficiency and remaining work

The stacked draft retains twelve matched synthetic mutations in `qualify.mjs` and `compare.mjs`. Its measurements of 16 native versus 9 Candidate B handwritten changed lines, plus 54 TypeScript and 16 C# generated changed lines, are historical microbenchmark evidence. The fresh timings above isolate CLI overhead. They do not measure model effort. For a repeated trial, give each configuration the same base commit, task definition, time limit, test commands and acceptance diff. Use independent worktrees and record A handwritten, B extraction and review, C B plus TypeScript, D B plus C# read/explicit write adapter, and E both generators. Reset for each case and record actual input/output/cached/reasoning tokens when exported by the agent host, turns, tool calls, files and bytes, elapsed implementation and verification time, failures, changed lines, and measured human review effort separately. Alternate configuration order and retain failures. No independent repeated task-level telemetry was collected in this review. With no measured savings, the break-even threshold is unresolved. Count one-time integration and debt work, recurring CI and dependency maintenance, agent and human review cost, and the eventual generator swap. A pilot earns expansion only if measured recurring savings exceed those costs.

Keep [#3863](https://github.com/Coglatate/Coglatas/issues/3863) for runtime-backed debt work and [#3864](https://github.com/Coglatate/Coglatas/issues/3864) for separate pilot, adapter, benchmark and provenance evidence. Owner approval is requested for the ADR and advisory baseline after hosted verification. Any tool adoption requires a separate #804 review. Mandatory gates and production dependency changes remain separate decisions.

## Full-suite and independent trial results

The full local backend run passed 4,503, failed zero and skipped 919. From the TRX and the conditional test attributes, six skips were Linux-only controls (three pidfd tests and three shared-memory/flock tests). The remaining 913 were database-gated on this run. No separate skip mechanism was found for production authentication, feature flags, historical exclusions or known defects. Production auth and other integration gaps sit outside that count. The focused PostgreSQL run independently executed the adoption-relevant fixture. The mention-parser failure did not repeat in the full local run either.

The isolated TypeScript dashboard slice generated with openapi-typescript 7.13.0 and passed TypeScript 5.9.3 strict compilation. The retained standalone C# probe confirmed projection parity on a synthetic row and repeated the negative control for raw mutation DTOs. There was no live generated-client acceptance run. This supports a proposed TypeScript read pilot, with C# read and handwritten C# mutation adapter qualification separate.

The full local router fixture run exited 1 in Git for Windows because its pre-existing newline filename was rewritten as a private-use character. The six scoped contract routing fixtures subsequently passed. Linux coverage remains required. The ReSharper SARIF identified a disposed-host capture and redundant qualifiers in the changed code. The patch passes the host explicitly, scopes request content lifetime, and removes the relevant qualifiers. Hosted verification is pending.
