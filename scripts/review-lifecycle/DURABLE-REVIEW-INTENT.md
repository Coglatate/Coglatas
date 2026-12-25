# Review-attention write-ahead intent

When the manual reconciliation or manual-canary apply gates allow a write, the
apply job first captures a fresh one-PR intent, uploads it as an Actions artifact,
downloads that retained artifact, and verifies the downloaded file against the
original digest. Upload or download failure stops the job before mutation. The
artifact is retained for 90 days, subject to repository and Actions retention
limits. It contains opaque PR, thread, and reviewer identifiers and label names;
it does not contain PR titles or bodies.

The intent is bound to the immutable repository ID, workflow run and attempt,
checked-out main revision, registry digest, PR identity and head, full relevant
native evidence, and complete observed labels. The writer rejects a changed
revision, registry, labels, evidence, run identity, or an intent older than
five minutes. It rechecks the state again from the adapter's pre-write callback.
At most one attention mutation is attempted per PR per job; if both attention
labels need changes, the next scheduled rotation or a manual run handles the
other one. The ordinary pre-write event is printed only after the retained
intent matches the final recheck.

The artifact records *intent*, not proof that a GitHub write happened. Abrupt
runner loss can still prevent the outcome receipt from being uploaded. For an
interrupted job, inspect the retained intent, current item state, and available
logs and outcome receipts before deciding whether to retry. This workflow does not
apply on a rerun attempt: after inspection, start a new
scheduled or manually dispatched run if recovery is appropriate. This avoids
automatically replaying a write whose previous outcome was uncertain.
This check does not prevent a new scheduled run from following an earlier
uncertain write: artifacts are per run and are not a shared per-PR journal.
The scheduled apply job is disabled even when its repository switch is enabled;
scheduled read-only observation continues. Do not re-enable unattended writes
until a durable cross-run uncertainty gate is implemented and verified. A fresh label read cannot prove that an
earlier in-flight request will not complete later.
GitHub does not
provide an atomic compare-and-swap for label writes: a concurrent change can
still occur between the last read and mutation. Uncertain postconditions stop
the job and require investigation. The existing registry ownership and
repository-variable gates remain in force; this mechanism does not authorize
activation or removal of labels.
