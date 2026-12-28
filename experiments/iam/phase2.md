# Phase II qualification record

See [machine results](phase2.json), [proposed decision](DECISION.md) and [follow-on contracts](extensions.md). This is partial qualification. All figures are diagnostic under #1128. No weights, SLA or production activation.

## Provenance and replay

The stack began at #3883 b902187, #3885 2d527b9, #3887 3581759 on application 54dd6ad. Main first added release assurance at 143b53f, then password invalidation at ae0dd7f. Product revisions were kept separate. #3885 now splits an existing concurrency case into a real second partial class file to address the single-part inspection. #3887 received that parent update. No parent history rewrite. Phase II uses #3889 above #3887.

To repeat the latest product experiment in a disposable worktree at the full application SHA in phase2.json, overlay experiments/iam and the three test paths below from the corresponding candidate. The source tree under src must remain identical to the application SHA. No hosted artifacts required.

- tests/Coglatas.Tests/PostgreSql/Wpc02CCanonicalProjectCreatePostgreSqlTests.cs
- tests/Coglatas.Tests/PostgreSql/Wpc02CCanonicalProjectCreatePostgreSqlTests.Concurrency.cs
- tests/Coglatas.Tests/PostgreSql/TaskV1Pr05KanbanHostedHttpTests.cs

Use a private loopback PostgreSQL test cluster with database creation rights and a disposable migrated base database. Keep credentials outside logs and source. Windows trials used port 18622 and pooling on current main. The earlier stack trial disabled pooling. The base database is required by AuditFilterPostgreSqlTests independently of template migration. Its first run against an empty database failed. After base migration and using a fresh scope for post-change observations the original stack integration selection passed 22/22. The original decision suite passed 3/3. The latest baseline ran 239/239 focused tests, then 6/6 on the revised hosted and test split overlay and 1/1 on the additional repository probe. The final integration overlay then passed 8/8, including both collections, the hosted matrix and cancellation. These suites overlap. Architecture tests passed 15/15. No skips reported. This was not a full solution, Angular or Linux parity run.

Equivalent commands from repository root, with IAM_RUN pointing at an empty artifact directory, Python 3.12 and POSTGRES_TEST_CONNECTION_STRING set. Actual integration used separate build and no-build steps, with no-dependencies after building the references once. Current-main diagnostic builds used RunAnalyzers=false. CI gates remain unchanged.

~~~powershell
$lab = (Resolve-Path experiments/iam).Path
dotnet ef database update --project src/Coglatas.Infrastructure --no-build
python -B experiments/iam/compare.py --export | Set-Content -Encoding ascii "$env:IAM_RUN/inputs.json"
dotnet build tests/Coglatas.Tests "-p:CustomAfterMicrosoftCommonTargets=$lab/Probe.targets" -p:RunAnalyzers=false
dotnet test tests/Coglatas.Tests --no-build --filter "FullyQualifiedName~IamCancellation|FullyQualifiedName~IamHosted|FullyQualifiedName~IamBoundary|FullyQualifiedName~IamProjectPages|FullyQualifiedName~IamComparison|FullyQualifiedName~ConcurrentRetryCommitsOneProject"
dotnet test tests/Coglatas.Tests --no-build --filter FullyQualifiedName~IamProjectPages
python -B experiments/iam/semantics.py $env:IAM_RUN
dotnet test tests/Coglatas.Architecture.Tests -p:RunAnalyzers=false
dotnet list tests/Coglatas.Tests package --include-transitive --vulnerable --no-restore
python -B experiments/iam/compare.py --self-test
python -B experiments/iam/registry.py
python -B experiments/iam/bindings.py
python -B experiments/iam/inventory.py
node experiments/iam/mock.cjs
frontend/node_modules/.bin/tsc.cmd --noEmit --strict --skipLibCheck --ignoreConfig experiments/iam/contract.ts
~~~

The earlier broad run also selected Wpc02AWorkspaceAuthorizationTests, Wpc02BCapabilityGrantWorkspaceGeneralPostgreSqlTests, Wpc02CCanonicalProjectCreatePostgreSqlTests, WpcFinal03FileAuthorizationTests, FileSharingServiceTests, HubSubscriptionAuthorizerTests, TenantAdministrationServiceTests, CapabilityGrantServiceTests, AuditAuthorizationServiceTests, ProjectListQueryRegressionTests, Wpc02FNotificationNavigationPostgreSqlTests, PasswordChangeInvalidationPostgreSqlTests, HugePagesStayEmpty, AuditFilterPostgreSqlTests, FileSharedProjectionHttpTests and RevokedFileObjectGrantRejectsRetainedCredentialThroughRealHttp. Private consistency controls are excluded from the public branch. Raw logs and reports remain local.

## Contract findings

| Path | Measured result | Boundary |
| --- | --- | --- |
| Incumbent | 14 allows, 11 capability denials, 3 membership failures, 3 hidden, 2 lifecycle failures | Command owns validation, scope, mutation and final failure. |
| B1 | Same 33 classifications and tenant-visible counts | One handler uses Fail with an allowlisted AuthorizationFailureReason. A missing or ambiguous reason fails the probe. No failure text goes directly to clients. |
| B2 | Same 33 and effects | Typed result survives the framework bridge. A disagreement fails the trial. |
| B3 | Same 33 and effects | No framework round trip. A separate options preflight still adds work and may become stale. Prefer sharing the command evaluator. |
| Casbin and both graph hybrids | Each matched 33 binary decisions | Synthetic facts only. No command, persistence, rejection, HTTP or disclosure credit. |

semantics.py compares an explicit classification table against each adapter. The initial binary table predates these runs. Classification expectations were reconciled with known incumbent results and source, so independent review is still needed. The test checks Project, ProjectMember, ProjectCreated and authorization outbox counts per tenant. It does not assert complete row contents or global absence of writes.

Kestrel uses real cookies, CSRF, controllers, service registrations and migrated PostgreSQL through the existing Kanban test composition. Across four modes anonymous options returned 401, signed-in options 200, invalid title 400, denied creation 403, suspended workspace membership 404. The final matrix also exercised a missing group (404), read-only Workspace (409), creation and identical retry (201), conflicting retry (409) and an injected service outage (503). The POST error objects matched exactly within each scenario, with nonempty trace and request IDs checked separately. The retry preserved Location, one matching Project and membership, one creation audit and a single additional authorization outbox event. Cancellation was checked at the evaluator entry only.

Only valid ungrouped requests use the experimental hosted gate. Invalid and grouped requests delegate. GET remains canonical. The controller retains its own mapping. A middleware challenge alone cannot supply it. Options cannot distinguish every hidden group from insufficient authority. The outage used a synthetic service failure, not a live database failure. Mid-flight cancellation, concurrent modification beyond idempotency, full success bodies and other validation orderings still require differential evidence.

## Queries and consistency

- Q1 used real ProjectRepository.ListVisiblePageAsync with migrated Projects, two membership densities, ordered pages of ten, exact counts, empty scope and removal between reads. For 100 and 1,000 rows, every second or every 31st project was accessible. One warm-up per cell, then 40 to 51 timed pages. Single-client p50 ranged from 7.05 to 11.82 ms. The method counts and reads separately. It returns null for nonempty search, preserving the application's ordinal fallback. Do not infer a single snapshot or SQL search parity.
- Four hosted Task subresource cases checked six rows, page boundaries, excessive offsets and authorization. Audit filters ran against PostgreSQL. Shared File projection tests used an explicit test host. Those are separate controls, not equivalent cross-engine implementations.
- Q2 through Q4 used 100 synthetic attempts per engine. Individual checks, five batches of 20 and enumeration agreed on all 15 permitted IDs. The engines evaluated projected attempt facts, not persistent project graphs. No production cursor or lookup truncation guarantee follows.
- Q5 compared generated relational predicates to supplied authorized ID arrays inside EF before order, offset, cursor and count. Two densities at 100, 1,000, 10,000 and 100,000 rows passed including search, exclusions and a changed predicate between pages. Arrays were generated independently of the live engines. The fixture has simple titles and integer IDs. It does not cover deep inheritance or changing multi-page lookup snapshots.
- Q6 remains unapproved. Neither an opaque engine token nor a model ID establishes that the source commit has arrived. Workspace, task root, file, search, audit and recipient lists still lack complete cross-strategy evidence, including partial failures and field disclosure. Never post-filter a page or disclose a pre-authorization total.

A new request after a committed revocation distinguished sole and alternate paths. In-flight controls used an intervening transaction and a deterministic database wait, with fresh-scope checks and rollback. No through-commit guarantee is established. Detailed results remain private. The owner must decide whether a given command may finish under a previously valid decision. For strict operations, test a final compare against a tenant/resource authority generation updated by every relevant writer, inside the write transaction, fencing the affected row through commit. Include expiry and lifecycle facts. Compare against narrow row locking and measure contention and retries before adoption. A read followed by a separate write, an outbox message, a cached DbContext or isolation level alone does not prove the desired ordering.

## Engine trials and supply chain

No Docker or Podman CLI was available. WSL was untouched. Download the Windows amd64 archives from [OpenFGA v1.23.1](https://github.com/openfga/openfga/releases/tag/v1.23.1) and [SpiceDB v1.58.0](https://github.com/authzed/spicedb/releases/tag/v1.58.0). Verify SHA-256 against both the release metadata and phase2.json before extraction. Place executables in separate openfga and spicedb subdirectories under a lab root. Run python -B experiments/iam/engines.py LABROOT. It binds HTTP and gRPC to loopback, disables the playground and SpiceDB telemetry, scopes metrics, uses a disposable key and memory stores, terminates both processes and verifies connection refusal. PostgreSQL was stopped. The stopped synthetic cluster and diagnostic tools remain local. No machine service was installed.

Copy casbin/ outside the repository before running dotnet run -- INPUTS_JSON OUTPUT_JSON there. Check with compare.py --check OUTPUT_JSON. Run dotnet list package --vulnerable --include-transitive in the copy. The [Casbin.NET](https://github.com/casbin/Casbin.NET) 2.21.4 NuGet trial used a file model and CSV seed. Domain inheritance, exact scope isolation, conditional visibility, group matching, expiry normalization, grant removal, reload and replacement were exercised. Readers holding an old snapshot can still use it. No durable concurrent policy store or causal reload is proven.

All three projects use Apache-2.0. Exact archive hashes and the resolved NuGet list are in phase2.json. Syft 1.58.0 produced local CycloneDX JSON for each Windows executable and the initial Casbin output directory. Grype 0.124.0 scanned those inventories using the 2026-12-28 database. NuGet reported no known packages in the isolated or test-project vulnerability queries. OpenFGA needs private finding triage. Zero reported matches elsewhere is not clearance. The Casbin snapshot control was added after the initial binary inventory. The separate updated inventory covers that control. Rebuild SBOMs for admission. Maintenance commitments, supported deployment matrices, signatures, linked component licenses, reproducible rebuilds and update/restore drills remain open under #804. No Windows result qualifies a Linux service or real datastore.

The graph measurement includes one write where needed and one check over loopback per case, one warm-up corpus then five timed passes. OpenFGA p50/p95/p99 in ms were 14.68/31.57/42.19 and SpiceDB 15.85/32.33/40.46. Approximate serial rates were 70 and 59 per second. Casbin measured 1,650 repeated in-process calls after an initial call per case. These exclude projection and persistence. The four database paths used 33 mixed cases each in fixed order. See phase2.json. No fair speed ranking, confidence interval, production capacity, sustained memory, CPU, query instrumentation, recovery SLA or deployment cost follows.

With LABROOT/inputs.json exported, run python -B experiments/iam/evolution.py LABROOT. In a disposable copy, removing group inheritance deleted one CSV edge and replaced one expression in each graph model. The three changed fixture lines were group-bound, group-private-grant and remaining-group. All three engines passed the revised table. No package, schema or wire changes. The models still duplicate relationship alternatives and depend on the same application facts. No measured developer time or equivalent full application refactor. AI maintenance benefits remain hypotheses.

## Coverage limits

The 32 rows of scenarios.csv are proposed expectations, not 32 additional passes. A dash means no assertion. Scope create applies to all seven paths for binary outcomes only, app to incumbent workflows and future typed integrations, proposal to unresolved semantics. No provider earns additional credit from overlap. The registry validates 19 keys, ten central plus nine survey literals. Seven have an explicit operation row. Twelve lack that mapping and a dynamic grant parameter needs runtime reconciliation. bindings.py produces review-only C# suitable for shared desktop consumption, TypeScript, localization keys, documentation references and three synthetic unknown controls. Hold OpenAPI annotation generation until endpoint identities and effective metadata are reconciled. No live grants read.

MockApp was present at 767f8165 on a dirty branch. #3873 does not establish route admission. The isolated inspector passed ten offline scenarios, including keyboard submission, narrow overflow, wide reset, hash navigation, hidden, stale, unavailable and unsupported cases. It models assignment state and simulated history only. Live identity, conflict recovery, real invite/session data, authorized inspection, complete accessibility and assistive technology checks are pending. Astra was unavailable. Independent review is pending, including the oracle, redaction, concurrent changes, dependency and rollback assumptions.
