# AQ cross-Tenant browser qualification

The second PR CI matrix profile uses the existing isolated SEC-02/SEC-05
Test stack, never the single-Tenant browser-smoke shortcut. The Alpha and
Beta owners have separate current Tenant, Workspace, Project and user identities.
Both receive equivalent explicit scoped AQ authority using the normal grant API;
Beta first creates, saves, publishes and rereads a survey in its own Workspace.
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
not uploaded. No product source, authorization, schema, existing test
assertions, required check identity, live data or release policy is changed.
Physical-device and full release qualification remain outstanding.
RELEASE_NO_GO.
