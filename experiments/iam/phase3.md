# Phase III qualification checkpoint

Draft above #3890 (eee4f56c). All code here is opt-in. No production or CI
registration. No approval inferred under #804, #1128 or SEC-ARCH.

## Reproduction

Use a fresh disposable worktree. Supply POSTGRES_TEST_CONNECTION_STRING for
a private disposable PostgreSQL cluster with temporary database creation.
Do not run the overlay against any shared database. The alternate lock name
keeps the normal lock files intact. Use a separate worktree for normal builds
because the test assets in obj include experimental packages after this run.

```powershell
$env:IAM_RUN = (New-Item -Type Directory (Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid()))).FullName
if (!$env:POSTGRES_TEST_CONNECTION_STRING) { throw 'Missing isolated cluster' }
python experiments/iam/registry.py
python experiments/iam/test_mappings.py
python experiments/iam/bindings.py | dotnet run --project experiments/iam/ids
dotnet run --project experiments/iam/portable/project
dotnet run --project experiments/iam/portable/world
dotnet run --project experiments/iam/identity
dotnet test tests/Coglatas.Tests -m:1 "-p:CustomAfterMicrosoftCommonTargets=$pwd/experiments/iam/Query.targets" -p:NuGetLockFilePath=iam-experiment.lock.json --filter "FullyQualifiedName~IamHistoryComparison|FullyQualifiedName~IamPreviewComparison" --logger "trx;LogFileName=iam.trx" --results-directory $env:IAM_RUN
```

Require zero exits, both tests executed and nine SQL/JSON plan pairs from the
fresh directory. Follow [the separate model and cluster instructions](order/README.md).
Keep raw plans and database identifiers local.

## Results and scope

- #3868/#3869. 36 observed operations, 21 with fixed delegated references,
  one dynamic issuance input, 14 without delegated keys. Four additional
  Project read paths have explicit scope, disclosure and evidence requirements.
  The 20 observed keys have examples only. Four tests passed. Removing a
  required read or injecting a key, scope, blank condition, blank disclosure
  or wrong evidence failed validation. The anchors are manual and cannot
  discover new call sites. They also require review on renames.
- Two clean binding runs agreed. The native record, Vogen 8.0.7 and
  StronglyTypedId 1.0.0-beta08 preserved 23 strings and agreed with ordinal
  equality on 529 pairs each. These generator trials consume the existing
  standalone output. None validates assignment or persisted scopes. Retain
  the standalone generator for C# and TypeScript and native records for new
  local trials. Another Roslyn incremental generator would still need a
  cross-language emitter. Neither library removed registry validation.
  Avalonia, OpenAPI, schema integration, stored values and migration remain open.
- #3871. PostgreSQL 18.7, SDK 11.0.101, EF Core 10.0.16 and Npgsql EF
  10.0.4. [The comparator](Query.cs) seeds 32 projects with tied names,
  mixed lifecycle, explicit members and nonmembers. It checks an independent
  ordered ID list against the real repository and three candidates, including
  counts, empty pages, a different tenant context, a removed project member
  and loss of workspace membership. The broader archived-only control returns
  extra rows. Nonblank search retains the repository fallback.
- Each candidate consumes the same four rules. Native Where aggregation takes
  one expression. LINQKit.Microsoft.EntityFrameworkCore 10.0.11 uses one
  expression plus expansion. Ardalis.Specification.EntityFrameworkCore 9.3.1
  uses one expression plus a specification type. Each issues count and page
  separately. The three candidate ID queries emitted identical SQL within
  each stage, including three EXISTS clauses, tenant filters, Name/Id ordering
  and LIMIT/OFFSET. EXPLAIN JSON captures estimated plans only. The repository
  materializes entities. Results cover IDs and totals, excluding field parity,
  search execution, cursor paging, concurrent snapshot consistency, allocations,
  latency, and other domains. Retain ProjectReadScope. No reduction in policy
  representations justifies a package for this case.
- #3870/#3874. [Typed preview](portable/README.md) passed 82 checks including
  64 generated combinations against independent truth tables. Four world checks
  passed. The separate PostgreSQL preview calls real options and create services
  in fresh scopes. Two ungrouped creates succeeded before direct grant revocation.
  Both then failed with CapabilityDenied. The manager could still create in the
  managed group. Three projects persisted. The fixture updates grants directly.
  It does not qualify the administrative writer, in-flight revocation or UI.
- A second worktree over main f43003af used the [Phase II overlay](phase2.md)
  with unchanged src, Query.targets and Probe.targets (CustomBeforeMicrosoftCommonTargets).
  Both comparisons and IamHostedProjectContract passed. Rechecking the hosted
  matrix covers the intervening authentication change. The hosted modes are
  Phase II adapters. The portable preview runs at the service layer only.
- [Ordering](order/README.md) and [identity](identity/README.md) record
  separate assumptions. Eleven identity checks passed. No live provider.
  No production package, account migration, inspector or transaction policy.

## Decision gates

Keep xUnit, existing migrated database fixtures and small deterministic
oracles. The transition mutants test the model. They cannot establish
production mutation coverage. A Roslyn analyzer could resolve symbols
where text checks cannot. The existing ArchUnitNET 0.13.5 suite and related boundary checks passed
15 tests, including intentional dependency controls. The world harness
checks emitted assembly names for both standalone projects. The prefix
rule can reject legitimate non-System BCL assemblies and miss unused
references or similarly named packages. It is a drift check only.
Compare OpenGrep and NetArchTest against the existing suite, and the
existing FsCheck integration against Hedgehog. Require evidence of added
coverage before making Testcontainers or Stryker mandatory. No new job is
proposed.

Require dependency provenance, license, vulnerability and transitive review
before any admission. The prerelease generator is evaluation-only. Revert by
omitting the experimental targets and projects and restoring normal assets
in a clean worktree. No data migration. Keep #3874 open for admitted admin
journeys, Angular, current authority writers and independent review.
