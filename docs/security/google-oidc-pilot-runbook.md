# Google OIDC school pilot runbook

**Status: release hold.** This is an operator review checklist, not authorization
to enable the feature. The draft product changes must not be deployed to a
school tenant until the school's authorized technical maintainer has signed off
the identity lifecycle, consent, privacy and release gates below.

## 1. Ownership and configuration

The school, rather than an individual student or contributor, must own the
Google Workspace application registration and its confidential OAuth client.
Only the school-authorized technical maintainer may approve access, manage
credentials, update the connection, or perform the activation and emergency
rollback. Keep a separately governed recovery administrator account. Do not
grant Google Cloud IAM roles to ordinary application users.

The initial host supports one configured Google connection and one canonical
public HTTPS origin. The database is already structured for tenant-specific
connections; this does not establish dynamic multi-provider host registration.

| Host configuration key | Required authority/value |
| --- | --- |
| Authentication:Google:Enabled | False (default); do not enable until all release gates pass |
| Authentication:Google:ConnectionId | Approved persisted connection UUID in the intended tenant |
| Authentication:Google:ClientId | Exact approved OAuth client ID matching the persisted connection |
| Authentication:Google:ClientSecret | Legacy protected configuration provider (mutually exclusive with file source) |
| Authentication:Google:ClientSecretFile | Absolute read-only runtime secret path; preferred for Compose; mutually exclusive with direct secret |
| Authentication:Google:PublicOrigin | Exact canonical HTTPS origin, with no path, userinfo, query or fragment |
| Realtime:EnableFederatedSessionMonitor | False (default); separate authorization and capacity qualification required before enabling |

The maintainer may use the existing protected deployment configuration provider
(including environment-variable mapping with double underscores), not a
committed configuration file containing credentials. The explicit candidate
overlays `deploy/onprem/compose.google-oidc.yml` and
`deploy/sakura/docker-compose.google-oidc.yml` mount a maintainer-owned file
only into the app/web runtime at
`/run/secrets/coglatas_google_oidc_client_secret`. No secret bytes are
interpolated into the Compose environment, build or migration service.
Ordinary deployments do not include the overlay. Do not enable initiation
until the school approves the pilot.

Set `COGLATAS_GOOGLE_OIDC_FILE_CONFIG=true` in Sakura's existing owner-only
deployment environment file to persist overlay selection across deployments.
For on-prem, explicitly include the tracked overlay alongside the base
Compose file every time the deployment is rendered or updated. Supply only
the nonsecret connection ID, client ID and public origin via
`COGLATAS_GOOGLE_OIDC_CONNECTION_ID`, `COGLATAS_GOOGLE_OIDC_CLIENT_ID` and
`COGLATAS_GOOGLE_OIDC_PUBLIC_ORIGIN`. The overlay defaults
`COGLATAS_GOOGLE_OIDC_ENABLED` to false; changing it is a separately
authorized action. The monitor remains independently disabled by default.

The host file reference is `COGLATAS_GOOGLE_OIDC_CLIENT_SECRET_FILE`. Keep the
file outside the source tree, backups/log exports and frontend build context,
in a protected directory. Local Compose file-backed secrets are bind mounts:
provision an owner-only regular file readable by the actual non-root runtime
UID (verify the deployed image UID rather than assuming it). Do not grant
world/group read access to fix a mount problem. Check read-only access from
the real container without printing file contents. The file contains exactly
the credential in UTF-8, optionally followed by one LF or CRLF, without a
BOM or additional whitespace; the loader bounds reads to 4096 bytes and
fails closed on invalid, missing, unreadable or ambiguous sources.
It resolves at startup, not on each request. A maintainer-controlled rotation
requires newly constructed hosts and the approved connection revision/rollback
procedure below. For local Compose file-backed secrets, atomically replacing
the source file does not update its bind mount inside already-running
containers: recreate the affected app/web runtime containers. A file change,
an ordinary Compose up, or a restart alone is not an accepted rotation
procedure. Disabling initiation does not read the secret or revoke existing
sessions.

Never provide both sources, put the OAuth secret in a tracked file,
command-line argument, raw rendered configuration output, database connection
row or frontend environment. Docker daemon/host administrators remain in
the trust boundary. File protection and actual deployment are separate gates.

The OAuth client uses the school-approved internal web application audience and
the exact redirect URI composed of the public origin and
/api/auth/google/callback. Request only openid, email and profile. Do not add
directory, Gmail, Drive or offline access to make this flow work. Use the
school's existing Workspace application approval process; an internal audience
does not replace administrator policy, age-based access rules or consent.

## 2. Pre-activation checklist

- [ ] Verify the final draft product commit, dependency review, architecture
  checks, security gates and ordinary product CI; record the candidate SHA.
- [ ] Verify a current encrypted database backup and recovery rehearsal.
  Apply the reviewed additive federation migrations while initiation remains
  disabled. Do not discard existing identity mappings or sessions.
- [ ] Verify the existing canonical tenant resolution, HTTPS/allowed hosts,
  trusted proxy configuration, secure cookie policy, CSRF and rate limiting.
  Preserve the deployment's protected persistent Data Protection keys across
  restart/replicas. Do not relax CSP or trust arbitrary forwarded headers.
- [ ] The authorized maintainer creates/reviews the disabled tenant connection
  with its stable UUID, exact Google issuer/client, and approved hosted-domain
  allowlist. Confirm its intended tenant; no provider claim grants membership.
- [ ] Review the initial ordinary-account-only policy and invitation creation
  authority. Existing password accounts require a separate approved account
  linking procedure; do not resolve collisions by matching email.
- [ ] Define who handles a school-account suspension or departure, and the
  local membership/session revocation procedure. Approve or revise the candidate
  one-hour absolute federated session deadline and non-sliding cookie policy
  before activation; ordinary password sessions remain eight hours.
  Native and Chromium/WebKit synthetic-provider tests have qualified local
  authority, live delivery and autonomous termination with the optional
  monitor. Provider-side suspension propagation remains unqualified.
- [ ] Review the optional monitor independently of Google sign-in. Its
  default-disabled, instance-local pilot capacity is 128 tracked connections
  per instance, including failed closing entries; a connection is not the
  same as a user. Validate expected simultaneous tabs/devices and replica
  distribution. The admission cap rejects excess federated connections;
  ordinary request and dispatch authorization remain authoritative. Approve
  realistic measured DB load and failure behavior, including the additional
  admission read for local sessions when monitoring is enabled. The
  ten-second refresh eligibility, two-second cooperative read deadline,
  sixty-second observation age and five-second abort retry interval are
  provisional parameters, not guaranteed termination SLAs.
- [ ] In the actual deployment topology, qualify shared Data Protection
  keys and cookies, canonical host/tenant routing, cross-replica operation,
  restart/failover and Realtime delivery. Synthetic same-runner tests with
  independent OS processes and shared test keys qualified persisted local
  session revocation, restart and abrupt worker loss with surviving and
  replacement-node admission; they do not qualify production key storage,
  actual VM/edge routing, backplane delivery or provider-side behavior.
- [ ] Review application, reverse-proxy, CDN and observability logging. Redact
  authorization codes, state, invite tokens, cookies, credentials and identity
  payloads. The application redaction tests do not qualify external log sinks.
  The bundled Sakura Caddy candidate routes Google OIDC paths to a private
  error logger that removes the request object (URI and headers). Independently
  qualify the rendered proxy and its failure logs before pilot enablement.
  Operator-provided proxies, tunnel/CDN services and downstream log collectors
  require separate verification.

## 3. Controlled test-tenant qualification

Use a separately authorized school test tenant and non-production managed
test accounts; never actual student identity data, production credentials or
unapproved external accounts. The maintainer controls test enablement.

Record only sanitized results: candidate SHA, test name, browser family,
expected/observed outcome, HTTP status and pass/fail; no secrets, raw URLs with
state/code, or token/identity values.

- [ ] Check that Google actions are absent when initiation is disabled and the
  ordinary password login/invite flow remains available.
- [ ] Check tenant eligibility and the fixed callback against the approved
  public HTTPS origin, including the deployment's reverse proxy.
- [ ] In Chromium and WebKit, verify invitation-backed Google sign-in creates
  one canonical account without a local credential, consumes the invitation,
  and establishes the canonical app cookie with the intended membership.
- [ ] Verify returning sign-in resolves the same internal account and cannot
  grant extra roles; existing-email collisions fail closed.
- [ ] Verify denied/unapproved accounts and domains, invalid invitations,
  expired challenges, canceled consent and stale connection configuration
  produce generic failure without partial user or membership creation.
- [ ] Verify app logout, cookie expiry, local offboarding and connection
  revision changes invalidate the relevant sessions; reactivation cannot
  resurrect an invalidated session.
- [ ] Verify the credential-free local account is never accepted by the
  password login/change/invite paths.
- [ ] If monitor activation is separately approved for the test tenant,
  verify autonomous idle-socket expiry, individual session revocation and
  shared connection revision invalidation, preserving valid sibling sessions.
  Check physical termination, registry cleanup, authenticated HTTP status
  and stale event denial. Measure behavior under the approved pilot load;
  synthetic capacity tests do not establish a production throughput SLA.
- [ ] Verify real Google Workspace suspension/deprovisioning behavior and
  document the measured provider-side propagation and local emergency action.
  Synthetic-provider qualification is not evidence for this behavior.

## 4. Emergency stop and rollback

The authorized maintainer disables the affected persisted connection (or
performs an approved revision rotation) first, then disables host initiation
and rolls the configuration out. Connection revision changes invalidate
previous challenges and bound sessions. Disabling only host initiation is
not an immediate revocation of already issued database sessions.

Use the existing authorized local account/membership/session revocation
procedure for individual departures or suspension. Do not delete external
identity ownership records, reassign provider subjects or use email matches
as a recovery mechanism. Keep password-bearing accounts and the governed
recovery administrator available. Verify old sessions are denied and check
ordinary login, tenant boundaries and audit events after the stop.

Disabling the optional monitor does not restore revoked sessions or bypass
request, subscription or delivery authorization. A non-throwing transport
abort request is not by itself evidence of physical closure. If termination
cannot be confirmed, keep the connection disabled and follow the approved
operator incident/recovery procedure; do not re-enable the connection to
recover capacity. Confirm the monitoring state and health on all replicas.

Leave additive database migrations in place during a safe feature rollback.
A failed multi-migration downgrade can leave later migrations already removed even
when a retained-data guard rejects an earlier step. Do not serve traffic against
that partially downgraded schema using the current application binary. Keep the
service stopped, inspect the migration history and data-preservation evidence,
and use an explicitly approved recovery or forward-migration plan before
restarting. Never bypass a populated-schema downgrade guard.
The populated-schema down migration is deliberately blocked; destructive
migration reversal, account-link correction or recovery from a backup
requires a separately authorized recovery plan.

## 5. Client secret rotation (separate operator authorization)

Secret rotation is not a connection migration. Preserve the approved issuer,
client ID, connection UUID, external account ownership and public origin. Any
change to those bindings requires separate review. Do not perform a live
rotation until the authorized maintainer approves the maintenance window,
provider change, recovery owner and rollback procedure.

1. Disable the affected persisted connection through the approved operator
   procedure and verify revision invalidation, denied new sign-ins, and
   revoked previous federated sessions. Keep the governed recovery administrator
   and ordinary local login available. A provider secret change by itself is
   not a local session revocation mechanism.
2. Have the school-authorized maintainer provision the replacement credential.
   Stage a new owner-only regular file outside the source tree, with the
   verified runtime UID and exact UTF-8 credential format, in the same
   protected directory as the configured source. Replace the source atomically.
   Never put the credential in an argument, terminal output, deployment
   receipt, or tracked file. Do not relax file permissions.
3. Verify the same deployment project, protected environment file, approved
   edge mode, runtime image, and explicit OIDC overlay. Recreate each affected
   runtime container (`app` on-prem, `web` on Sakura) using the reviewed Compose
   project and files. For an existing reviewed image and unchanged dependencies,
   the scoped Compose operation is `up -d --no-deps --no-build --force-recreate
   <runtime-service>` after the existing project/file/environment prefix.
   This is not a command to execute against an unverified project. The ordinary
   Sakura deploy script does not explicitly force recreation; do not assume a
   credential-file replacement changes its build or Compose service definition.
   Do not recreate the database, remove volumes or change the edge topology
   merely to rotate the secret.
4. Confirm all affected runtime instances are newly constructed, have the
   expected protected read-only mount, and pass ordinary local readiness and
   recovery-account checks. The disabled initiation path intentionally does
   not load the credential; it cannot prove token redemption. With separate
   authorization, stage enabled host configuration while the persisted
   connection remains disabled, and verify all replacement hosts before
   approving connection activation in the designated test tenant.
5. Qualify a fresh returning-account authorization in that approved test
   environment, confirm the same canonical account and a new revision-bound
   session, verify old sessions remain rejected, and review sanitized failure
   diagnostics and ordinary login. Keep the connection disabled if any gate
   fails. Do not restore an invalidated provider secret or old session revision
   as a rollback shortcut.

Synthetic exact-image Compose verification on the three supported layouts
(On-prem, Sakura/Caddy and Sakura/TryCloudflare) observed that live mounts
retained the old bytes after atomic replacement and independently created
runtime mounts read the new bytes, with the same non-root and read-only
constraints. This proves the file-mount boundary only; it does not qualify
the actual product image, a production service recreation, Google's
credential rotation/overlap policy, or a school rollout. Retain the
synthetic HTTPS/PostgreSQL rotation regression and actual maintainer-approved
operational qualification as separate release evidence.

## 6. Data Protection certificate wrapping (optional candidate)

The existing filesystem persistence behavior is unchanged unless an operator
explicitly selects certificate wrapping. This feature is independent of OIDC
initiation and protects the entire host Data Protection key ring, including
ordinary account cookies and antiforgery state. It is not a Google credential
rotation mechanism. Do not enable it without a separately approved maintenance,
backup, recovery and migration procedure.

The candidate supports the following host configuration keys. There is no
implicit certificate selection, private-key generation, or credential upload.

| Configuration | Meaning |
| --- | --- |
| DataProtection:KeyEncryption:Mode | Absent or None preserves legacy behavior; Certificate selects wrapping |
| DataProtection:KeysPath | Absolute key-ring directory in Certificate mode |
| DataProtection:KeyEncryption:Current:PfxFile | Absolute path to one RSA private-key PKCS#12 certificate |
| DataProtection:KeyEncryption:Current:PasswordFile | Separate absolute protected UTF-8 password file |
| DataProtection:KeyEncryption:Previous:0:PfxFile | Optional previous decryption certificate |
| DataProtection:KeyEncryption:Previous:0:PasswordFile | Separate previous-certificate password file |

Previous entries use contiguous indices 0 through 3 (at most four). The
current certificate must be valid and have an RSA private key of at least
2048 bits, with key encipherment permitted if the key-usage extension exists.
An expired previous certificate may still be required for decryption.
Only a single certificate is accepted per PFX, not a certificate-chain bundle.
The PFX and password file references must be outside the key-ring directory;
do not place them in key-ring backups, the source tree or build context. The
supported Linux runtime requires owner-only files with no group/other access;
Windows ACLs and directory ownership are a separate operator control.
The password file permits one terminal LF or CRLF; its remaining content is
used exactly. File contents are bounded and are not included in startup errors.

Certificate mode refuses an existing plaintext or unclassified key document
rather than silently creating a mixed ring. It also checks that existing
non-revoked keys can be materialized using the configured certificate set.
It does not edit, delete, replace or re-encrypt any existing key. A fresh
encrypted-only ring, or a separately authorized migration, is required for
a legacy plaintext ring; changing the ring can invalidate existing cookies
and other protected application data. Assess that impact before approving it.
Keep the existing application discriminator, origin and tenant boundaries.
Do not share a ring across unrelated applications or environments.

For a qualified encrypted ring, coordinate certificate deployment across all
replicas. All writers must use the same approved mode and current wrapping
certificate and retain the prior decryption certificates required by live
keys. Configure and verify the new reader set before a coordinated cutover.
Automatic key generation remains the framework's responsibility; changing
the certificate does not immediately generate a new key or change old
descriptors. Do not use mixed legacy and certificate-mode writers or delete
a key to make startup succeed. A missing prior certificate is a recovery
blocker, not a reason to silently generate an unrelated replacement ring.

The current proposal uses software-held certificates and separate protected
files, not a hardware-backed key service. It does not prove encrypted
storage for certificate files themselves, actual host/volume encryption,
backup protection, cross-VM key distribution, operator recovery, or key
rotation under production load. A deployment-managed encrypted volume or
approved external key service may instead be selected by the maintainer.
### Optional Compose certificate references

The reference-only helper `deploy/common/data-protection-compose.py` renders
an operator-selected Compose fragment for `app` (On-prem) or `web` (Sakura).
The manifest is a separate owner-only JSON file outside the source worktree.
It contains absolute file references, never certificate bytes or passwords:

```json
{
  "schemaVersion": 1,
  "current": {
    "pfxFile": "/protected/coglatas/current.pfx",
    "passwordFile": "/protected/coglatas/current.credential"
  },
  "previous": []
}
```

These are illustrative paths, not credentials or a production deployment.
For rotation, `previous` may contain zero to four objects with the same two
fields, in decryption-certificate order. Each source file must be distinct,
regular, nonempty, non-symlinked, outside the worktree, and have mode 0400 or
0600. Files with additional hard links, interpolation characters, oversized
contents (as measured by file metadata), or duplicate/unknown manifest keys
are rejected. Each file must be owned/readable by the verified runtime UID;
the helper checks metadata, not actual container readability or certificate
validity. Keep all parent directories under the maintainer's exclusive
control. The application independently checks its mounted credentials and
existing key ring at startup. Never pass certificate/password contents as
environment variables, arguments, Compose build secrets, or diagnostic output.

For Sakura, set `COGLATAS_DP_CERTIFICATE_MANIFEST` to the absolute manifest
path in the existing owner-only deployment environment file, only after
explicit operator approval. The deployment entrypoint ignores an ambient
process value for this selector, adds the generated private temporary overlay,
and validates the final rendered configuration before any build or start.
A missing/blank selector retains the existing deployment. For On-prem the
maintainer may generate the same fragment with `--service app`,
`--source-root` set to the verified source worktree and `--manifest` set to
the approved external manifest. Save its stdout to an owner-only temporary
file, append it to the reviewed Compose project/file prefix, render to a
private temporary JSON file and invoke the helper with the same arguments and
`--rendered` pointing to that render. Do not publish rendered configuration.
Remove private temporary files on exit. The helper validates that the selected
runtime alone receives the exact certificate files and configuration, with no
certificate build secrets or mounts in other services.

The manifest selects key wrapping independently of the Google OIDC overlay;
it does not enable Google initiation. Changing a source file or a manifest
does not guarantee runtime recreation. Use the separately approved coordinated
replacement procedure, preserve the key-ring and database volumes, verify the
new reader set, and do not remove old decryption certificates while any
non-revoked key requires them. Do not select or remove certificate mode on a
live ring as a rollback shortcut. An absent manifest preserves legacy behavior,
but a previously encrypted ring still requires its approved decryption
configuration. A successful configuration-only validation does not approve
migration, the actual host/volume, or provider activation.

## 7. Release record

Record the exact qualified candidate, approved test environment, maintainer
authorization, lifecycle/reauthentication policy, backup/recovery evidence,
ordinary CI result, independent security and browser evidence, and rollback
owner. Any open mandatory item keeps the pilot on release hold.
