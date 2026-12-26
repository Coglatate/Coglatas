# Dedicated durable feedback export local storage binding

The explicit Web hosting composition binds artifact staging, verified reads
and retired-claim cleanup to one dedicated local claim-storage adapter.
It does not replace the application's general-purpose file storage service,
register an automatic worker, or activate durable export enrollment.

The local adapter snapshots the provider and root path at construction.
Coordinated writes, reads, the claim lock, retirement marker and deletion
therefore use the same configured root for the lifetime of that adapter.
The dedicated binding normalizes its absolute root, rejects a filesystem
root and duplicate unkeyed export-storage bindings, and registers one
adapter shared across DI scopes. Artifact storage remains scoped.
The isolated durable-export test runtime uses this explicit binding.

The host operator must still select and protect a dedicated directory,
ensure all compatible writers, readers and maintenance processes use
the same root, and approve the deployment topology. Registration does
not verify filesystem availability or power-loss durability. It does
not qualify distributed/shared/object storage or moving a populated
root while exports exist. Existing Linux mount and link restrictions,
claim fencing, retirement-marker persistence and verified artifact
readback remain authoritative.

Regression coverage checks mutation of the caller's provider and root
settings, isolation from an alternate directory with the same artifact
identity, retirement across restart, shared DI identity, separate
general storage registration, invalid roots and duplicate registrations.
The storage regression uses synthetic data on a Linux shared-memory
mount, not production storage. Fresh hosted CI is required.

No production startup registration, data migration, new route, source
authorization, release approval or production activation is introduced.
