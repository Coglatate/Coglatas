# QSEC-MIG-01 / 03 — Containment and independent coverage candidate

Status: **UNQUALIFIED / DO NOT MERGE**. Parent: #2633. Source Main: `fe9576cfe2544c9b0cf36a94897c842478148a8e`.

This source candidate removes the two scanner workflows, isolates the Qodana-only
acquisition check, and retains native coverage producers behind manual dispatch. The initial exact-branch run is retained as qualification evidence.
It is not an operational shutdown receipt, an approved replacement SAST, or a
required quality gate. GitHub metadata confirms the original three workflow IDs are manually disabled.
The owner must still confirm service-side Default Setup/Automatic Analysis and
complete run quiescence before opening a PR or qualifying this candidate.

- The native Windows and Linux/.NET, Angular, Python, GCP, Node, Pilot and
  operational coverage producers retain original test commands, pinned tools,
  source receipts and artifact paths. The .NET build is now independent of the
  external scanner; its actual native instrumentation must be re-qualified.
- The prior approved scope values are retained in
  `governance/quality-analysis-scope.properties`; the replacement gate does not
  yet apply these values. Do not represent them as enforced.
- Legacy coverage artifact and helper names remain temporarily unchanged so
  the existing provenance verifiers can be migrated without false-green results.
- The prior credentialed routing-specific tests are retired in this candidate;
  native coverage, scope, and source tests remain, and the coverage workflow is
  statically checked for reintroduced scanner execution or secrets.
- CodeQL-specific PR write exceptions and live strategy/README references are
  removed; the shared action pin is restricted to upload-sarif. Spec, SAST
  replacement, historical findings, full tool licensing, and release
  requirements still require reconciliation. Third-party SARIF upload and its
  inventory remain unchanged.

The old analyzers must remain disabled throughout qualification. Run allowed
tests and compare only to retained historical evidence; no new retired scans.
If coverage, required checks, or evidence are unavailable, do not claim a pass.

## Active governance policy and branch qualification

The earlier drift observation compared the retired canonical policy with the
current trust registry. Publication Readiness actually invokes
`check-workflow-trust-boundaries-upper-bound.rb`, which derives its permission
policy from the self-contained v2 registry. Therefore no canonical allowlist
entries need to be added; the existing seven unrelated entries remain
unchanged. Actual hosted validation is still required.

For #2633, the temporary QSEC qualification workflow runs a copy of the
unchanged Publication Readiness job under a distinct non-required name,
plus an unmodified exact-Main frontend lint control. Workflow static analysis,
restored Frontend Static Analysis run on the exact retirement branch. The initial native coverage push trigger was removed after launching its qualification, so subsequent lint-only changes do not cancel its in-flight run. The original Publication Readiness trigger is restored. The temporary
branch triggers must be removed before Main merge. They use read-only hosted
jobs and do not invoke the retired analyzers. This permits qualification
without opening a PR that might trigger still-unverified service-side
automatic analysis. Existing frontend baseline/configuration is preserved.
A nonempty, real lint execution and an unmodified debt ceiling are required;
a failing lint run is not waived. Existing excluded frontend files still
need scope review.

The locked inspection workspace lists MIT or Apache-2.0 for all ten direct
development tools. The dependency metadata includes one missing license
(svg-tags 1.0.0; upstream MIT notice identified at
https://github.com/element-io/svg-tags/blob/master/LICENSE) and an LGPL-2.1+
entry, so complete transitive license/notice and exact package verification
remains open. No new dependencies or subscriptions are introduced here.

## Hosted qualification observations

At `33198125c7ee15e346d62dcda996df5412db9c07`, workflow static analysis and LegacyNameGuard passed.
Publication Readiness failed because the temporary push branch violated
its Main-only trigger contract; the original workflow is now restored
byte-for-byte. The separate diagnostic job preserves the validation steps
without modifying the required status producer or its tests.

The frontend analyzers ran: ESLint 82,753 findings, Stylelint 3,445 findings,
159 rule ceilings exceeded. No baseline change is authorized. The matched
control is the unchanged audited Main, with identical lockfiles, configs,
and baseline. Full per-rule inventories are retained to distinguish inherited
debt from candidate changes. This is not a waiver, rebaseline, or gate pass.

## Exact-Main comparison and independent coverage checkpoint

At `c2d16952e099a35d2ab6c19d8daecb6f239236a4`, the separate publication qualification job passed every step,
including the unchanged required-check policy, trust guard, immutable action
pins and Gitleaks. Workflow static analysis and LegacyNameGuard passed.

The Main control and candidate both exceeded 159 rule ceilings (147 ESLint,
12 Stylelint). Main counted 82,744 ESLint and 3,445 Stylelint findings;
candidate counted 82,753 and 3,445. The per-rule inventory helper failed
because SARIF result counts did not reconcile with the ESLint API summary.
The nine-count ESLint difference is not yet attributable to specific rules
or files. No ceiling change or debt waiver is approved.

Capture native ESLint messages from the actual analyzer result stream
(including messages without a rule identifier). The immutable Main control
executes its verified original runner with a report-only insertion via stdin;
no tracked source/config/lockfile/baseline is changed in the control. The new
helper must qualify in hosted CI. SARIF is retained for display, not used as
the authoritative rule-count denominator.

Run 47633553422 at the prior candidate: Windows native coverage succeeded;
Linux Python/GCP/Node/Angular measurements, deterministic native build and
database migrations succeeded; final .NET tests and evidence verification
were pending at observation. Return coverage to manual-only so the lint
repair does not cancel this run. Its result is not final-head gate evidence.

## Native qualification and inherited debt (historical evidence)

Both native coverage jobs on c2d16952 completed successfully. Linux .NET
reported 4,701/4,701 tests and Angular 2,361/2,361; all eight artifact
metadata records are captured in the evidence index below. This is not a
final-head coverage qualification or proof of complete source coverage.

Native lint reconciliation succeeded on e9298f7b. The exact Main control
and candidate each exceeded 159 ceilings. All 195 logged rule rows reconcile:
Main 37,031 summed positive excesses, candidate 37,044. Four ESLint rules
account for the +13 delta. The changes to the inspection runner address
those rules without changing baseline, rule settings, or scope. Their
effect must be tested. Existing debt remediation is tracked in #2670;
do not treat its creation as a waiver or completion.

Evidence index: `docs/quality/qsec-mig-native-evidence-20261206.json`.
The index retains reported metadata and per-rule counts, not the expiring
artifact bytes or underlying historical scanner findings. The initial
`governance/tool-license-registry.json` records reviewed public upstream
sources and outstanding entitlement/release/rule checks. No new scanner
or rule set is installed or approved by this inventory.

## Branch lint correction and native evidence completeness candidate

At b7f3404d, all 195 rule rows reconciled. The candidate counted 82,741
ESLint and 3,445 Stylelint findings versus Main 82,744 and 3,445. Positive
excesses were 37,028 versus 37,031. The only increasing rule was one-var
(+1); no-magic-numbers decreased by one and sort-keys by three. Both gates
still failed 159 ceilings. The final one-var adjustment is unverified.

The next coverage qualification introduces a scanner-independent receipt
for nine report representations and five native provenance receipts. All
required files must be present and nonempty, coverage data must contain
visited points, and existing source/run/tree and byte-digest bindings are
rechecked. Each format retains its own denominator. The manifest is not
a new-code coverage calculation, a substitute SAST result, or release
approval. Quality thresholds remain NOT_EVALUATED. A temporary exact-branch
push trigger launches this new check; remove before merge.

## SDK analyzer candidate and remaining lint adjustment

At e2a3c5ee the 11 native evidence refusal tests, Actions static analysis,
publication diagnostic and LegacyNameGuard passed. Windows coverage passed;
the Linux end-to-end manifest run was in progress at observation.
The native lint inventories reconciled all 195 rules. The previous one-var
increase was removed, but the combined declarations introduced sort-vars +1.
Reorder those declarations; no baseline or rule configuration changes.
Restore coverage to manual-only to preserve the in-flight qualification.

The next SAST diagnostic uses the existing pinned SDK's built-in security
analyzer only. Microsoft documents AnalysisModeSecurity=All and CA5394,
which is not enabled by default in .NET 11. Upstream SDK source is MIT;
the installed archive's license and third-party notices are authoritative.
The synthetic compile-only controls capture those notices, analyzer hashes
and matching detection/no-detection logs. No additional NuGet package,
Semgrep/Bandit install, product security scan, or release gate is enabled.
Qualification and exact distribution review remain pending.

## Final migration lint delta and SDK identity correction

At c7500c09, both native lint inventories again reconciled all 195 rules.
Candidate 82,740 ESLint / 3,445 Stylelint versus Main 82,744 / 3,445;
positive excess 37,027 versus 37,031. No individual rule increased:
no-magic-numbers -1, sort-keys -3, all remaining rows unchanged.
Both gates still failed the inherited 159 ceilings. Do not rebaseline
or treat delta parity as an enforcement pass. See #2670.
Publication qualification, Actions static analysis and LegacyNameGuard passed.

SDK diagnostic run 47643590172 retained the two installed distribution
notice files (artifact 15984958223), but stopped at the incorrect hard-coded
analyzer layout before compiling either control. The SDK's evaluated
Analyzer items now determine which files are selected. The verifier requires
exactly one of each expected analyzer, absolute paths and real files
inside the pinned SDK analyzer directory, matching hashes across controls,
and rejects analyzer loading/execution warnings. The SDK registry retains
the notice artifact link but does not claim an independent license review.
The 8 identity controls and actual compile-only detection controls still
require hosted validation.

The current long-running independent coverage run 47641839263 remains
at its original SHA e2a3c5ee. No new push-triggered coverage run is requested
by this patch; do not overwrite its evidence or label it final-head proof.

## Completed native evidence and SDK control, product inventory candidate

Coverage run 47641839263 passed both jobs at e2a3c5ee, with 4,701 .NET and
2,361 Angular tests, eleven evidence tests and the unified nine-report/
five-receipt manifest. The downloaded manifest archive matched its
GitHub artifact SHA-256. SDK qualification run 47644919402 at baefa0d0
passed all eight identity tests and both CA5394 synthetic controls.
The downloaded SDK archive matched its recorded digest, and its license/
notice and control-log/item digests matched the receipt. Installed
LICENSE.txt was MIT; full third-party component review is still pending.

The 195-rule lint comparison confirmed no increasing rule and four fewer
ESLint findings than Main. Both absolute gates remain red on 159 inherited
ceilings. See #2670. The verified historical summary is recorded in
`docs/quality/qsec-mig-qualification-evidence-20261206.json`.

The next SDK inventory uses the existing solution and pinned SDK only.
It requires a fresh same-run synthetic control matching the reviewed
binary/notice hashes. A temporary MSBuild target captures actual compile
inputs, effective profile values, analyzer identities and compiler SARIF
for all five source projects. It checks tracked source identity and
publishes aggregate counts and digests only. Raw diagnostic logs and
locations are not uploaded. This is not a replacement SAST approval,
changed-code gate or permission to merge. No new scanner dependency,
rule package or external analysis service is enabled.

## Product inventory SARIF descriptor correction

At b779eb65, the SDK synthetic control and nine inventory parser tests
passed. The isolated solution build reached SARIF collection successfully,
but the product inventory refused duplicate diagnostic descriptor IDs.
This was a parser error, not evidence of an analyzer execution failure or
completed product qualification. SARIF 2.1 sections 3.27.6 and 3.52.5
explicitly support multiple descriptors with the same rule ID, distinguished
by their array index. Roslyn's compiler log records ruleIndex.

The correction retains the descriptor array, resolves each result using its
index, checks ID consistency, refuses ambiguous unindexed duplicates and
conflicting or invalid references, and keeps diagnostic counts rather than
deduplicating findings. It also retains aggregate descriptor and suppression
metadata without exposing rule identities, diagnostic messages or source
locations. Ten additional synthetic positive/refusal controls cover these
cases. The parser intentionally supports the pinned compiler's driver
profile, not arbitrary SARIF producers or extension components.

References:
- https://docs.oasis-open.org/sarif/sarif/v2.1.0/cos02/sarif-v2.1.0-cos02.html
- https://github.com/dotnet/roslyn/blob/main/docs/compilers/Error%20Log%20Format.md

The 195-rule lint comparison remains unchanged (82,740 candidate ESLint vs
82,744 Main; Stylelint 3,445 each; zero increased rules; 159 inherited
ceilings still fail). Publication diagnostics, workflow static analysis and
LegacyNameGuard passed. The next hosted execution must produce a valid
five-project aggregate receipt before the product inventory is considered
complete. No release or quality threshold is qualified by this repair.

## Compiler suppression metadata and live-format qualification

At 0887f2c5, all 19 inventory tests and the SDK synthetic controls passed.
The actual product build reached the SARIF reader, but the reader rejected
descriptor suppression metadata. Roslyn's documented SarifV2ErrorLogger
writes isEverSuppressed as the string "true", not a JSON boolean. The
reader now normalizes only the documented string and exact boolean forms;
invalid flags, unknown or duplicate kinds and contradictory metadata fail.
It preserves aggregate suppression counts and does not approve or modify
any actual product suppression. Five additional parser tests cover the
native shape and refusal cases (24 total inventory tests).

The synthetic SDK qualification now requests genuine SARIF 2.1 logs for
the existing positive and negative fixtures and a synthetic source-
suppression fixture. It verifies all three with the product inventory
parser before the product build, including the suppressed finding and
descriptor metadata. Synthetic-only SARIF, counts and hashes are retained.
No raw product findings are uploaded, no product source or analyzer
configuration is changed, and no retired scanner is invoked.

Upstream reference: https://sourceroslyn.io/microsoft.codeanalysis/CommandLine/SarifV2ErrorLogger.cs.html
The same compiler format is documented in the Roslyn error log documentation.

The matched lint comparison remained unchanged at 195 rows, 82,740 vs
82,744 ESLint findings, 3,445 Stylelint findings each, zero increases
and 159 inherited failing ceilings. The publication diagnostic,
Actions static analysis and LegacyNameGuard passed. This patch still
requires hosted qualification, and the product inventory is not yet a
quality or release gate.

## Successful product inventory and changed C# metric candidate

At b2a14ba2 the SDK native-format controls and all 24 parser tests passed,
along with the five-project product inventory. The downloaded aggregate
artifact 15990188744 matched its GitHub SHA-256. Its receipt reports 788
tracked compiled C# source files of 788 and 594 diagnostics; these are not
594 vulnerabilities. This is inventory only and existing suppressions and
rule applicability remain unreviewed. The historical aggregate is retained
in `docs/quality/qsec-mig-product-inventory-20261207.json`. The matched
195-rule frontend comparison again showed zero increases; 159 inherited
ceilings still fail (#2670). Publication, actionlint/zizmor and LegacyNameGuard
passed. No final admission is established.

The historical Linux coverage archive 15985464180 was also downloaded
and matched its GitHub digest; verified OpenCover bytes matched the native
receipt. Native start-line fields were inspected for the new metric. The
candidate inventories distinct changed C# sequence-point start lines on
an explicitly reviewed ancestor/head diff, using only Linux OpenCover
bound to the same-run native manifest and producer receipt. Unmapped
changed lines, missing file evidence, partial hits and zero denominators
are explicit. No automatic credit for unclassified lines; no combined
Windows/Linux denominator. Ten synthetic tests include a real Git hunk
control and identity/refusal controls. Manual coverage now requires a
full reviewed base SHA. Actual next-run metric qualification is pending;
the prior archive is historical, not current-head evidence. The proposed
80% multi-language threshold is not enforced by this metric.

## Multi-language native changed-line inventory candidate

At cc6b0d07 all ten C# metric tests, eleven native evidence tests, 24
SDK inventory tests and the five-project SDK product inventory passed.
Publication diagnostics, Actions static analysis and LegacyNameGuard
passed. Both frontend lint jobs still fail 159 inherited ceilings.

Inspected actual historical Angular/Node/Pilot/operational LCOV and
Python/GCP Cobertura archives from run 47641839263 and matched all six
archive digests against the recorded GitHub metadata. The original
web cohorts and Python cohorts were disjoint. Three Node LCOV file
summaries disagreed with explicit DA records; use actual native DA
rows and retain the disagreement count rather than inflate coverage.
The operational converted and original reports had identical native
line identities and visit states; never add their counts together.
Archive metadata and counts are retained in
`docs/quality/qsec-mig-native-line-format-evidence-20261207.json`.

The candidate now inventories Python and web (JS/TS and Angular HTML)
changed lines against the seven existing native report representations.
It validates source bytes and line coordinates, rejects overlapping
original cohorts, applies historical source/coverage exclusion patterns
with explicit excluded counts, and binds all inputs to the same-run
manifest. The operational converted representation is diagnostic only.
Unmapped lines remain unclassified; no invented 100% or cross-language
denominator. This covers supported source types, not all repository
files, all executable lines or a qualified 80% new-code threshold.
Sixteen additional tests cover native format, scope and overlap/refusal
controls. A temporary exact-branch push trigger qualifies the full
native workflow using the audited Main ancestor SHA. Remove this
trigger before merge; ordinary dispatch still requires an explicit
reviewed base SHA.

## Native changed-line Git patch correction

At 6862032d, the full native coverage run 47720338734 passed the Windows
job, Linux .NET (4,701 tests), Angular (2,361 tests), native report/receipt
verification, C# changed-line inventory and all 16 Python/web metric tests.
The final Python/web actual-data inventory failed in the shared Git diff
parser. The new tracked Python parser itself contains the binary-notice
literals, so the original substring test could match its own source.
The fix distinguishes unprefixed Git binary notices from prefixed source
records and rejects actual binary changes and NUL-containing source.
Three new real Git regression controls cover these cases. A fresh full run
is required. Unified receipt upload also runs on failure, preserving
partial evidence without changing the failed job conclusion.

Main advanced from fe9576cfe2544c9b0cf36a94897c842478148a8e to 8de7223c2476abdcb14f1069d62b6858b3fb5a8e
during preparation. Its six modified dependency manifest/lock paths do
not overlap the candidate changes. The repair retains the original
audited ancestor and its matched dependency controls; it does not claim
qualification against the newly advanced Main. Main synchronization and
a new matched control are required before final admission.

SDK product inventory, publication diagnostic, Actions static analysis and
LegacyNameGuard succeeded at 6862032d. Frontend lint still fails the same
159 inherited ceilings. No threshold or release admission is granted.

## Native changed-line qualification, Main synchronization and duplicate inventory

At e3c6e416, full independent coverage run 47749407214 passed both jobs,
4,701 backend tests, 2,361 Angular tests, 13 C# and 16 multi-language
metric tests, and both actual changed-line inventory steps. The downloaded
unified receipt artifact 16031660369 matches GitHub's archive digest.
The exact prior-revision aggregate is retained in
`docs/quality/qsec-mig-changed-line-qualification-20261207.json`.
Critically, the old scope had no mapped changed Python or web lines:
1,421 Python and 43 web lines remain unclassified; no changed C# lines.
No coverage percentage or threshold pass can be claimed. Three native
Node summary mismatches remain; operational original/converted visit
states agree. Existing SDK product inventory and publication diagnostics
passed, while both absolute lint gates fail 159 inherited ceilings.

The branch incorporates the exact six dependency manifest/lock blobs
from Main 8de7223c2476abdcb14f1069d62b6858b3fb5a8e in a two-parent synchronization commit. The previous
audited Main is retained as historical evidence only. The new Main lint
control pins the new revision with the unchanged runner blob; the
coverage branch qualification uses the same new ancestor. No production
Main update or merge into Main is performed.

Add eight explicit Python helper subjects to the existing pinned coverage
cohort, executing their associated regression tests before native report
generation, with an exact allowlist contract. This measures the migration
logic rather than excluding it. Unexecuted CLI paths remain unvisited or
unclassified; the JS inspection runner still needs an independent test
cohort. Three tests qualify the real Git Main-control preparation.

Start a dependency-free exact repeated-line inventory for C#, Python,
JS, TS, HTML, CSS and SCSS. The diagnostic detects identical ten-line
nonblank consecutive blocks after whitespace-edge trimming, rejects
overlapping-only self matches, counts a union of physical lines and
uses the unchanged historical duplication exclusion input. Per-language
changed nonblank line counts and repeated-line counts are retained;
no source excerpts or match identifiers are uploaded. This is a narrow
lexical heuristic, not Sonar token-based duplication or a 3% enforcement
gate. Ten synthetic tests and actual repository execution are pending.

## Repeated-line qualification and shadow comparisons

At e51fd18b, the repeated-line diagnostic and all ten tests passed.
The downloaded artifact 16033361824 matches the GitHub ZIP SHA-256;
its aggregate is retained in `docs/quality/qsec-mig-repeated-line-evidence-20261207.json`.
It found zero repeated changed nonblank physical lines among 2,573
Python and 43 JavaScript changed nonblank lines. Other families have
no changed subjects, not a measured zero percent. This does not
establish token-based duplication equivalence or a 3% quality gate.
The matched updated-Main lint control reconciled all 195 rules,
82,740 ESLint versus 82,744 Main, 3,445 Stylelint each, zero rule
increases, and 159 inherited failing ceilings. Three Main-control
tests, Actions static analysis, publication and LegacyNameGuard passed.
The expanded native coverage run 47758422732 and SDK product inventory
were still in progress at observation.

The shadow evaluator validates count arithmetic, exact base/head/tree/
run/attempt identities, policy and input receipt bindings and separate
family denominators. Unknown, partial or missing coverage yields
INCOMPLETE, no changed subjects yield NO_CHANGED_SUBJECT and null
ratios, and the proposed 80% / 3% comparisons are explicitly scoped to
the respective native metric or repeated-line heuristic. Physical-row
scenarios are not bounds on executable-code coverage. No PASS or release
admission is emitted. Thirteen tests cover boundary, missing, partial,
arithmetic and identity refusal cases; hosted qualification is pending.
The new evaluator and tests are included in the existing Python cohort.
Coverage returns to manual dispatch to preserve the prior in-flight
full run. The temporary QSEC diagnostic exercises duplication shadow
comparison now; coverage shadow evaluation awaits a fresh complete run.

## Expanded coverage and actual lint-runner measurement candidate

The expanded native run 47758422732 at e51fd18b passed both jobs,
4,701 backend and 2,361 Angular tests and both actual line inventories.
Downloaded unified receipt 16034618282 matched the GitHub archive digest.
The Python cohort increased to 94 source files; 678 of 1,112 mapped
changed lines were visited, 434 not visited and 477 more changed lines
unclassified (1,589 changed lines total). No missing-file evidence in
the Python changed scope. All 43 changed web lines remained unmapped;
no C# changes. Coverage is incomplete, not an 80% pass.

The duplication shadow job at 2786b7e3 passed all thirteen comparison
tests and actual shadow evaluation. Artifact 16032748933 archive digest
matched GitHub; 2,839 Python and 43 JavaScript changed nonblank lines
had zero exact repeated lines under this heuristic. Both historical
receipts are recorded separately in
`docs/quality/qsec-mig-expanded-evidence-20261207.json`.
The current SDK inventory, Publication diagnostic, Actions static
analysis and LegacyNameGuard passed; absolute frontend lint still fails
159 inherited ceilings and the matched 195-rule delta has no increase.

Capture original V8 ranges only for qualification of the actual existing
frontend lint invocation, without changing its absolute ratchet exit code.
Use the existing locked c8 converter with an exact one-file include
configuration. Native UTF-16 spans, untransformed runner identity,
committed source and converter hashes, actual lint summary and exit,
converted LCOV line scope and changed-row counts must validate.
The temporary raw V8 directory is not uploaded. Only the one-file LCOV
and a bounded receipt are retained; the source runner is unchanged.
Nine new refusal/positive tests qualify the consumer. This is a separate
same-run frontend diagnostic, not yet merged into the native coverage
workflow or treated as final-head multi-language coverage. No new
external dependency, suppression or threshold activation.

## Actual lint-runner ancestor repair and Python SAST candidate inspection

At 55a2510b, the actual lint run and its nine coverage controls completed,
but final receipt generation failed because the shallow checkout lacked
the pinned Main ancestor. The downloaded artifact 16036749525 matched its
GitHub archive SHA-256 and contained only the converted LCOV: one runner
subject, 252 line records (216 visited), 57 branch records (31 visited).
This is partial evidence, not a qualified changed-line inventory. The
retirement-only push now checks out complete history (string-valued fetch
depth to avoid GitHub's falsy numeric zero). Other checkout behavior and
the real failing ratchet exit are unchanged. Re-run at the new head.

At that same revision SDK product inventory, repeated-line shadow,
publication diagnostic, Actions static analysis and LegacyNameGuard
passed. Lint still failed 159 inherited ceilings with 82,740 ESLint and
3,445 Stylelint findings. No quality or release admission.

For non-C# SAST, the candidate Bandit 1.9.4 exact PyPI release declares
Apache-2.0 and Python >=3.10, published 2026-02-25. PyPI shows Trusted
Publishing provenance from commit 92ae8b82fb422a639f0ed8d99e96cea769594e08.
The local wheel fetch was unavailable; add a bounded HTTPS-only CI
acquisition of the exact wheel and official SHA-256 for metadata
inspection without installation, import or execution. The reader
validates archive identity, names and size, metadata, declared bundled
license notices, pure-Python wheel tag and declared plugin groups,
and inventories all Requires-Dist / Provides-Extra fields. Eight
synthetic refusal/positive tests. Full dependency closure, rules,
notices, attestation and vulnerability review remain pending; no new
scanner dependency is activated and no product source is scanned.
Source: https://pypi.org/project/bandit/1.9.4/

## Qualified runner coverage and legacy wheel license metadata

At dee7f90e, the corrected runner diagnostic succeeded (run 47768949875,
job 146460543960). Downloaded artifact 16036982680 matched the GitHub
archive digest and its LCOV bytes matched the internal receipt digest.
All 43 changed runner lines were mapped, 38 visited and five unvisited
(88.37% mapped-only); no unclassified lines. The real absolute lint exit
remained 1 on 159 inherited ceilings. The independent historical evidence
is retained in `docs/quality/qsec-mig-runner-evidence-20261207.json`.
It is not merged with the full-coverage receipt from another revision
or treated as release admission. All 195 rule rows reconcile with zero
increases; SDK product inventory, repeated-line shadow, publication,
Actions static analysis and LegacyNameGuard passed.

The pinned Bandit 1.9.4 wheel download and SHA-256 check succeeded, as
did eight metadata reader tests. Actual metadata inspection stopped
at missing License-Expression. The exact publisher commit's setup.cfg
declares legacy license = Apache-2.0. Support the exact legacy License
or modern SPDX License-Expression field, refusing missing/conflicting
declarations. Accept modern or legacy notice placement, require the
bundled LICENSE to match the audited publisher Git blob
67db8588217f266eb561f75fae738656325deac9, and inventory declared and
other recognized bundled notices. Seven additional regression cases
(15 total). No new package installation, execution, product scan,
dependency closure approval or rule license approval. Hosted verification
is pending; exact wheel inspection still may find additional differences.

Expand the retirement boundary regression to both workflow YAML suffixes,
local composite action manifests and the exact existing upload-only
CodeQL action pin. This is a repository-source check, not evidence of
external GitHub Default Setup or Sonar Automatic Analysis shutdown.

## Exact Bandit root wheel verified; candidate dependency closure inspection

At bff1d316, Bandit 1.9.4 root metadata inspection and 15 tests passed.
Downloaded artifact 16038232595 and verified its ZIP digest. The wheel
contains a legacy Apache-2.0 License declaration and a bundled LICENSE
matching the audited publisher blob, with SHA-256
09e8a9bcec8067104652c168685ab0931e7868f9c8284b66f5ae6edae5f1130b.
It declares 42 plugins, two blacklist entry points, nine formatters and
three console scripts. Direct Linux runtime dependencies without extras
are PyYAML, stevedore and rich. Windows and optional extras are separate.
The actual frontend runner diagnostic also reproduced 38/43 visited
changed lines. Both lint gates still fail 159 inherited ceilings; 195
matched rule rows showed no increases. SDK product inventory, shadow
duplication, publication, static analysis and LegacyNameGuard passed.
Historical receipts are summarized in
`docs/quality/qsec-mig-bandit-wheel-evidence-20261207.json`.

Next, use the existing pinned setup-python action and Python 3.13 on
Linux x86_64 for a wheel-only, download-only candidate runtime closure.
Existing pip resolves packages without installing them; sdist builds
are prohibited, configuration is isolated from ambient pip settings,
and exact root bytes are retained. Validate each resolved wheel's
filename, interpreter tags, metadata, active dependency graph with
markers/extras, official version-specific PyPI digest/size/URL and
non-yanked state. Inspect actual license declarations, classifiers and
recognized bundled notice digests without publishing long license
texts or accepting missing evidence. Record exact candidate version/
hash pins and the pip/packaging versions; the candidate is not an
approved lock or a product dependency change. The pip-vendored
packaging parser is used only for this diagnostic. Thirteen synthetic
tests cover the graph, origins and metadata. Full notice review,
dependency vulnerability/attestation evidence, plugin/rule review and
synthetic scanner execution are still pending; no scanner installed.

References: https://pip.pypa.io/en/stable/cli/pip_download/
and https://packaging.python.org/en/latest/specifications/core-metadata/.

## Candidate closure inspected and frozen; Main synchronized

At e635bbd2, actual Bandit root-wheel and runtime dependency inspection
passed all 15 root tests and 13 closure tests. Downloaded artifact
16039629370: ZIP digest f3543998b831df837b98caf46d4c053b419d321538865baebe1556ff5bafc405,
closure digest 7705ad68fb4de1d973a441815e3456805a52dec1d7c4a4a561645071a39181c4,
and bound root receipt digest b19ccd6d3c1638e307f3761fd78c843ebe0d5143a9ebee3a2365b176f96ed92a
were independently checked. The seven exact wheels comprise Bandit,
PyYAML, stevedore, rich, Pygments, markdown-it-py and mdurl.
All contain recognized notices and a license declaration or classifier.
Those declarations and notice hashes do not establish whole-wheel
license clearance, especially the native PyYAML component and embedded
third-party material. Historical inventory is retained separately.

Freeze the exact seven filenames, versions, URLs, sizes, wheel and
metadata SHA-256 in the candidate policy. Recheck each exact version's
PyPI metadata, reject URL drift or yanked files before acquisition,
use bounded no-redirect HTTPS reads, then verify bytes, exact wheel
set, metadata and dependency graph again. No resolver-selected update,
installation, import or execution of candidate packages. Seven new
tests (20 closure tests total). This remains inspection-only, not an
approved installation lock. No vulnerability/attestation/plugin
clearance is implied.

Main advanced four commits from 8de7223c2476abdcb14f1069d62b6858b3fb5a8e to a173af80574fb8da4ff7802d7fc8ae492c3a96d1.
The synchronization commit adopts the exact 14 nonoverlapping dependency
and project manifest/lock blobs. README's only overlapping change was
the retired badges; retain current Main content without the CodeQL badge.
Updated live fixed-Main control and diagnostic bases; the original Main
lint-runner blob is unchanged. Previous evidence applies only to its
recorded revisions. Fresh qualification against synchronized Main is
required. No write to Main.

## Frozen replay success; component/advisory evidence and current-Main coverage

At 168c5192, exact frozen replay succeeded in run 48278142564,
job 148213233014. All 20 closure and 15 root-wheel tests passed.
Downloaded artifact 16269203993; verified ZIP, closure and root-receipt
digests. The seven complete wheel metadata records and active graph
edges are identical to the prior resolution; ten recognized notice
records are now individually frozen in the review-only policy. This
is not individual notice-terms or whole-wheel clearance.

Add a metadata-only component receipt that rechecks each actual wheel,
exact notice inventory and source-bound current-run closure; inventory
native archive members by suffix and magic, with byte digests and
explicit pending native-component review. No candidate imports,
installation or code execution. Follow with a bounded OSV querybatch
observation of the seven public PyPI name/version pairs only. Validate
the complete response shape, reject pagination or ambiguous records,
retain aggregate counts and response digest, not raw advisories or
repository source. Failure of the advisory observation cannot erase
the local component receipt and does not count as zero findings.
Zero matches, if observed, do not clear vulnerability review. Eight
synthetic tests qualify notice, native-member and advisory boundaries.

The SDK product inventory, duplication shadow, publication diagnostic,
Actions static analysis and LegacyNameGuard passed on 168c5192.
Latest Main control a173af805 again reconciled all 195 rule rows with
zero increases; both absolute lint jobs failed 159 inherited ceilings.

A temporary exact-branch, workflow-path-limited coverage push trigger
runs the expanded native cohort and actual coverage shadow consumer
against current Main a173af805. Remove this trigger after qualification.
Manual dispatch still needs an explicit reviewed base. Neither native
coverage nor the separate frontend runner diagnostic is promoted to a
required check or combined across runs. No quality or release admission.

OSV API contract: https://google.github.io/osv.dev/post-v1-querybatch/.

## Current Main full coverage and same-run frontend runner integration

At a48041c5 the full native workflow 48281263230 succeeded on Windows and
Linux, including 4,701 backend tests (zero skips), 2,361 Angular tests and
actual coverage shadow evaluation. The component/advisory inspection also
passed: ten bundled notices and one native ELF member were recorded, and
seven public PyPI coordinate queries returned zero OSV matches at
2026-12-09T10:27:33Z. Individual terms and native component provenance,
vulnerability and attestation review remain pending; no candidate execution.
The full coverage, frontend runner and component archive digests and
internal receipt bindings were checked independently. Historical aggregate
evidence is retained in docs/quality/qsec-mig-current-main-evidence-20261209.json.
Python mapped changed coverage was 1,165/1,966, with 798 unclassified
changed lines. Separate frontend runner evidence had 38/43 visited lines.
The sources and base match, but workflows differ; do not combine those
historical reports into one same-run result.

Now add the already qualified frontend runner V8 capture and locked c8
conversion to the native coverage workflow, with same-run lint native
inventory and receipt. The evidence manifest requires ten representations
and six receipts, including exact source, converter, LCOV, lint summary
and rule-debt digests. The native changed-line inventory checks the runner
subject and base-specific counts, refuses overlap or inconsistent
summaries, and includes it once. The ordinary frontend lint gate remains
unchanged. This evidence workflow records the real absolute lint result
and propagates its nonzero exit after retaining all evidence, not a
relaxed quality decision. Seven additional regression controls cover
receipt identity, tampering and runner scope/reconciliation. Temporary
path-limited qualification remains enabled for the new full run; remove
after verification. No thresholds or new tools approved.
