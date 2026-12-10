# QSEC-MIG-03/05/07 — product-native coverage qualification and adoption

## Independently verified historical execution

Source `a71f54fab746baf2bbdd2118f99f63a562244acb`, tree `976754065e87603847168e1c812edb1da04a5f86`, base `393669485fa9c90855882c250579aecb3c927219`. [Run 48500670347, attempt 1](https://github.com/Coglatate/Coglatas/actions/runs/48500670347) succeeded on Windows (148993897345) and Linux (148997592723). Downloaded the three original archives; independently matched their SHA-256 values and inner report/receipt bindings, matched duplicate native report bytes, checked executed assembly/PDB and TRX digests, and recounted actual native coverage records. No native report rewriting.

| Artifact | Archive SHA-256 | Bytes |
| --- | --- | ---: |
| [Product receipt/LCOV 16383315944](https://github.com/Coglatate/Coglatas/actions/runs/48500670347/artifacts/16383315944) | `29a6fc0f2a58efe06e3107e4558c5345c3f875e5f1da883c6a03e60445c227db` | 242401 |
| [Linux native 16383166253](https://github.com/Coglatate/Coglatas/actions/runs/48500670347/artifacts/16383166253) | `f530b58d57c4f602c901be22c67b629fae956cfe12a4161cc1704bfcf6a60837` | 34564028 |
| [Windows native 16380304578](https://github.com/Coglatate/Coglatas/actions/runs/48500670347/artifacts/16380304578) | `b0afca5cf4f8801e712a06a18bced594be73c4843a0df934dbffd2e3c6a2806d` | 16274213 |

Product receipt SHA-256: `845700469ccc4e1ed2c30de7f76ef6b1f8b8683101d38868f15f5f22f07d09e8`.

| Cohort | Executed tests | Visited / measured | Native unit |
| --- | ---: | ---: | --- |
| Linux .NET | 4701 passed, zero skips | 373454 / 381204 | product sequence points |
| Windows .NET portability | 160 passed, zero skips | 626 / 381204 | distinct product file-lines |
| Angular | 2361 passed, 176 files | 22238 / 25942 | product native line records |

Windows is a filtered supplemental cohort, not full application coverage. Do not add or average these denominators. Linux and Windows report 698 measured product files. Angular has 299 measured files, 31 product-scope files without native records, 11 non-product report subjects, and zero native-summary disagreements. Of eight changed physical product web rows, one mapped row is unvisited and seven remain unclassified. There are no changed C# physical source lines against the audited base. This is not a changed-code 80% pass, full desktop coverage or release approval.

## Source adoption

Complete non-truncated tree comparison against retirement `7fd5f80ae641c7ae4fc527299879a006aee286b5` found eight differing paths, all migration workflow/evidence/SDK-inventory tooling and documentation; actual product, test and dependency trees are identical. The historical receipt stays bound to its original run.

Adopt the existing tested native producer commands and exact evidence-binder blob in the retirement candidate's manual-only `.github/workflows/product-coverage-quality.yml`. Remove the temporary push trigger and require an explicit reviewed full ancestor SHA. Preserve all six binder tests and add one manual-routing/scope regression control, executed directly by the retirement qualification without coverage instrumentation. The frozen Angular cohort size guard is temporary and must be reviewed as the suite evolves. Existing full manual operational coverage workflow and required-check topology are unchanged. A future dispatch of the adopted workflow must generate new exact-revision evidence; the manual-only workflow has not yet run in its adopted configuration. No automatic product coverage run or Python coverage target.

## SDK observation and remaining blockers

The SDK artifact [16382162498](https://github.com/Coglatate/Coglatas/actions/runs/48504915338/artifacts/16382162498) matched SHA-256 `437f6d7d8c216e0d30a886b5b1e4ba2b9a2dd3bc903a3aca3005af31fccb3134` (2001 bytes); receipt SHA-256 `011e44789813dabb87fb7607d9ba2add4db0212dc2c498cc94c0f573dc990a81`. All five source projects and 788 tracked C# inputs were present. The aggregate Security descriptor instance count is 475, with zero observed descriptor suppression flags; five Security diagnostics were reported, zero suppressed. Not unique-rule execution evidence or security clearance. Diagnostic disposition, rule applicability, replacement license approval and remaining SAST lanes are open.

The latest retirement qualification passed all 301 tooling regression tests and Angular build/2361 tests, while the actual frontend lint still fails 148 ceilings. External retirement/credential verification, Spec reconciliation, product scope completeness and final integration remain outstanding. RELEASE_NO_GO remains.
