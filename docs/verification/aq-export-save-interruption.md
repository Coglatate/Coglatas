# AQ feedback save interruption during revalidation

Related: #2886 (historical intermittent CSV save remains unconfirmed).

A normal feedback refresh advances the existing action generation and
revalidates the protected view. If it arrives during the explicit export
status check, grant request or content response, the old callback is
intentionally ignored. Previously this could leave an authorized prepared
export with an enabled save button but no explanation of the interrupted
attempt (or an intermediate status indicating save preparation).

Track the three save stages through the existing action owner. On view
refresh, replace the intermediate message with a localized interruption
notice. A new explicit save uses the existing current-status and grant
authorization sequence. Preserve an unconfirmed durable grant's
idempotency key, and use a fresh key after a confirmed grant. No automatic
retry, late download, change to authorization checks, or claim that the
server did not complete an interrupted command. Protected-state clearing
and a denied capability refresh discard the export and its notice.

The Angular regressions cover the three interrupted save stages, late
responses, explicit recovery, durable grant-key behavior, and loss and
restoration of detail authority. Existing protected boundary and malformed
receipt tests remain intact. This is a source-identified UI recovery gap,
not attribution of the historical target incident in #2886. Fresh CI and
browser/target evidence are still needed; no runtime execution is claimed.
