# Project creation qualification record

Draft #3871 / #3872. Tested 3449aa17eeab8a56b448e6c49e6edf1e7d3e4dcf atop #3883 b902187d757616cf9282ae89617fdafac86e5917, based on 54dd6adb65d407fd900d12c78d61261023584f4b. Later main 143b53facacf2014bf4fbb758db37d6bbbaee1b4 changed release assurance only. No product changes.

## Replay

From the repository root on Windows with the normal build prerequisites, set POSTGRES_TEST_CONNECTION_STRING to an isolated test server with database creation rights. Use Python 3.12 without optimization.

    ./experiments/iam/replay.ps1
    python -B experiments/iam/report.py <printed-directory> <tested-commit>
    python experiments/iam/compare.py --self-test
    dotnet test tests/Coglatas.Tests --filter "FullyQualifiedName~Wpc02CCanonicalProjectCreate|FullyQualifiedName~CapabilityGrantService|FullyQualifiedName~ProjectsController|FullyQualifiedName~ProjectCreateHttp"
    dotnet test tests/Coglatas.Tests --filter FullyQualifiedName~FileSharedProjectionHttpTests
    dotnet test tests/Coglatas.Architecture.Tests

Use separate invocations in sequence. The opt-in MSBuild import extends the existing test class only during replay. The .NET runner consumes exported inputs. The Python process holds expectations and validates outputs. Input IDs are labels only. A dependency failure or unclassified rejection aborts the run. Run a normal build before using --no-build for unrelated suites. An initial concurrent copy encountered a testhost DLL lock and overriding output paths lost project references. The final serial replay passed.

## Observations

- 3 replay tests passed, including two ordered revocations. Both adapters matched 33/33 with 14 allows and 19 denials. Each case used a fresh tenant graph on one migrated database, with fixed domain time. Counts for tenant-visible projects, memberships, ProjectCreated audits and authorization outbox events agreed with effects. These checks do not detect all cross-tenant effects. The separate owner retry test checks idempotency and identity.
- A calls CanonicalProjectCreateService directly. Of its denials 11 were CapabilityDenied, three TenantMembershipRequired, three NotFound and two InvalidStateTransition. B uses IAuthorizationService with a resource handler over GetCreateOptionsAsync and executes the same command on success. All 19 denials short-circuited. B cannot supply the original HTTP mapping from its boolean result. Keep WorkspaceProjectsController responsible for signed-out, forbidden, hidden, conflict and dependency responses. Do not map all failures to 403.
- The two revocation tests await successful options, commit a synthetic slot change in another context, then check options and execute on the original scope. A single path loses authority. Owner survives removal of the additional grant. These are ordered observations at subsequent database reads. The writer bypasses grant administration to isolate persistence. There is no single proven linearization point across reads and command commit. The B handler itself was not paused. Forced tracked snapshots, mid-write barriers, cancellation, rollback, dropped invalidation, reconnect and synchronization disorder remain open.
- 88 baseline tests passed (50 grant unit, 14 controller, five contract, 19 PostgreSQL including audit regressions). Eight additional file-sharing HTTP tests passed in the explicit test host. They cover hidden recipients and large offsets, outside the Project command. 15 architecture tests passed. No skips reported. Existing activation batch tests exercised visible project IDs, suspension and archival. Project-create HTTP parity remains untested.

## Diagnostic timing only

Windows x64, Intel Core Ultra 7 155H, 22 logical processors, 14,505,033,728 bytes physical RAM. SDK 11.0.101, runtime and ASP.NET Core 11.0.1 Debug, Python 3.12.10. Local loopback PostgreSQL 18.7 from @embedded-postgres/windows-x64 18.7.0-beta.19, UTF8 C locale, 128 MB shared buffers, max connections 100, default durability. No production data. One serial pass per candidate A then B, 33 attempts each plus one foreign tenant each, no dedicated warmup, accumulating rows and shared caches. Other host activity included package installation. Stopwatch spans handler where applicable and command through result, excluding setup and independent verification. See evidence.json for raw synthetic observations and nearest-rank milliseconds.

| Path | p50 | p95 | p99 |
| --- | ---: | ---: | ---: |
| Direct | 8.55 | 33.41 | 55.57 |
| Framework | 9.44 | 29.77 | 30.71 |

One maximum supplies p99. Execution order, mixed writes and machine load preclude ranking. No throughput, CPU, process memory, query counts, synchronization delay, cold/recovery isolation, scale sweep or SLA inference. #1128 remains deferred.

