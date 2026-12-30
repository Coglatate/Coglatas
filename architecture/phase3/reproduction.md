# Reproducing Phase III-A

Use full Git history, Node 26 with npm, TypeScript 6.0.3 from the locked frontend,
.NET SDK 11.0.101, and a fresh worktree. The original registry remains authoritative
for observed file ownership. No branch in this stack changes production.
A draft by itself may intentionally lack another draft's CLI.

## Reconstruct the inputs

From a clean clone fetch the pull refs and check each head against the ledger.
If a ref advances, use the pinned commit, or stop if it is unavailable.
Create local integration commits only. Preserve the given order. Do not merge
the drafts on GitHub. The package study #3914 is needed for release fixtures.

~~~powershell
git fetch origin main
foreach ($n in 3916,3915,3914,3924,3930,3929,3931) {
  git fetch origin "pull/$n/head"
  if ($LASTEXITCODE) { throw $n }
}
git worktree add --detach ../ck-replay bfb5a9897da16db04795b6c7b6684aa413d977d6
Set-Location ../ck-replay
foreach ($sha in @(
  '7fd3ea3d2b2d94f629fe87a9f8bb373aa5bb4fa7',
  '11107b849502fbbac4c4f3519f390df5ecf5b78a',
  'c6579dd4cd1a45f248320a8857bb9198dc409144',
  '99b7c4dab9857469e94a4da1ae54a146ec63c0c8',
  'c4674c0e8eb9cf25e15d158d97e034a481cffd47',
  '6cbe1ea74302ea4f3d5e0d820d5c65994bc8eb74',
  'eaf608fffad1a988ba67d333193912150d91ae40',
  '57de40d78032d3bb7646c2d0df1c009acc69dd72'
)) {
  git merge --no-ff --no-edit $sha
  if ($LASTEXITCODE) { throw $sha }
}
git diff --exit-code 57de40d78 HEAD -- src frontend tests/Coglatas.Tests
git status --short
~~~

Stop on any failed command. For the earlier product omit the last merge.
To reproduce the original unextended observer stop after the first three
merges and run only the capture steps through check.mjs.
Locally generated merge SHAs and the 100 first-parent history window vary.
Use the normalized digest and compare the original graph separately from
the extension, current revision, and co-change fields. Replaying the exact
same checkout twice should produce byte-identical graph files.

## Capture and validate

Use fresh sibling directories for each run. The measured run used an isolated
installation of the exact locked TypeScript through NODE_PATH, without modifying
package files. A full frontend install is also supported.

~~~powershell
npm --prefix frontend ci --ignore-scripts
dotnet build src/Coglatas.Web --no-incremental "-p:CustomAfterMicrosoftCommonTargets=$((Resolve-Path tools/architecture/backend/Capture.targets).Path)" -p:RestoreLockedMode=true
dotnet run --project tools/architecture/backend -- ../observed
node tools/architecture/backend/stewardship.mjs ../observed
node tools/architecture/observe.mjs ../observed
node tools/architecture/check.mjs ../observed 2026-12-30
node --test --test-concurrency=1 tests/architecture/*.test.mjs
node --test --test-concurrency=1 tools/architecture/release/*.test.mjs
node tools/architecture/phase3/data.mjs ../observed ../classified ../catalog.json
node tools/architecture/phase3/contracts.mjs ../observed ../classified
node tools/architecture/phase3/qualify.mjs ../observed ../views ../classified/contract-inventory.json
node tools/architecture/phase3/qualify.mjs ../observed ../repeat ../classified/contract-inventory.json
git diff --no-index --exit-code ../views ../repeat
~~~

The catalog argument is optional. Omitting it leaves the provider comparison
unverified. Never supply the production connection. For the measured catalog
a new disposable PostgreSQL 18.7 cluster bound to loopback was initialized
with an empty database. The probe confirmed the new server data directory,
used the repository AppDbContext with an unavailable tenant, applied
Database.MigrateAsync, counted Database.GetAppliedMigrations and inspected
HasPendingModelChanges. Run [catalog.sql](../../tools/architecture/phase3/catalog.sql)
on that database and save its single JSON value as UTF-8 without a BOM.
An alternative is the repository design-time migration command and psql -XAt
with the SQL file and output path. Confirm public schema and all 122 migrations.
Stop the test cluster after use. Catalog counts exclude non-public schemas,
views without FK metadata, access policy, triggers and privileges.

For native transaction coverage set POSTGRES_TEST_CONNECTION_STRING only
for an isolated disposable instance. Preserve the existing fixture database
creation and cleanup. Check TRX counts and provider execution.

~~~powershell
dotnet build tests/Coglatas.Tests -p:RestoreLockedMode=true
dotnet test tests/Coglatas.Tests --no-build --filter 'FullyQualifiedName~Wpc02DActivationTransactionPostgreSqlTests|FullyQualifiedName~Wpc02DProjectActivationPostgreSqlTests|FullyQualifiedName~Wpc02CCanonicalProjectCreatePostgreSqlTests|FullyQualifiedName~OutboxReplayPostgreSqlTests|FullyQualifiedName~WorkspaceSurveyPublicationPostgreSqlTests' --logger 'trx;LogFileName=provider.trx' --results-directory ../pg-results
~~~

## Reading and retaining the evidence

- observed/inventory.json is the module inventory. Use history.json, compilations.json,
  ownership.json, stewardship.json, migrations.json, findings.json and symbols.jsonl
  with it. A successful advisory check can still report existing findings.
- classified contains the [data](https://github.com/Coglatate/Coglatas/pull/3930) and [contract](https://github.com/Coglatate/Coglatas/pull/3929)
  inventories, decisions and migration plan. Inspect data-summary.json for drift.
- views contains module-assessments.json, proposed-module-registry.json,
  candidates.json, canonical.jsonl, exclusions.jsonl, source-delta.json,
  unresolved-reconciliation.json, unresolved-classification.json,
  endpoint-resolution.json, ablations.json, overview.json, comparison.json,
  G01 through G18 matrices, SCC metadata, witnesses and DOT exports.
  See [projection policy](projections.md). Missing observations and changed
  baseline digests require reconciliation before updating a pin.
- Keep raw stdout, stderr and exit codes with local outputs. Compare run times
  separately from deterministic evidence. Large source-derived files remain
  outside Git. The summary, ledger, review, digests and regenerators are the
  review surface. No CI enforcement, release manifest change or package is required.
