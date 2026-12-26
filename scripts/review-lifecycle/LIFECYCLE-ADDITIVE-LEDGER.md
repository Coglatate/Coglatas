# Additive lifecycle intent ledger

`AdditiveLedger` is an inactive SQLite implementation of the additive
executor's prepare, complete and uncertain callbacks. A single database
serializes unresolved intents per PR. A prepare commit persists the exact
intent before returning its digest-bound acknowledgment; completion records
the observed labels and their digest in the same transaction as the completed
state. A completed record stays fenced because it does not establish
authenticated ownership. Failures after prepare stay held or uncertain across restart. Identical
intents are never silently replayed. The ledger neither retries nor resolves an
uncertain write. An instance resolves its database path when opened. Its subsequent
operations require that file to exist and cannot create a replacement.

This module has no workflow, CLI, deployment or production caller. Before any
use a host must validate the database schema and integrity, protect its file
and backups, verify durable SQLite filesystem semantics, and establish that all
writers use the same canonical database and exclusion domain. These assumptions
are not established by this module. The host must also fence admission before
*every* executor call, including read-only/unchanged paths; `has_unresolved` is
only an observation and is not an atomic admission operation. It must provide
reviewed pause/recovery/retention behavior and keep a stopped writer's held
record fenced until an independent recovery decision.

The recorded completion is an observation supplied by the caller. It is not
authenticated adoption, evidence that external writers were absent, or
authority to remove a label. GitHub state and writes are not atomic. Existing
manual labels must not be adopted from these records, and no transition or
removal may treat them as ownership proof without a separately reviewed trust
and exclusivity mechanism.
