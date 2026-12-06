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

The offline checks exercise loopback input rejection, receipt and summary shapes, all 12,000 virtual-clock slots, cookie/CSRF bootstrap and network-free defaults. A separate functional smoke against a precompiled local ASP.NET host and disposable PostgreSQL produced two minimal receipts and summary counts of one and two.

## Bounded queue diagnostics

Use a fresh fixture and a separate quiet interval. Keep the runtime, database and connection pool settings identical when changing one observation input. The opt-in diagnostic limits offers to 1,200 submissions and 240 summaries at the same request rates. It reports two-second aggregate pacing, executor dispatch, time to first headers, completion and outcome buckets. The default only prints the offline plan.

```sh
python aq-diagnostic.py --run-bounded-exclusive --product-sha "$aq_product_sha" \
  --product-tree "$aq_product_tree" > "$aq_client_receipt"
```

The optional package-free `hook/AqDiagnosticHook.csproj` can collect bounded AQ admission, ASP.NET and Npgsql measurements from the verified local Web binary. Build the hook separately with the repository SDK. Set `DOTNET_STARTUP_HOOKS` to the built hook assembly and `AQ_DIAGNOSTIC_HOST_METRICS` to a new output path on the disposable Product process. The hook requires the synthetic fixture marker and one explicit literal loopback ASP.NET binding. It emits allowlisted aggregates and does not write raw requests, traces, pool names or tags. Standard runs use the verified host with the hook unset.

To opt in to the PostgreSQL observer, also pass `--psql "$aq_psql" --postgres-database "$aq_synthetic_db" --postgres-port "$aq_pg_port" --postgres-output "$aq_postgres_receipt"`. The database name must match `coglatas_aq_diagnostic_<32 lowercase hex digits>`. Use disposable libpq credentials from local configuration. The collector uses one read-only loopback connection, a bounded statement timeout and aggregates scoped to the named synthetic database. It consumes one PostgreSQL client slot. Omit all four options for an observer-free comparison. Keep Product and PostgreSQL configuration unchanged between those comparisons.

Keep separate client, server and PostgreSQL receipts and date-stamped phase boundaries. Sample cgroup CPU and throttling outside the driver using your local environment's tools, and record overlapping work. Timing buckets include failed requests. A 500 can be fast while the workload fails. Npgsql pool use and pending acquisitions, PostgreSQL sampled lock waiters and transaction age, and client dispatch time describe different stages. Report absent instruments and observer overhead. Summaries and campaign/target counters verify API reconciliation only.

On one verified historical build, the bounded arm with the observer recorded SQLSTATE `53300` and HTTP 500 responses, with 100 used Npgsql connections, 99 observed Product backends, and the observer holding a connection. Its independent observer-free repeat recorded no HTTP 500 or socket timeout. Both missed the provisional performance gates. This identifies sensitivity at the fixture's connection limit. It does not qualify a treatment or establish what caused variance in the full controls.

### Optional EF admission phase timing

Set `AQ_DIAGNOSTIC_EF_PHASES=1` on the already guarded disposable Web host to enable EF relational phase aggregation in the hook. Leave it unset for a normal control or use the identical setting in each matched phase-timing arm. This records the duration of connection-open operations, which may include waiting for the pool and physically opening a connection. It also records durations of known AQ authority, campaign, target and receipt-lock commands, approximate transaction occupation and time from recognized campaign/target locking-command completion to transaction end. Known commands after the authority check use fixed receipt, schema, persistence or other phase names. SQL, parameter values, transaction identifiers, route values and connection strings never enter receipts. The hook uses a capped in-process table to correlate observed transaction start and end.

These are provider-observed timings. A lock command includes server execution and transport as well as any wait. Held-until-end samples begin when the locking command returns and end when EF observes completion, so they approximate lock hold duration. They do not directly expose PostgreSQL wait events or pinpoint a particular session's blocker. Locks can be held for longer than the observation shows. Summary reads and other database access contribute to aggregate connection-open metrics. If a build or provider does not emit a required phase, record it as unavailable and do not treat missing histograms as zero. The original-rate matched baseline still requires a dedicated or equivalently pinned quiet resource.

Run `python verify-phase-receipt.py` for the offline aggregate shape and label contract. After a separate, disposable two-write smoke, pass `--two-write-smoke-receipt "$aq_host_receipt"` to verify that the receipt contains the expected two lock/read/write/commit phase samples and only allowlisted aggregate fields. The test does not print unsupported fields or their values, and its default invocation opens no connection.
