# AQ durable export completion checkpoint

## Scope

This document covers the inactive `Building` to `Ready` persistence boundary
and Ready-only grant issuance. Production worker scheduling and HTTP delivery
require separate runtime composition and qualification. The consolidated AQ
change remains a Draft and `RELEASE_NO_GO`.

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
the request lock before reservation locks, as completion does. The schema does not implement a retention or deletion policy for completed
metadata.

Reads project the checkpoint and its completion-bound reservation set in one
SQL statement. Restoring `Ready`, revoked, or expired completion requires the
same complete, tenant/requester/source/claim-bound manifest. Revocation and
expiry preserve completion metadata but never restore worker ownership or
delivery authority.

The Down migration takes table locks and refuses to discard any recorded
completion, including terminal completions. A binary rollback should retain the
additive schema. Production migration timing and lock impact remain unqualified.

## Inactive Ready-only grant issuance

The persisted grant has a separate table and operation from legacy export grants.
Its requester-bound request foreign key, completed claim, source fingerprint and
digest over all four manifests identify the immutable completion. The receipt's
expiry is bounded by the request expiry and a five-minute grant lifetime.

Issuance requires the real current session, tenant membership, presentation
access, export capability and source fingerprint. The idempotency coordinator
claims the key and stages the grant and required issuance audit in one PostgreSQL
transaction. Admission takes the scoped request row lock before checking Ready
and reading its immutable completion. The transaction holds that lock through
the audit write and the authority and expiry check immediately before commit.
An uncertain commit is reconciled against an independent context without retrying
the insert. A replay revalidates current authority and the same Ready completion
under the request lock and returns the originally recorded receipt while valid.

Request transitions serialize with grant issuance through the request lock.
Membership, permissions and source visibility are re-read before commit and
before returning the receipt. Those checks observe committed state at each read.
The grant receipt carries no authority to transmit bytes without a separately
authorized delivery.

## Inactive local byte cleanup

The cleanup inventory locks the scoped request before inspecting the claim's
reservation rows. It preserves the current claim even if its lease has elapsed,
and preserves the completed claim while the checkpoint is Ready. A persisted
replacement, cancellation, failure, revocation or expiry can make the relevant
claim eligible. All reservation and completion metadata are retained.

Explicit callers must use the same dedicated local storage adapter for staging
and cleanup, and retry an unsuccessful reclamation using the same claim
identity. The Linux adapter takes an exclusive lock before writing or cleanup.
Cleanup flushes a permanent marker and syncs its directory chain through the
configured root before deleting bytes and matching interrupted upload files.
A crash can leave work for replay. The marker prevents later writes under the
retired claim. The root must be a trusted, dedicated filesystem on one host
and must preserve the marker. A volatile test mount qualifies process
coordination only. Shared and object
storage require their own coordination protocol. No background worker,
production cleanup schedule, or retention policy is activated by this slice.

## Inactive requester cancellation

The cancellation command resolves the current actor and session and checks
presentation access and the export capability for the recorded mode. The
durable checkpoint must belong to that tenant, requester, and request. A
difference in the current feedback snapshot does not block cancellation.

The persistence boundary locks the request before rechecking authority against
fresh database reads, including the locked checkpoint's mode. A committed
Cancelled state can replay its original version and attempt count after the
same authority check. The Queued and Building transitions commit together with
one required audit. A further current-authority check after staging the audit
can roll back both writes. The request lock serializes cancellation with
execution transitions. Session, capability, and project authority are read in
the transaction and can change after the final check. The isolated Test composition delegates cancel requests to this
command.

## Inactive checkpoint reconciliation

A future authorized caller can select up to 100 maintenance candidates for
one tenant and requester, ordered by request expiry and identity. Each
candidate uses a separate request lock and version-conditioned transaction.
Current time is sampled under the lock. Expiry takes precedence over retry
exhaustion. Exhausted queued work and expired leases with no remaining
attempts become Failed. Live leases, terminal checkpoints, and legacy
requests stay outside this maintenance operation.

The operation retains reservations and completed manifest identities.
Concurrent claim replacement changes the version and excludes the stale
candidate from the current pass. An interrupted pass can run again in a
fresh context. The result contains selected, expired, and exhausted counts.
Production scheduling, cross-tenant fairness, and operational authority
require separate composition.

## Stored delivery consistency

The durable boundary checks the requester-scoped grant against the persisted
Ready completion and the accumulated manifest digest before storage access.
It acquires the request lock for the format-specific audit, then checks the
Ready version, grant expiry, and current source and session authority. It reads
authority and time again after saving the audit and returns success after the
transaction commits. The application independently checks authorization,
execution, grant, and manifest after reading bytes and again before returning
the file. These checks observe committed changes and the request lock orders
execution transitions against audit admission. Session and source changes can
still occur after the last read. Storage access, the authorization commit and
HTTP transmission have separate consistency boundaries.

## Isolated HTTP composition and version compatibility

The synthetic Linux Kestrel harness explicitly registers the workflow against
its own migrated PostgreSQL database and private local storage root. Enrollment
creates a new request with its Queued discriminator and mandatory audit in the
idempotent create transaction. The harness runs worker attempts with the same
current-session authorization used by the protected export. Production
composition and scheduling remain inactive.

Current legacy routes deny enrolled durable requests, and their grant lookup is
separate. A binary built before the durable discriminator can still read the
shared request table under its existing authority. Keep the fixture database
exclusive to compatible Test hosts until disposal. A production rollout or
rollback requires an adopted isolation barrier that fences incompatible
binaries before enrollment. The additive schema alone cannot establish that
barrier.

## Verification

The focused tests cover verified receipt immutability, exact persisted artifact
binding, wrong scope/version/claim, completion versus cancellation, expiry while
waiting for a request lock, recovery after lease expiry, enclosing transaction
rollback, immutable database metadata, and completed-manifest retention through
revocation and expiry. Existing domain tests cover complete-state restoration
and malformed manifests. The PostgreSQL suite also checks fresh migration,
legacy request/grant preservation, model parity, and conservative Down behavior.

The earlier completion candidate used .NET SDK 11.0.100 and PostgreSQL 18.7 in UTC:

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
