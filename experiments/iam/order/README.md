# Pending project creation and authority changes (#3872, #3874)

Experimental only, based on eee4f56c. No production policy, dependency or CI gate.
From this directory run `python model.py`, then `python postgres.py` with
initdb, pg_ctl and psql on PATH as an unprivileged user. The latter starts
a temporary SCRAM cluster on loopback port 56143 with synthetic data only.
An intentional cancellation writes an error to stderr. Require exit zero.

## Candidate contract for owner review

| Class | Proposed decision point and recovery |
| --- | --- |
| Authority mutation | Serialize writers before changing membership, role, ownership, grant or archive state. Increment the affected scope revision and stage invalidation with the change. Roll back together. |
| Persistent project creation | Acquire the same fence, reload persisted facts, sample expiry, decide and hold through project, audit and outbox commit. Either side can win. Recompute alternate paths, never trust preflight. |
| Authorized read | Evaluate in the query snapshot before ordering and paging. Reauthorize details and downloads. A later change cannot recall bytes. |
| Async execution | Reauthorize at execution and each retry. Deduplicate committed effects by request identity. Dead-letter unresolved failures without granting access. |
| Realtime | Reauthorize before publication. After missed revisions or reconnect, clear local projections and refetch behind current server authorization. |

A PostgreSQL READ COMMITTED transaction permits changes between reads.
An EF concurrency token on the project alone misses grant updates. A shared
revision row is a possible serialization point only if **all** writers participate.
Lock first, then use a separate fresh statement, avoiding tracked EF values.
A fixed acquisition order across tenant, account and workspace rows would
be needed for cross-scope changes. Serializable isolation can abort transactions
and can order overlapping transactions differently from physical commit order.
Do not retry denial or cancellation. After an ambiguous commit resolve the
request key first. Polly cannot establish these guarantees.

Owners still need to choose the covered operations, fence granularity,
expiry instant, lock budget, stale-read tolerance and recovery audience.
The existing account generation and event-row lock documented in
docs/SECURITY_MODEL.md and docs/AI_CONTEXT.md have narrower purposes.
ProjectIde.Security's revision gate is a shadow seam, not a writer barrier.
Removing these experiments requires no data migration.

## Evidence and limits

The Python checker enumerates the linear extensions of read < fence < commit
and one independent writer, with both rollback choices. A held fence excludes
writer commit until release, except clock advancement. Its oracle checks
project, audit and outbox presence against ordering and the surviving path.
44 candidate histories passed. Removing the fence violated 11 of 56 histories.
Moving audit outside the transaction violated 10 of 44. This is finite-state
checking, not a general proof. The Forms TLC pilot uses a pinned jar digest
that differed from the retrieved artifact, so that artifact was not run.

PostgreSQL 18.7 passed both orders for seven fixtures, including seven
observed blocked writers via pg_blocking_pids, rollback with confirmed retry,
and cancellation of a blocked statement (57014). Tests use an integer clock,
one synthetic scope and three effect markers. The clock update in SQL also
takes the fence. Actual time passing under lock is covered only in the model.
No Coglatas service, EF transaction, multi-scope writer coverage, crash
durability, live delivery or latency claim follows. Numerical qualification
remains deferred under #1128. The next refinement is to pause a real command
after initial authorization and drive each persisted writer independently.
