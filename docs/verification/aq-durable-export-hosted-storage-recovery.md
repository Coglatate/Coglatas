# Hosted durable-export dedicated storage recovery

This feature qualification uses the exact dedicated storage DI binding and
the opt-in maintenance hosting composition introduced by #2791, with a
migrated disposable PostgreSQL database, synthetic requester authority and
a dedicated Linux shared-memory directory.

The scenario stages twelve reserved artifacts for three export requests.
One completed export reaches its persisted expiry; a second completed
export and a live building claim remain eligible for their own subsequent
authorized operations. The hosted worker must expire the first checkpoint
and remove only its retired claim's bytes. A new worker and storage adapter
using the same database and root must safely replay the cleanup and prevent
the retired claim from writing again. The DI-resolved artifact storage
must still verify the four artifacts of the live ready export.

The regression checks the exact synthetic authority acquisitions, persisted
execution versions and claim identities, all twelve reservation rows, and
absence of both kinds of delivery grant. It waits for owned page-scope
disposal and stops each worker; the assertions concern committed database
and storage effects, not a durable worker cursor or exactly-once metrics.

This is an additional composed feature regression, not production acceptance.
The fixture does not qualify actual production storage, power-loss durability,
distributed storage, unattended source access or the production maintenance
authority policy. No production startup, route, schema, enrollment or release
decision changes. Fresh hosted CI is required.
