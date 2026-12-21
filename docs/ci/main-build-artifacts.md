# Main build artifact fan-out

## Purpose

Main-branch CI parallelizes the independent .NET and frontend producer graphs and must not rebuild the same production application independently in
backend tests, frontend tests, security validation, Qodana, Performance, real-backend E2E, or image-SBOM workflows.

`.github/workflows/main-build-artifacts.yml` is the trusted main-only `Main CI`
artifact hub. It runs on every `push` to `main` and uses the protected
`syncfusion-licensed-build` environment.

## Scheduling policy

Main CI does not use workflow-level concurrency. A previous long-running Qodana,
Performance, or acceptance consumer must never prevent the next trusted main
revision from creating its build jobs.

Concurrency is scoped to the producer/assembler jobs instead. A newer main push
may cancel an older in-flight .NET producer, frontend producer, runtime assembler,
or Qodana Cloud job for the same ref, while unrelated downstream work does not
block the next build from starting.

## Independent validation lanes

Backend and security runtime validation start after the exact-SHA `.NET` producer; frontend validation starts after the frontend producer. Neither waits for the combined runtime assembler. The Main Source Security reusable workflow runs fresh NuGet vulnerability, Trivy repository filesystem and Gitleaks full-history scans independently of the live runtime security lane. Both security lanes must succeed for `security-scan` and release admission. The combined runtime remains required by release admission and image/browser/functional consumers. Specification-contract and Qodana are advisory rather than release-admission dependencies.

PR CI routes the fast Functional matrix by narrowly owned Files, Messaging, and Projects feature paths; core and authorization-negative domains are always retained for these scoped changes. Unknown, shared, mixed-unclassified, and Merge Queue changes retain all four domains. Existing required contexts stay unfiltered. Merge Queue always executes full Functional coverage.

## AQ and .NET test scheduling

Direct AQ-owned PR changes invoke the separate `aq-browser-validation.yml`
reusable workflow. Event/feedback component styling, templates and tests select
Basic; narrowly scoped workspace/design UI styling, templates and tests select
Basic and Workspace Survey. Other direct AQ source or mixed changes select all
three profiles. Shared-runtime-only changes defer AQ browser work to Merge Queue;
unknown diffs and Merge Queue always run all profiles. The aggregate
`functional-fast` gate rejects a missing or failed selected child.

Main starts Backend and Architecture test assemblies concurrently on the same
trusted runner after migration/model verification. They use separate TRX/coverage
directories and both must succeed. Keeping the two raw results local preserves
the existing candidate-bound SEC-ARCH observations, combined coverage and
sanitized Advisory publication without adding raw TRX artifacts.

Main starts queue qualification alongside the producers, requiring the queue preflight job and every mandatory gate. Only verified queue source tests are reused; Main backend and frontend statuses cannot pass without this same-run qualification. Main retains fresh runtime and source-security scans, and Azure rechecks provenance at admission.

The Azure admission gate prefers exact queue SHA evidence. For an alternate
single-parent squash commit it requires the identical tree and parent, the one
authoritative merged PR, the exact protected queue branch for that PR and parent,
and all required jobs from the successful pre-merge runs. It rejects ambiguous,
post-merge, failed, foreign, or multi-parent candidates rather than accepting
tree equivalence alone.

## Build graph

```text
push main
  |
  +-- Main CI
      |
      +-- Main .NET producer -------------------+
      |   +-- dotnet restore (parallel)
      |   +-- dotnet build Release -m (parallel project graph)
      |   +-- package bin/Release + obj
      |   +-- dotnet publish --no-build
      |   +-- OpenAPI from prebuilt assembly
      |                                        |
      +-- Main Frontend producer ---------------+
      |   +-- Angular production dist
      |   +-- Storybook static output
      |   +--> Browser engine compatibility (Chromium/Firefox/WebKit)
      |   +--> Mobile compatibility (Chromium/WebKit/320px)
      |   +-- npm ci frontend
      |   +-- licensed Angular production build
      |   +-- Storybook build
      |                                        |
      +-- Main runtime artifact assembler <-----+
          +-- verify exact-SHA producer outputs
          +-- assemble production runtime image once
          +-- publish runtime image and producer SHA stamps only
      |
      +--> Main Test (from .NET producer, independent of runtime assembler)
      |     +-- restore .NET bin/obj
      |     +-- EF migration/model validation --no-build
      |     +-- full backend + architecture tests --no-build
      |     +-- coverage
      |
      +--> Main Frontend (from frontend producer, independent of runtime assembler)
      |     +-- restore production dist + Storybook
      |     +-- license checks (full source unit + architecture in Merge Queue)
      |     +-- Playwright reuses redistributed dist
      |
      +--> Main Security (from .NET producer)
      |     +-- restore .NET bin/obj + authoritative OpenAPI
      |     +-- dependency / Compose / contract checks
      |     +-- assemble SDK security image from prebuilt bin/obj
      |     +-- SEC-03/04/05/06 + AUD-02 runtime lanes
      |
      +--> Main Source Security (from .NET producer)
      |     +-- fresh NuGet vulnerability scan + Trivy + Gitleaks full history
      |
      +--> Qodana Community
      |     +-- restore .NET bin/obj
      |     +-- NuGet restore for runner/container-local packages
      |     +-- skip Qodana bootstrap compilation
      |
      +--> Qodana Cloud
      |     +-- restore the same .NET bin/obj
      |     +-- NuGet restore for runner/container-local packages
      |     +-- skip Qodana bootstrap compilation
      |
      +--> Performance environment
      |     +-- docker load runtime image
      |     +-- restore .NET bin/obj
      |     +-- EF restore + --no-build migration
      |     +-- no app-image rebuild
      |
      +--> Licensed Real Backend Acceptance
      |     +-- docker load runtime image
      |     +-- restore .NET bin/obj
      |     +-- EF restore + --no-build migration
      |     +-- no app-image rebuild
      |     +-- Playwright uses the pinned upstream image directly
      |
      +--> SBOM Image Security
            +-- docker load the same runtime image
            +-- tag the immutable loaded image for the SBOM run
            +-- scan without rebuilding the production image
```

### Artifact distribution (P0)

The Main producer publishes independent ZIP-compressed `main-dotnet-build`
(Release bin/obj and SHA), `main-backend-publish` (temporary publish input and
SHA), `main-openapi` (OpenAPI and SHA) and `main-frontend-build` (dist and
Storybook with SHA). The assembler only downloads publish and frontend inputs.
`main-build-artifacts` retains its stable runtime name for deployment and
cross-run admission, but contains only the gzip-compressed runtime image,
image identity and producer stamps. Already-compressed runtime images use
compression level 0; Main raw TARs use ZIP compression level 6. Runtime images
are compressed with gzip level 6. The PR
`dotnet-release-build` producer retains compression level 0 because the
independent SEC-ARCH `pr-dotnet-release-v1` profile requires ZIP_STORED
members. This is a compatibility requirement, not a relaxed verifier. The reusable
Release, frontend, OpenAPI and runtime outputs are retained for seven days;
the intermediate backend publish input is retained for one day.

The Main and PR .NET producers also publish `main-dotnet-migration` and
`pr-dotnet-migration`, respectively, from the same compiled source graph.
These contain only `src/**/bin/Release`, `src/**/obj` and exact source stamps,
not test or tool projects. Runtime artifacts contain the image and explicit
`source-projects-v1` scope marker, never a second copy of the full Release TAR.
The PR assembler uses the same source-project archive for `publish --no-build`.
Migration consumers fetch the matching same-run source-project archive and
verify both scope and SHA before loading the image. Legacy combined artifacts
and earlier split layouts without the scope marker remain readable.

Backend tests and Qodana consume only Release outputs; frontend tests only
frontend outputs; security consumes Release and OpenAPI. Runtime lanes that
run EF migrations with `--no-build` download the smaller source-project outputs
from the same run. SBOM and Azure CD consume the runtime image only. Full
Release artifacts remain unchanged in membership for tests, Qodana and SEC-ARCH.

All redistributed artifacts contain or inherit an exact source-SHA stamp.
`scripts/ci/restore-main-build-artifacts.sh` rejects mismatched runtime,
independent .NET source or inner .NET artifact SHAs before loading an image.
The SBOM-only mode validates the producer stamp and never claims the Release
binaries have been restored. No compilation scope, RID, package graph, quality
gate or protected environment is changed. Per-project output sizes are printed
by both producers to support the next native-asset optimization, without
changing any acceptance thresholds.

## Manual and release fallbacks

The reusable Performance and real-backend workflows retain their existing
manual/integration execution paths. When they are not called by the main artifact
hub, they fall back to their ordinary local build behavior.

SBOM Image Security retains local image construction for manual and release
execution. Only the main-branch reusable path consumes the redistributed runtime
image.

## Deliberate exclusions

### OS portability

OS portability continues to restore and build independently on Linux, Windows,
and macOS. The ability to build successfully on each OS is the evidence being
tested, so substituting a Linux-produced build artifact would invalidate the
test.

### Qodana

Main-push Qodana Community and Qodana Cloud are consumers of the trusted main
artifact hub. They restore the exact-SHA `.NET` `bin/obj` output, perform a
lightweight NuGet restore for their own execution environment, and skip the
duplicate Qodana bootstrap compilation. Manual Qodana workflows remain
standalone fallbacks and perform their own build preparation.

### Path-gated WPC acceptance

The remaining WPC milestone workflows are narrow path-gated acceptance suites.
They are not moved under the always-on main artifact hub because doing so would
increase test execution on unrelated main commits. They remain candidates for a
separate conditional-artifact migration if their automatic main coverage remains
necessary.

## Trust boundary

The artifact hub is not triggered by `pull_request`, `pull_request_target`, or
`workflow_run`. It has no manual or PR trigger. PR ReSharper never participates
in this graph; it exists only in `.github/workflows/ci.yml`, which is pull-request-only. Protected Syncfusion material
therefore executes only against the repository's trusted `main` push revision.

Downstream reusable workflows use the caller revision and same-run artifacts.
They do not accept an arbitrary checkout SHA from workflow inputs.

## P1 consumer scheduling

Qodana Community and Cloud consume `main-dotnet-build` directly and do not wait for the frontend or combined runtime. Functional Extended, Functional Full and licensed real-backend acceptance independently consume the same immutable runtime; release admission still requires all three results. Their gate-specific artifacts and isolated runners remain separate.

### Artifact transfer policy (P1)

The raw .NET build, backend publish, frontend and compatibility tar payloads use
ZIP compression level 3; the already gzip-compressed runtime-only delivery keeps
level 0. PR and merge-queue OpenAPI, frontend and Functional runtime transports use
the same moderate compression. The independent SEC-ARCH PR producer evidence
(`dotnet-release-build`) must remain ZIP_STORED (level 0), as its bounded verifier
explicitly rejects compressed ZIP members. Artifact names, tar members and
admission rules are unchanged. The published backend (used only by the runtime assembler) is delivered
as `main-backend-publish`, independently of `main-dotnet-build`. The assembler
checks the source SHA of all three producer artifacts before extraction.

Azure and SBOM use `main-runtime-delivery`. The extra compiler stamp is extracted
from the actual .NET producer tar before upload, and SBOM checks it alongside the
runtime source, name and image identity. The image-only mode is restricted to
Main push jobs; it does not advertise restored local .NET build outputs and still
uses the existing OCI identity translation verifier when necessary. Manual and
release SBOM builds are unchanged. The combined compatibility artifact remains
for licensed, Functional, actor, and historical performance consumers; removing
its duplicated runtime requires a coordinated migration of those consumers.
