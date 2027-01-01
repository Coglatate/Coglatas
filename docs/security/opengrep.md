# OpenGrep SAST

The independent OpenGrep workflow scans C#, JavaScript and TypeScript using the upstream rules at commit `f1d2b562b414783763fd02a6ed2736eaed622efa`. The Linux x86 engine is pinned to v2.2.0 and its release asset SHA-256 is checked before execution.

Pull requests scan the merge revision in full with read-only permissions. A separate trusted workflow scans main pushes and main-only manual runs in full for consistent GitHub Code Scanning alert tracking. Findings are initially advisory; scanner failures fail the job. SARIF is not retained as an Actions artifact. Successful trusted main scans are uploaded to GitHub Code Scanning using the stable category `opengrep-sast`, and the workflow waits for processing. Only the main publication job requests `security-events: write`, explicitly scoped in the workflow trust registry. PR scans never upload SARIF. Repository settings can affect upload availability. No required check is enabled by this change.

## Local execution (Linux x86-64)

From the repository root, use Bash with Git, curl, sha256sum and Python 3.

```bash
(
  set -euo pipefail
  tmp=$(mktemp -d)
  curl -fSL https://github.com/opengrep/opengrep/releases/download/v2.2.0/opengrep_linux_x86 -o "$tmp/opengrep"
  echo "c5c4eaa125fb86348107e90faedee4fb8dfcd69b02eede3d035a7dd798e73a74  $tmp/opengrep" | sha256sum -c
  chmod +x "$tmp/opengrep"
  git clone https://github.com/opengrep/opengrep-rules.git "$tmp/rules"
  git -C "$tmp/rules" checkout --detach f1d2b562b414783763fd02a6ed2736eaed622efa
  OPENGREP_BINARY="$tmp/opengrep" python3 -B scripts/ci/test-verify-opengrep.py -v
  "$tmp/opengrep" scan --strict --timeout 20 --config "$tmp/rules/csharp" --config "$tmp/rules/javascript" --config "$tmp/rules/typescript" --sarif --output "$tmp/results.sarif" .
)
```

Stop if installation or checksum verification fails. Review findings and scanner errors before enabling a required check. Update engine, digest and rule revision through reviewed changes. Keep existing Trivy, Gitleaks, dependency and Qodana checks in place.

## Qualification

The [original Linux PR scan](https://github.com/Coglatate/Coglatas/actions/runs/52221053710/job/161486812499)
reported three partial files and exited 3. A Windows x86 diagnostic on the
same source and rules also exited 3. The local SARIF identified two TypeScript
timeouts and two C# syntax errors. Scanning the two affected OpenAPI source
files reproduced both syntax errors. Renaming their `required` locals
cleared both without changing the schema operations. A subsequent Windows
full scan with the 20-second per-rule, per-file timeout exited 0 in 69.59
seconds. Strict scan failure handling still applies. Verify completeness
and execution time independently on the pinned Linux runner.

A synthetic C# rule test matched the positive line and skipped the negative
line. An invalid scanner configuration failed with exit 7. The two OpenAPI
transformer edits passed 36 focused .NET tests.

The trusted SARIF upload uses the same reviewed Action pin as the existing
Qodana publication lane. The Action pin, workflow trust upper-bound and
publication-readiness validators passed locally. Trusted Main SARIF ingestion
requires a successful full scan and approval to land the workflow.

## Draft #3849 qualification record (#2633, #3230, #804)

**BLOCKED** for adoption. Keep Do-Not-Merge, existing required contexts and
release holds. The [previous Linux job](https://github.com/Coglatate/Coglatas/actions/runs/52418689612)
at `1fdab26bf84eb16433f2a3c2d83ab8c63caee3f9` took 85 seconds including setup.
The Windows diagnostic above counted 3,722 files and 261 effective rules,
with seven oversized files and two ignored directories outside its measured
set. These totals cannot establish the product roster. Windows diagnostic
costs and hosted elapsed times are separate measurements.

### Distribution and rule accounting

- [Engine v2.2.0](https://github.com/opengrep/opengrep/releases/tag/v2.2.0),
  [LGPL 2.1 text](https://github.com/opengrep/opengrep/blob/v2.2.0/LICENSE).
  The release API reports the Linux SHA-256 checked above. Windows synthetic
  controls used the executable from `opengrep_windows_x86.zip`, verified
  against release SHA-256 `2e48572b683226f2ee4aa76dfc00e58118499e133a595c8bd2dd86c7aeac940c`.
  Digest agreement does not establish an independent reproducible build.
- [Rule tree and license](https://github.com/opengrep/opengrep-rules/blob/f1d2b562b414783763fd02a6ed2736eaed622efa/LICENSE)
  specify LGPL 2.1 with Commons Clause v1.0, including restrictions on selling
  products or services substantially deriving value from the rules. Preserve
  the attribution and condition notice. A metadata inventory found 18 explicit
  matching license fields (12 JS and six TS). Keep per-rule exceptions,
  upstream attribution, bundled dependencies and final #804 clearance open.
  Scope is internal CI evaluation of proprietary public source. No embedding,
  paid analysis service, redistribution or mirror custody is approved.
- The pinned directories contain 52 C#, 182 JavaScript and 30 TypeScript
  rule declarations. The Windows engine emitted 49, 182 and 30 distinct
  descriptors respectively. Four C# definitions share an ID. Ten interfile
  rules reported single-file fallback. No cross-file equivalence is claimed.
  Keep the checkout path stable because the CLI derives ID prefixes from it.
  Recheck collisions, language parsers, metadata and identity drift before
  any pin change. A descriptor count alone cannot prove every rule ran.

### Evidence and control matrix

| Capability | Evidence and boundary |
| --- | --- |
| OpenGrep | One strict native execution emits JSON and SARIF. Require the tracked C#, JS and TS roster under `src/`, `frontend/src/` and `frontend/public/` plus compatible JSX, TSX and JS modules. Counts include test and generated files in these paths. This is scanner scope, never a coverage denominator. |
| Roslyn and architecture controls | Keep compiler and project-reference semantics. The rule pack does not establish either. |
| ReSharper and Qodana | Preserve their inspections, baselines and ratchets. Compare on the same tree and normalize source location and rule intent before restricted human adjudication. |
| Python, configuration and dependency checks | Outside the selected pack. Retain the existing independent tools. New rule families and scheduled or merge-group lanes require separate scope and cost review. |

The advisory PR and Main workflows verify the tested Git revision (PR merge
commit for pull requests), rule checkout, engine, product roster, errors,
skipped rules, invocation success, unique native identities and exact locations
before reporting counts. Both native outputs stay in a fresh runner temporary
directory. Publication drops source snippets and interpolated messages while
preserving descriptor IDs and levels, suppression, locations and match fingerprints.
OpenGrep 2.2.0 omits in-source-suppressed findings from JSON while retaining
them in SARIF. The validator checks their fingerprint, rule, tracked and
scanned path, and source location before preserving the suppression. The
evidence summary records the total and the suppressed subset separately.
Raw diagnostics and logs must stay restricted. Only the existing trusted Main
job can upload the filtered copy. No Actions artifact is created.

The engine control distinguishes a known positive from a negative line,
checks in-source suppression in both formats, and rejects invalid and missing
configuration.
Synthetic evidence tests cover timeout, skipped rules, unsupported-only
targets, missing product input, wrong revision, duplicate findings, changed
locations, failed invocation, clean execution and redaction. Timeouts at the
process level also fail the job. Record native wall seconds, user/system CPU
seconds and maximum RSS in KiB separately from job duration.

Unique validated findings, cross-tool overlap, false positives, interfile
coverage, trusted ingestion and final admission remain **BLOCKED**. A scan
count or a zero exit cannot settle them. Revert this evidence change to
return to the previous draft. To withdraw the integration, revert the two
workflows and their job-specific trust entry together. Keep retired services off.

The [first postcondition trial](https://github.com/Coglatate/Coglatas/actions/runs/52650516247)
tested merge `9347317f5ef04c00015436350d5ac69ec386efc9` (head `6df3d5d08`,
base `287a4f1bf`). Five synthetic groups passed in 0.313 seconds. The full
scanner exited 3. Job elapsed time was 79 seconds. A separate marker-only
reproduction on a new Main file found four partial-parse spans. See #3935
for the minimal repair. The original scanner failure cannot be attributed
exclusively to this reproduction. Require a successful combined candidate.
The follow-up preserves native exit on failure, prints only allowlisted
error categories and counts, and records a separate publication digest.

### Qualification update for #3849

The [strict Linux run](https://github.com/Coglatate/Coglatas/actions/runs/52670002085)
at head `1084400613223ef69e4043a40c18c9d3feb34af4` checked out
`f3d97d333e918e74048005b57be275b79f0a5942`, tree
`1dd772c743f0570b7065e1616887a80c9af3f517`, parent Main
`1fe1941a6617c1c17c4fd39b56a4fb7e997373ee`. Eight controls passed.
The scan verified 1,704 product paths and 261 descriptors, exit 0, 80.16 s
wall, 250.22/5.59 s user/system and 741,140 KiB peak RSS. No retained
artifacts. [PR CI](https://github.com/Coglatate/Coglatas/actions/runs/52670002056)
took 1,736 s. These measurements predate the inventory guard. Apply the
#3935 rename once. Both earlier review threads were resolved. Keep the
draft on hold pending independent review of the new controls, #804 and
owner authorization. A trusted Main receipt must match the integrated SHA,
category and processed upload before ingestion can be credited.

#### Engine and rule admission register

Reproduce the per-declaration register with
`python3 -B scripts/ci/opengrep-rule-register.py .opengrep-upstream`.
It reads the immutable Git revision without executing rules. Each row inherits
the register revision, repository, root terms, licensor and BLOCKED adoption
decision. Join its path to the pinned commit for attribution. Metadata
confirms the same condition on 18 declarations. The other 246 rely on root
terms alone. The [rule repository](https://github.com/opengrep/opengrep-rules)
is archived. No maintenance SLA or update stream is established. Of 255
YAML files, four in `csharp/lang/security/ssrf/` use one descriptor. Count
no independent coverage for those variants. Fifteen declarations contain an
interfile flag. The historical ten fallback notices do not prove the others
ran across files. Neither the pack nor its results establish semantic parity.

The Linux v2.2.0 release asset (162,012,064 bytes, released 2026-12-16)
matches the workflow digest. Record the engine and rules separately. Retain
the license, copyright and condition notices. Require a distribution-specific
source, linking and notice review before any redistribution. The Linux binary's
component inventory, attestations, upstream exceptions, hosted commercial
usage clearance and AI use of raw results remain unresolved. Limit this
draft to the existing internal evaluation. No paid service, new packs,
enforcement, mirror or external diagnostic processing. Only aggregate
execution metadata and synthetic fixtures are used for shared qualification.

The verifier binds sorted ASCII descriptor ID, tab and effective default level
rows joined by LF without a final LF to SHA-256. It rejects changed identities
at constant count, contradictory severity, dirty tracked inputs and skipped
product files. The summary separates tracked and observed paths by suffix
and directory. Operational, test and retired paths are observational only.
Generated and test files inside product roots remain in that roster. Unsupported
configuration, scripts and infrastructure outside the seven suffixes have no
coverage claim. A scanned path is not proof every rule reached it. Preserve
the independent scanners and the original trust boundaries. Revert this
follow-up to remove the inventory and scope accounting together.

The [first inventory-bound run](https://github.com/Coglatate/Coglatas/actions/runs/52686150474)
on merge `dc1409fc8bbb559a7885c0302b763ac4387fcced` passed ten controls
and confirmed 1,047 C#, 656 TS and one JS product paths. All 76 matching
operational paths and 15 retired TS paths were scanned. None of 817 paths
under the top-level test roots were scanned. Do not infer repository-wide
coverage. Native wall time was 98.93 s, peak RSS 747,764 KiB, zero artifacts.
Independent review then identified unvalidated descriptor metadata and
conflicting SARIF indexes. The publication copy now rebuilds the driver from
the verified producer, ID and level fields only and checks any supplied index.
