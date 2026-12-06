# AQ synthetic loopback comparison

This local runner prepares 100 presentations and drives the documented public submission and authorized presentation-summary APIs. It uses the existing disposable QR fixture's tenant, operator, workspace, project and empty Event. Each presentation receives an uncapped target in one campaign and an immutable publication containing four fixed question types. Compare each treatment independently against the same control.

## Setup

- Use an exclusive synthetic environment. Start each arm with a fresh database migrated by that arm's exact Release build. Use the same .NET, PostgreSQL, schema setup, pool settings, data protection configuration, AQ flags, deadlines and telemetry at every arm.
- Start Product Web on an explicit literal `http://127.0.0.1:<port>` listener with its public AQ surface enabled for the synthetic environment. Create the synthetic tenant `qr-browser-fixture` and active account `aq-qr-operator@example.test`. Give the actor active tenant Owner membership, active Workspace Owner membership and Project Owner membership in the associated active Project. Grant the actor workspace-scoped `survey.manage`, `survey.questions.edit`, `feedback.read.managed` and `feedback.moderate` as in the QR fixture. Create an empty, published Event under that Project, with a start in the past and an end at least 45 minutes after setup. Use the application's migrated schema and seed its plans. The runner creates the Event feedback settings, survey form, campaign, presentations and targets itself.
- Supply `COGLATAS_AQ_SYNTHETIC_ORIGIN`, `COGLATAS_AQ_SYNTHETIC_TENANT_SLUG`, `COGLATAS_AQ_SYNTHETIC_EMAIL`, `COGLATAS_AQ_SYNTHETIC_PASSWORD`, `COGLATAS_AQ_EVENT_ID` and `COGLATAS_AQ_EVENT_PROJECT_ID` in the execution environment. Generate a disposable fixture password privately. The runner reads the password from the environment and omits it, actor cookies, CSRF values and entry codes from output.
- Set `AQ_MEASUREMENT_FIXTURE=fresh-exclusive-synthetic-loopback` only in the dedicated environment. Supply exact build SHA and source tree. The runner checks declared identity and shape and cannot verify the binary provenance from HTTP alone. Record the actual build and environment before starting each run.

```sh
python aq-loopback.py
python verify-contracts.py
python aq-loopback.py --arm control --product-sha "$aq_product_sha" \
  --product-tree "$aq_product_tree" --execute-exclusive-fixture > control.ndjson
```

The first two commands use no network. On a separate fresh fixture, replace `--execute-exclusive-fixture` with `--functional-smoke-exclusive` for one presentation, two sequential submissions and two summary readbacks. The smoke also reads the initial empty summary during setup. It uses the same identity and SHA guards and records no timing. Use a fresh fixture again for any timed run. Execution warms public schemas and checks each authorized summary is empty before timing starts. It then offers 10,000 submission attempts at up to 20/s and 2,000 summaries at up to 4/s. It uses 20 anonymous CSRF sessions from one local peer and one synthetic authorized operator for summary reads. It caps outstanding requests at 128 and uses a 30-second socket timeout. Each request opens a loopback HTTP connection. It records all response classes and missed client offers without retrying timed-out writes or catching up with bursts.

## Evidence

Compare repeated control arms before comparing a treatment. Use both orders and fresh warmed fixtures. Retain build SHAs, tree hashes, outcome histograms, p95/p99, host logs, database metrics and matching configuration for each run. Check the reason for baseline variance before comparing results.

The runner verifies API-returned summaries and campaign and target counters against acknowledged receipts and rejects duplicate receipt IDs. Database-row, receipt, audit and invalidation reconciliation requires independent synthetic PostgreSQL verification. Record PostgreSQL lock waits, transaction duration, connection pool occupation and the bounded AQ admission meter with the same observer settings for every arm. Investigate unexpected HTTP 500 or deadline outcomes using those local records. This is loopback diagnostic evidence. Shared-network, failure/recovery and school SLO qualification require their own evidence.

No measurement has been run on the shared workspace. The offline checks cover loopback input rejection, successful and invalid receipt shapes, summary consistency, all 12,000 virtual-clock slots, the cookie/CSRF handshake format and the network-free default. A separate functional smoke against a precompiled local ASP.NET host and a disposable PostgreSQL database produced two minimal receipts and summary counts of one and two. Its capture contains no timing and does not establish exact binary provenance.
