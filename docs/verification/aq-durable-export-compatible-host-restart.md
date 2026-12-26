# Compatible durable export host restart regression

A dedicated disposable PostgreSQL database and one test-owned durable
storage root are shared across two sequential Kestrel Test hosts.
The first creates two durable requests, completes one, issues a grant
and records bytes from all four authenticated download formats. Its
HTTP host, ordinary file root, cookie jar and service provider are disposed.

The second host selects Legacy creation while retaining the compatible
stored-request facade and storage root. It does not register enrollment.
A different tenant and an anonymous client cannot read the old grant.
The original requester logs in again using a fresh HTTP client/session;
the persisted Ready request and its grant must serve exactly the original
stored bytes. The queued request can execute under the new live session.
An old durable creation key conflicts in Legacy mode rather than creating
another request. New Legacy creation remains available. Persisted attempt
counts, grant rows and reservations are checked. A subsequent result stop
denies all four old download formats and new grant issuance.

The optional shared root exists solely in the disposable test host helper.
The caller owns its lifetime; normal fixture cleanup and ordinary file
storage are unchanged. This is a sequential compatible-host restart test,
not a pre-discriminator binary rollback, process crash, power-loss,
distributed storage, production authority or release qualification.
No production registration, endpoint, schema or worker is changed.
Fresh hosted CI is required.
