# AQ export status and cancellation receipt validation

The protected feedback UI uses a shared validator for the initial durable
check, each bounded polling step, the explicit status check preceding
download authorization, and the cancellation response. Empty completion,
a missing or mismatched export request ID, missing or unknown state, and
malformed supplied attempt counts are treated as errors before they can
change local execution state or authorize download. The server's seven
status states and omitted attempt count remain supported. Cancellation
requires the matching ID and the `cancelled` state from the server.

An invalid polling response leaves the last valid local status unchanged
and exposes the existing error message. An explicit status check clears
that error before requesting fresh status. An invalid save status response
releases the existing action-busy state without issuing a grant or
fetching content. An unconfirmed cancellation likewise releases the busy
state without reporting success, permitting an explicit retry or a fresh
status check. A valid cancellation displays the server's attempt count.
No automatic save or cancellation retry is introduced. Existing
protected-state clearing and server authorization remain in force.

The Angular matrix exercises nine invalid status receipts through each of
the status-check and save paths, seven invalid cancellation receipts, and
one cancellation reconciliation without another command (26 new cases).
It verifies the absence of premature grant/content requests and false
cancellation success, and recovery via explicit user action. The existing
successful cancellation case also verifies the returned attempt count.
Fresh hosted CI is required; no local runtime execution or production
activation is claimed.
