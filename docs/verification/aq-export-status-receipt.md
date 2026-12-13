# AQ export status receipt validation

The protected feedback UI uses the same status receipt reader for the
initial durable check, each bounded polling step, and the explicit
status check preceding download authorization. Empty completion, missing
or unknown state, and malformed supplied attempt counts are treated as
errors before they can affect the displayed execution state or issue a
download grant. The existing seven server states and omitted attempt
count remain supported.

An invalid durable polling response leaves the last valid local status
unchanged and exposes the existing error message. An explicit status
check clears that error before requesting fresh status. An invalid save
status response releases the existing action-busy state without issuing
a grant or fetching content. The next save is explicit. Existing
protected-state clearing and server-side authorization remain in force.

The Angular regression matrix exercises seven malformed or empty
receipts through both the durable status-check and save paths. It checks
that no grant or content request occurs before successful verification,
that manual recovery remains available, and that a successful retry
restores the normal flow. Fresh hosted CI is required; no local test
execution or production activation is claimed.
