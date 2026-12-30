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
preserving rule descriptors, suppression, locations and match fingerprints.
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
