# AQ cross-Tenant browser qualification

The second PR CI matrix profile uses the existing isolated SEC-02/SEC-05
Test stack, never the single-Tenant browser-smoke shortcut. The Alpha and
Beta owners have separate current Tenant, Workspace, Project and user identities.
Both receive equivalent explicit scoped AQ authority using the normal grant API;
Beta first creates, saves, publishes and rereads a survey in its own Workspace.
The fixture waits for its authorization change messages to settle before opening
the first authoring page. The isolated SEC-02 browser overlay explicitly enables
the existing authenticated Test-only outbox probe, which returns only settlement
state for the synthetic actor's current Tenant.
If authorization changes during draft editing, the catalogue clears the editor.
The same actor in the same Tenant and Workspace can reopen the draft after a
fresh catalogue response still contains it. The browser case verifies a newer
canonical draft revision and its saved contents when that recovery occurs.
The cross-Tenant authoring test then exercises Alpha
Workspace/Event authoring, Beta's 404 edit and publish denials, and Alpha's
successful publication and target authoring. Alpha explicitly assigns and removes
the presenter through the participant editor and checks both versioned receipts.
The fixed case runs once in each mobile-viewport browser project, separately
from the basic acceptance profile.
The receipt cannot substitute single-Tenant cases for the two required cases.

The two profiles use independent Compose projects, credentials, migration
databases and receipt names. Runtime source/image continuity, no retries,
all exact case checks and cleanup remain required; raw private reports are
not uploaded. Failure receipts can include a bounded HTTP status for the first
Workspace draft creation. Required checks and the release policy remain in effect.
Physical-device and full release qualification remain outstanding.
RELEASE_NO_GO.
