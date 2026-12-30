# AQ Forms restricted pilot admission

Disposition: **RELEASE_NO_GO**. This is an operator acceptance worksheet, not
a release approval, feature enablement instruction, or a new product contract.
It supplements [basic native regression](aq-basic-release-regression.md),
[basic browser qualification](aq-basic-browser-ci.md),
[cross-Tenant browser qualification](aq-cross-tenant-browser-ci.md), and
[deployment guidance](../DEPLOYMENT.md). Use only an authorized isolated
target with synthetic, disposable data. Never publish school records,
credentials, raw response content, live entry codes, cookies or QR images.

## 1. Freeze and bind the candidate

Record these fields in the release record before collecting evidence:

| Field | Required evidence |
| --- | --- |
| Product Main, AQ reviewed head and prospective merge | Full Git SHAs, parents and source tree; reconcile any concurrent changes |
| Runtime | Exact application image digest, frontend/runtime provenance and PostgreSQL version |
| CI | Run/attempt, required checks, every named AQ native journey in the candidate manifest, 16 basic and 2 cross-Tenant browser executions, security and publication results |
| Target | Approved topology, environment, effective nonsecret configuration, migration inventory, readiness and backup identity |
| Scope | Explicitly admitted features, excluded capabilities, intended audience, operator and approval references |

Use the exact final combined candidate; earlier green checks are historical.
Do not combine different run attempts to satisfy a same-attempt gate. Missing,
skipped, failed or cancelled selected work is not a pass. The browser receipts
must bind to the reviewed head/runtime, contain the exact case/project pairs,
and confirm cleanup and image identity. Distinguish metadata inspection from
independent archive validation. A concurrent product or deployment change
invalidates the affected evidence and requires a new admission decision.

## 2. Effective configuration and scope

Inspect the deployed candidate's effective values privately, not merely
example JSON or a Compose file. Record only nonsecret values and the source
of the configuration; never upload a raw environment dump.

- `AQ:EnablePublicSurveys` (environment key `AQ__EnablePublicSurveys`) is
  explicitly consulted by `AqPublicSurveyController` for public program, survey
  read and submission routes. An absent/false value closes those routes.
  The two isolated browser Compose profiles explicitly set it true; their
  results do not establish the production setting or authorization to enable
  it. Keep public entry closed unless its own operational approval exists.
  In a disposable approved target, verify all three route families deny access
  while disabled and only the intended synthetic published data is available
  when the separately authorized candidate configuration permits it.
- Confirm Test-only fixture, synthetic attempt and repin controls are not
  active in the intended runtime. The Test-only policy is not an authorization
  to run the production service with the Test environment.
- Do not enable question-draft archival or any other optional capability merely
  to make the release test pass. Verify the actual intended configuration.
- Exclude Durable Export and public conditional branching from the basic
  regression claim. Verify actual runtime registration, feature boundaries
  and access for every excluded feature; hiding a UI control is not enough.
  Do not activate EXT01–EXT08 or change deployment settings in this worksheet.
- Verify the expected tenant, authentication and resource permissions through
  the actual target topology. Do not relax rate limits, CSRF, cookie, proxy
  trust or server-side authorization to accommodate a demonstration.

### Target configuration inspection

The checked-in Sakura Compose file (`deploy/sakura/docker-compose.yml`, service
`web`), OnPrem Compose file (`deploy/onprem/compose.yml`, service `app`), and
root Compose file (`docker-compose.yml`, service `app`) do not explicitly
forward `AQ__EnablePublicSurveys` to the application container at the audited
base. A value in the Compose project `.env` is not sufficient evidence of
container injection. Recheck these mappings on the final candidate.

The authorized target operator must use the exact deployed Compose project,
file set and service name. On an existing isolated target, the following
read-only checks may be used with that already selected Compose invocation;
they do not start, recreate or enable a service:

```sh
docker compose ps
docker compose images
docker compose exec -T <application-service> printenv ASPNETCORE_ENVIRONMENT
docker compose exec -T <application-service> printenv AQ__EnablePublicSurveys
```

Replace the placeholder with the actual service name and include the target's
approved Compose project/file arguments. Missing environment output is not
proof that the effective .NET configuration is false: JSON, mounted
configuration and other configuration providers may supply a value. Inspect
only the specific nonsecret settings and their precedence. Do not disclose
complete Compose configuration, environment dumps or credentials.

For the public activation boundary, first use a known synthetic published
entry and its matching valid submission payload in the isolated target.
When the switch is disabled, the public program GET, survey GET and a POST
with valid CSRF and idempotency headers must deny the known entry with 404
and no-store. An unknown code or an invalid request is not a positive control
for a disabled switch. Check that no response or receipt was created. With a
separately authorized enabled configuration, confirm the same entry is
available and accepts a synthetic submission. Any disable/re-enable exercise
must preserve its original committed receipt and response count. Record the
scope, effective configuration evidence, sanitized outcome and operator
approval; do not record actual entry codes or request bodies.

## 3. Basic acceptance coverage

Use `scripts/ci/aq-basic-required-tests.txt` as the authoritative native case
list. The native and browser tests provide bounded synthetic evidence, not a
claim that every combination of features, roles and environments is covered.

| Area | Existing synthetic evidence | Target check |
| --- | --- | --- |
| Workspace authoring | Draft revision, seven supported question types, publication and independent templates | Create/edit/preview/publish a synthetic ordinary linear form; reopen the exact published version |
| Event and presentation | Target rotation, confirmed roster import, independent reception/result stops | Verify intended event, target, presenter and role boundaries; do not use actual roster data |
| Public guest flow | Program/direct entry equivalence, answer submission, receipt replay/expiry | Open approved synthetic QR/link, submit once, revisit confirmation and verify no duplicate accepted response |
| Reception controls | Opening/closing/expiry and stopped results | Verify selected synthetic target changes state and a fresh client sees the intended restriction |
| Protected results | Current visibility, reconnect, presenter aggregate and scoped CSV delivery | Use separate authorized and unauthorized synthetic identities; verify counts and denial without exposing records |
| Legacy exports | Basic round trip and scoped CSV/grant controls | Download permitted synthetic export; verify headers/count and current scope |
| Tenant separation | Distinct Alpha/Beta browser profile | Verify independent tenant identities and cross-tenant denial; no shared admin session |

Record each target check as PASS, FAIL, BLOCKED or NOT_RUN, with the candidate,
observed result and evidence reference. Do not convert an unexecuted check
into a pass. Broader export format/role matrices, accessibility, numerical
capacity and extensions require their own evidence and disposition.

## 4. Physical phone and QR evidence

The existing browser profiles use Chromium and WebKit mobile viewports.
Neither proves a physical device, camera, external TLS route, or print scan.
Use an actual iOS/Safari and Android/Chrome device where available; missing
device classes remain NOT_RUN, not equivalent browser emulation.

Use a newly generated synthetic form with no personal information, on a
disposable approved target. Record device model, OS/browser version, printer
and paper size, source SHA/image digest, test time, and outcome. Capture only
redacted observations, never live codes or response content.

| ID | Exercise | Pass condition |
| --- | --- | --- |
| PHY-01 | Open the intended TLS origin on each phone | Valid certificate, correct target, no insecure redirect or host mismatch |
| PHY-02 | Scan on-screen QR with native camera | Correct authorized synthetic destination and pinned published form |
| PHY-03 | Print approved selected QR batch at intended size; scan each selected item | Printed code readable; each resolves to its corresponding target; no unintended item |
| PHY-04 | Complete form using touch and native keyboard | Required input, validation, submit and confirmation usable without clipped controls |
| PHY-05 | Reopen/replay the same synthetic submission under supported flow | Confirmation remains consistent and authorized result count does not duplicate |
| PHY-06 | Rotate or stop the synthetic target, then rescan old/new codes from fresh sessions | Old access follows its documented invalidation/reception contract; new access matches current publication; protected fields absent |
| PHY-07 | Verify result view and download with separate synthetic authorized and denied actors | Current permissions and aggregate boundaries preserved; no response leakage |

Use a separate synthetic target for destructive lifecycle checks. Remove or
quarantine all test material after the check, including any printed codes.
Do not run these checks against live school campaigns or existing responses.

## 5. Readiness, migration and recovery

- Review the exact migration inventory and deployment topology against
  [deployment guidance](../DEPLOYMENT.md). Verify the one-shot migration
  completion and `/health/ready` on the intended candidate; `/health/live`
  alone is not sufficient.
- The previous database, upload and Data Protection state must have an
  identified backup with a verified recovery path. Rehearse recovery on
  disjoint synthetic resources before admitting a target. Do not treat a
  generic synthetic logical/physical recovery success as AQ target recovery.
- Verify restored ordinary form/publication binding, accepted response counts,
  scoped authorization, protected export and existing audit consistency.
  Record before/after observations, exact recovery artifacts and cleanup.
- Define the operator's stop condition, prior compatible application image,
  restoration authority and data reconciliation plan before changing a target.
  Never assume EF downgrade is safe; a rollback may require restoring an
  approved backup rather than changing migration history. No production
  database mutation or recovery command is authorized by this document.

## 6. Admission decision

An independent operator must record the final scope, actual candidate evidence,
known exclusions, outstanding blockers and applicable school/operational
approval. Keep the consolidated PR draft and RELEASE_NO_GO until the applicable
release gates have been resolved. A restricted pilot is not broad public SaaS
approval. No CI waiver, production activation, Main merge, or approval is
created by completing this worksheet.
