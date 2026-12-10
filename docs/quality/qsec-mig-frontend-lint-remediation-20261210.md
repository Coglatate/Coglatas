# QSEC-MIG-04 — bounded frontend lint remediation, batch 1

## Baseline (actual native execution)

- Candidate `ea507fd69b83fbf00f562171bc74de82b596235c`: [Frontend Static Analysis run 48470457070](https://github.com/Coglatate/Coglatas/actions/runs/48470457070), job 148893062658, failed existing absolute debt ceilings. 82,740 ESLint findings over 800 analyzed files and 3,445 Stylelint findings over 109 analyzed files; 147 + 12 = 159 rule ceiling regressions; zero fatal analyzer errors. [Native artifact 16366415617](https://github.com/Coglatate/Coglatas/actions/runs/48470457070/artifacts/16366415617), archive SHA-256 `119598de27000a584d164a2e67f46d421e8de70c64b6849d141f1dcc086b4196`, 2,253,363 bytes, independently verified against the downloaded bytes. Native counts and SARIF/Stylelint locations were inspected; SARIF representations are not used as the count denominator.
- Exact unmodified Main `a173af80574fb8da4ff7802d7fc8ae492c3a96d1` [control job 148893064057](https://github.com/Coglatate/Coglatas/actions/runs/48470457207/job/148893064057) failed the same existing lint gate. The previous product coverage separation candidate passed all 13 regression suites, 295 tests total, [job 148893064080](https://github.com/Coglatate/Coglatas/actions/runs/48470457207/job/148893064080). SDK, publication, metadata-only SAST, repeated-line, workflow static analysis and LegacyNameGuard succeeded.
- These findings are not all security defects and rule debt is not product coverage. No claim that lint debt is resolved or that the baseline is sound merely because it was historically recorded.

## Bounded source changes

Use the actual finding locations rather than regenerate the baseline. Quote the six active CSS attribute-selector values, use equivalent modern RGB alpha notation at two active sites, and add two required blank lines. Merge duplicate imports in two application modules. Remove terminal redundant returns in two Angular components; return the clipboard fallback result directly from its existing try/finally so cleanup and exceptions are preserved.

No baseline/configuration/rule/lock changes, no new suppression, no test assertion changes. The six CSS selector values, two colors and opacity values, and public TypeScript contracts are unchanged. This deliberately does not address every inherited violation, nor alter security-sensitive code or the inactive scaffold to improve a dashboard. Actual before/after native rule counts, fatal-error status, full Angular unit tests and production build must qualify this candidate; no projected number is a confirmed lint improvement.

A temporary branch-only qualification job runs the normal pinned frontend dependency installation, product build and complete Angular unit suite without Python or Node tooling coverage targets. Remove this temporary job with the retirement qualification workflow before Main merge. Main, required checks, release status and scanner retirement containment remain unchanged.
