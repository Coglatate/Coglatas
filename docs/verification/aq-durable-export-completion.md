# AQ durable export completion checkpoint

## Scope

This inactive slice adds the atomic `Building` to `Ready` persistence boundary
for the existing export execution store. It does not register a production
worker, schedule jobs, authorize source access, issue grants, or enable artifact
delivery. The consolidated AQ change remains a Draft and `RELEASE_NO_GO`.

`FeedbackExportArtifactStorage.StageAsync` returns an immutable verification
receipt only after reading every stored artifact and verifying its exact length
and SHA-256 digest. The receipt has no public constructor, carries the
tenant/requester/request and claim identity, and copies the manifest collection.
A receipt does not attest that the persisted claim or requester authority is
still current.

`EfFeedbackExportExecutionStore.TryCompleteAsync` takes the scoped request row
lock, checks the expected version, locks the claim's four reservation rows,
and compares every stored manifest field with the verified receipt. It samples
the clock after these reads and lock waits, then evaluates the domain transition.
One version-conditioned update records `Ready`, the completed claim, and the
completion time while clearing the active lease. Missing, mismatched, stale,
cancelled, revoked, expired, and out-of-scope attempts cannot complete the request.

Completion is provisional when the caller owns an enclosing transaction. A
rollback restores the original checkpoint without tracked changes or a second
artifact set. After an uncertain commit, a fresh scoped read reconciles the
completed claim and its manifests; retrying completion does not create another
completion or renew the claim.

## Persistence and retention

Migration `20261210090000_AddInactiveSurveyFeedbackExportCompletion` adds two
nullable checkpoint columns. Existing requests, grants, queued executions, and
reservation identities receive no backfill. The check constraint distinguishes
uninitialized, pending, and completed checkpoints, and preserves the exact
request and lease cutoff semantics.

Completion guards require an existing live claim and four matching
reservations. They preserve the completed claim, timestamp, source and request
identity. The bound reservation rows cannot be changed or removed, including
after revocation or expiry, so cleanup retains the exact completed identities.
The guard applies only to the completed claim; abandoned or uncompleted claim
reservations remain removable. Writers that remove these older rows must take
the request lock before reservation locks, as completion does. The schema does
not implement byte cleanup or a retention/deletion policy for completed metadata;
those remain separate work.

Reads project the checkpoint and its completion-bound reservation set in one
SQL statement. Restoring `Ready`, revoked, or expired completion requires the
same complete, tenant/requester/source/claim-bound manifest. Revocation and
expiry preserve completion metadata but never restore worker ownership or
delivery authority.

The Down migration takes table locks and refuses to discard any recorded
completion, including terminal completions. A binary rollback should retain the
additive schema. Production migration timing and lock impact remain unqualified.

## Verification

The focused tests cover verified receipt immutability, exact persisted artifact
binding, wrong scope/version/claim, completion versus cancellation, expiry while
waiting for a request lock, recovery after lease expiry, enclosing transaction
rollback, immutable database metadata, and completed-manifest retention through
revocation and expiry. Existing domain tests cover complete-state restoration
and malformed manifests. The PostgreSQL suite also checks fresh migration,
legacy request/grant preservation, model parity, and conservative Down behavior.

Local verification used .NET SDK 11.0.100 and PostgreSQL 18.7 in UTC:

- Release test-project build: 0 warnings, 0 errors.
- Focused export suite: 55 passed, 0 failed, 0 skipped. This includes 15 native
  PostgreSQL store/migration cases, 13 domain cases, 13 storage cases, and 14
  renderer cases.
- The initial run passed 53 and failed 2 existing downgrade fixtures: EF had
  safely removed unused completion columns before an older Down guard refused,
  and those fixtures read the partially downgraded schema with the current
  model. The fixtures now first verify retained checkpoint/reservation data
  using compatible projections, reapply the additive schema, and verify full
  readback and model parity. The expected refusal remains mandatory.

The focused selection is
`FullyQualifiedName~SurveyFeedbackExportExecutionTests|FullyQualifiedName~FeedbackExportArtifactRendererTests|FullyQualifiedName~FeedbackExportArtifactStorageTests|FullyQualifiedName~FeedbackExportExecutionStorePostgreSqlTests`.
It runs through `dotnet test tests/Coglatas.Tests/Coglatas.Tests.csproj
--configuration Release --no-build --no-restore --filter <selection>` with
`POSTGRES_TEST_CONNECTION_STRING` pointing at a disposable PostgreSQL instance.
Exact composed-commit and hosted CI evidence are recorded in the PR.

These component checks do not qualify production scheduling, authorization and
grant delivery, cleanup, hosted/browser acceptance, or timed performance.
