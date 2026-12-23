# Quality migration verification asset register

Tracking issues #3348 and #2633 own the reconciliation. This batch covers the five pinned source refs below within workflow, CI script, CI test, governance and CI documentation paths. It excludes product changes and the other historical assurance branches, which remain in #3348.

Main baseline is `ee7c817025b5f97c85d14abfa8d64b3c39593bc1`. Verification integration baseline is `f13f5687abacd0b4664ab44227e52cb98d2ed4dc`. A byte match establishes asset presence at the specified tree. Current execution qualification uses separate native run evidence. Different source blobs at one path retain separate rows. Added and deleted paths are tracked individually so rename detection cannot discard an old entry point.

| Source | Branch | Head | Comparison base |
| --- | --- | --- | --- |
| A | `migration/qsec-mig-main-reconciliation-20261212` | `c947ddcf4e5d4b22a3d7b3167c2e7f3e29dff14e` | `d7a6f4fe83de9d4585b1456d17a5ea93c365dd11` |
| B | `migration/qsec-mig-retire-sonarcloud-codeql` | `8fee41d466a87e37aeb7975e98608410d92a84af` | `393669485fa9c90855882c250579aecb3c927219` |
| C | `migration/qsec-main-sync-20261210` | `f5ffb0c4c516943ca7a4fd1fb9b09c34fc723c59` | `d75afbf2d070f68ee26e2df5a0e5feeadcc6ecfb` |
| D | `migration/qsec-product-coverage-qualification-20261210` | `a71f54fab746baf2bbdd2118f99f63a562244acb` | `393669485fa9c90855882c250579aecb3c927219` |
| E | `ci/qodana-native-coverage-20261106` | `3744b32bdc5dd049592157e17b0db6e93b4cd0e7` | `fa31ef432f2dbaaf9a154ba9f9eef709973832a2` |

| Source path | Sources | Source blob | Disposition | Destination or evidence needed |
| --- | --- | --- | --- | --- |
| `.github/workflows/ci.yml` | E | `12e2e1f10ab6` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `.github/workflows/codeql.yml` | A, B, C, D | Deleted | Obsolete | #2633, #3354 and #3453. Keep historical source and findings. |
| `.github/workflows/codeql.yml` | E | `1f08485cff92` | Obsolete | #2633, #3354 and #3453. Keep historical source and findings. |
| `.github/workflows/composer-functional-typecheck.yml` | E | `8ee11dbead26` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `.github/workflows/coverage-quality.yml` | A, B, C, D | `4499c6537a30` | Requires qualification | #2633 owns parity with the active independent producers. |
| `.github/workflows/documentation-integrity.yml` | E | `6d0a4a82bee0` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `.github/workflows/frontend-static-analysis.yml` | A | `494a1fa2ade8` | Requires qualification | #2670 and #3050 own current-base lint evidence and accepted ceilings. |
| `.github/workflows/frontend-static-analysis.yml` | B, D | `4e9e3566c5f2` | Requires qualification | #2670 and #3050 own current-base lint evidence and accepted ceilings. |
| `.github/workflows/frontend-static-analysis.yml` | C | `c67ea10cf83a` | Requires qualification | #2670 and #3050 own current-base lint evidence and accepted ceilings. |
| `.github/workflows/functional-validation.yml` | E | `c96b481cd8ba` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `.github/workflows/legacy-name-guard.yml` | E | `0b3259855430` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `.github/workflows/licensed-real-backend-acceptance.yml` | E | `265c00b5de3c` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `.github/workflows/main-build-artifacts.yml` | E | `202d8ba02fb2` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `.github/workflows/main-validation.yml` | E | `4b2d918e88f6` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `.github/workflows/node-toolchain-preflight.yml` | E | `bfef1a1e0c35` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `.github/workflows/osv-scanner.yml` | E | `8bddc5c72881` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `.github/workflows/product-coverage-quality.yml` | A | `b1b7f6d6b0fd` | Deferred | #2633 owns the held multi-provider policy and gate. |
| `.github/workflows/product-coverage-quality.yml` | B | `fd55af3f8b01` | Deferred | #2633 owns the held multi-provider policy and gate. |
| `.github/workflows/qodana_cloud_quality.yml` | E | `791f8df0e9c4` | Obsolete | Owner-confirmed external service shutdown under #2633. Preserve historical evidence. |
| `.github/workflows/qodana_trusted_gate.yml` | E | `592d41f74a53` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `.github/workflows/qodana-cli-acquisition.yml` | A, B, C, D | `c175363810ed` | Integrated | Exact blob at the compared Main path. |
| `.github/workflows/qodana-signed-shadow.yml` | E | `2f04529aae59` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `.github/workflows/qsec-product-coverage-qualification.yml` | D | `0af6e797faa9` | Requires qualification | #2633 owns parity with the active independent producers. |
| `.github/workflows/qsec-product-coverage-requalification.yml` | A | `fb088e780789` | Deferred | #2633 owns the held multi-provider policy and gate. |
| `.github/workflows/qsec-retirement-qualification.yml` | A | `becf0b40912f` | Deferred | #2633 owns the held multi-provider policy and gate. |
| `.github/workflows/qsec-retirement-qualification.yml` | B | `a1d5fdebf868` | Deferred | #2633 owns the held multi-provider policy and gate. |
| `.github/workflows/qsec-retirement-qualification.yml` | C | `e3b92758729a` | Deferred | #2633 owns the held multi-provider policy and gate. |
| `.github/workflows/qsec-retirement-qualification.yml` | D | `3918eed3b8ee` | Deferred | #2633 owns the held multi-provider policy and gate. |
| `.github/workflows/real-backend-p0-preflight.yml` | E | `1bb02e7dacfa` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `.github/workflows/security-misconfiguration.yml` | E | `4777226019f9` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `.github/workflows/socket-dependency-security.yml` | E | `3010ce5c05e5` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `.github/workflows/sonarcloud-ci.yml` | A, B, C, D | Deleted | Obsolete | #2633, #3354 and #3453. Keep historical source and findings. |
| `.github/workflows/sonarcloud-ci.yml` | E | `9ecaf2c4fab1` | Obsolete | #2633, #3354 and #3453. Keep historical source and findings. |
| `.github/workflows/thread-functional-typecheck.yml` | E | `d2292a1731f7` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `.github/workflows/trivy-repository.yml` | E | `501061415e9b` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `.github/workflows/workflow-static-analysis.yml` | A | `f8140f7a1e3a` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `.github/workflows/workflow-static-analysis.yml` | B, C, D | `b27f095c7c97` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `.github/workflows/workflow-static-analysis.yml` | E | `e1e8f4431ba4` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `docs/ci/dependency-update-fastlane.md` | A, B, C, D | `42500c88be06` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `docs/ci/dependency-update-fastlane.md` | E | `7e3df38f2daf` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `docs/ci/documentation-integrity.md` | E | `126c354a2424` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `docs/ci/github-action-pinning.md` | E | `ad3dcf299939` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `docs/ci/playwright-shard-source-identity.md` | E | `578d2a1c2e73` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `docs/ci/playwright-shard-trial-contract.md` | E | `1e79dbc4dee7` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `docs/ci/security-artifact-single-owner.md` | E | `c98dbb05b255` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `governance/github-actions-allowlist.json` | A | `e5b057dc7e39` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `governance/github-actions-allowlist.json` | B, C, D | `9abab282bf39` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `governance/github-actions-allowlist.json` | E | `5f8c248a43dc` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `governance/native-coverage-evidence.json` | A, B, C, D | `0b73d1b07db5` | Integrated | Exact blob on the verification integration branch. Main promotion is separate. |
| `governance/python-sast-closure-candidate.json` | A, B, C, D | `01f4a024696c` | Requires qualification | #2633 owns distribution, notices and analyzer value. |
| `governance/python-sast-native-free-build-tools-candidate.json` | A, B | `d318f026f30d` | Requires qualification | #2633 owns distribution, notices and analyzer value. |
| `governance/python-sast-native-free-source-candidate.json` | A, B | `e40013a991dc` | Requires qualification | #2633 owns distribution, notices and analyzer value. |
| `governance/python-sast-review-candidate.json` | A, B | `af0e49dedf63` | Requires qualification | #2633 owns distribution, notices and analyzer value. |
| `governance/python-sast-review-candidate.json` | C, D | `fe0ee0bc6b7e` | Requires qualification | #2633 owns distribution, notices and analyzer value. |
| `governance/python-sast-wheel-candidate.json` | A, B, C, D | `96ffe5eba83c` | Requires qualification | #2633 owns distribution, notices and analyzer value. |
| `governance/quality-analysis-scope.properties` | A, B, C, D | `2a1459536007` | Deferred | #2633 owns the held multi-provider policy and gate. |
| `governance/quality-shadow-policy.json` | A, B, C, D | `fd1e73dfc402` | Deferred | #2633 owns the held multi-provider policy and gate. |
| `governance/sdk-security-inventory.json` | A | `dfcce72a7e8f` | Requires qualification | #2633 owns distribution, notices and analyzer value. |
| `governance/sdk-security-inventory.json` | B, C, D | `e12d16b502a9` | Requires qualification | #2633 owns distribution, notices and analyzer value. |
| `governance/tool-license-registry.json` | A | `ecd4a1b09ba6` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `governance/tool-license-registry.json` | B | `ef585afdf38c` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `governance/tool-license-registry.json` | C, D | `e4184355e0f0` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `governance/workflow-trust-policy.json` | A | `48ca8747ab99` | Integrated | Exact blob at the compared Main path. |
| `governance/workflow-trust-policy.json` | B, C, D | `467981f29299` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `governance/workflow-trust-policy.json` | E | `77728abddfcd` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `scripts/ci/check-coglatas-rename.py` | A, B, C, D | `adc9fbf1df71` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `scripts/ci/check-publication-readiness.py` | A, B, C, D | `68a5dd7e02a8` | Integrated | Exact blob at the compared Main path. |
| `scripts/ci/check-workflow-trust-boundaries.rb` | A, B, C, D | `d4cdb7abd775` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `scripts/ci/compare-frontend-lint-archives.py` | A, B | `75d2d3d79469` | Integrated | Exact integration blob. Main #3488 (7b7351e29) includes the provenance-aware adaptation. |
| `scripts/ci/documentation_integrity.py` | E | `7e77ad160951` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/documentation-integrity-requirements.txt` | E | `f67db7b43103` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/evaluate_quality_shadow.py` | A, B, C, D | `4c7c6cc9f91b` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/frontend-runner-c8.json` | A, B, C, D | `53ddeb39f09c` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/inspect_native_libyaml.py` | A, B | `0797b123c158` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/inspect_python_sast_wheel.py` | A, B, C, D | `5e97536dca82` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/inspect_pyyaml_build_tools.py` | A, B | `5f77978503fe` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/inspect_pyyaml_source_candidate.py` | A, B | `2bcae7de3d00` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/inventory_changed_csharp_coverage.py` | A, B, C, D | `fe064b3d377b` | Integrated | Exact blob on the verification integration branch. Main promotion is separate. |
| `scripts/ci/inventory_changed_native_lines.py` | A | `249be776df53` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/inventory_changed_native_lines.py` | B, C, D | `8a451907de0c` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/inventory_exact_line_duplication.py` | A, B, C, D | `737769df7643` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/inventory_python_sast_closure.py` | A, B, C, D | `3d6427459d22` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/inventory_python_sast_review.py` | A, B | `801724119a65` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/inventory_python_sast_review.py` | C, D | `0931bd63d745` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/inventory_sdk_security.py` | A | `8d2a7fc845f8` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/inventory_sdk_security.py` | B | `66cc9671eccd` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/inventory_sdk_security.py` | C, D | `ea0a502a73ee` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/package-pr-functional-runtime.sh` | E | `47401c4fa4ea` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `scripts/ci/parallel-lane-lib.sh` | E | `416d75550f59` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `scripts/ci/penpot-phase-evidence.mjs` | E | `f5a2b6573c92` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/qualify_frontend_runner_coverage.py` | A, B, C, D | `f8da4bad7fc5` | Requires qualification | #2633 owns parity with the active independent producers. |
| `scripts/ci/qualify-sdk-security-analyzers.py` | A, B, C, D | `5d087b1b2ec8` | Requires qualification | #2633 owns distribution, notices and analyzer value. |
| `scripts/ci/report-frontend-lint-counts.py` | A, B, C, D | `0673a181480d` | Integrated | Exact blob at the compared Main path. |
| `scripts/ci/restore-main-build-artifacts.sh` | E | `e93201e1d0b0` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `scripts/ci/review-frontend-license-notices.py` | A | `6e8720607775` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/review-frontend-license-notices.py` | B | `a41f3915d87a` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/route-main-ci-changes.sh` | E | `81a9e4bbcfbd` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `scripts/ci/route-socket-dependency-scopes.py` | E | `88d9651c1e6a` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/run-frontend-parallel.sh` | E | `533400b213bf` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `scripts/ci/run-main-lint-control.py` | A, B, D | `db0bf5c8cc75` | Requires qualification | #2670 and #3050 own current-base lint evidence and accepted ceilings. |
| `scripts/ci/run-main-lint-control.py` | C | `731f4e2816bb` | Requires qualification | #2670 and #3050 own current-base lint evidence and accepted ceilings. |
| `scripts/ci/run-security-runtime-parallel.sh` | E | `7d5c72d4524e` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `scripts/ci/run-synthetic-logical-recovery.mjs` | A | `abae9dada14b` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `scripts/ci/run-synthetic-logical-recovery.mjs` | B | `e4850f9ecdcc` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `scripts/ci/sonar-python.coveragerc` | A, B, C, D | `56e76c1707ed` | Requires qualification | #2633 owns parity with the active independent producers. |
| `scripts/ci/sonar-python.coveragerc` | E | `24bfa7a0fc1e` | Requires qualification | #2633 owns parity with the active independent producers. |
| `scripts/ci/test_av_mig_runtime_cli.py` | E | `9eac5a872be0` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `scripts/ci/test_av_mig_runtime_reuse.py` | E | `2b34809b5401` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/test_setup_node_cache_policy.py` | E | `1bba6769615e` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/test-coglatas-rename.py` | A, B, C, D | `02720af3ab71` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `scripts/ci/test-compare-frontend-lint-archives.py` | A, B | `587474bf1ff4` | Integrated | Exact integration blob. Main #3488 (7b7351e29) includes the provenance-aware adaptation. |
| `scripts/ci/test-coverage-scope.py` | A, B, C, D | `cc32a63ea711` | Requires qualification | #2633 owns parity with the active independent producers. |
| `scripts/ci/test-exact-line-duplication.py` | A, B, C, D | `8ec4b96c9003` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/test-frontend-runner-coverage.py` | A, B, C, D | `cc93ce937b70` | Requires qualification | #2633 owns parity with the active independent producers. |
| `scripts/ci/test-functional-fast-gate.py` | E | `dbae66cbe127` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/test-inventory-sdk-security.py` | A | `3ba37be073c6` | Requires qualification | #2633 owns distribution, notices and analyzer value. |
| `scripts/ci/test-inventory-sdk-security.py` | B | `69d3e43c9dd6` | Requires qualification | #2633 owns distribution, notices and analyzer value. |
| `scripts/ci/test-inventory-sdk-security.py` | C, D | `7e20fd15d908` | Requires qualification | #2633 owns distribution, notices and analyzer value. |
| `scripts/ci/test-main-lint-control.py` | A, B, D | `307e4fee1645` | Requires qualification | #2670 and #3050 own current-base lint evidence and accepted ceilings. |
| `scripts/ci/test-main-lint-control.py` | C | `86cd89681bcc` | Requires qualification | #2670 and #3050 own current-base lint evidence and accepted ceilings. |
| `scripts/ci/test-main-runtime-artifact.py` | E | `75cd3f30a87c` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `scripts/ci/test-native-changed-coverage.py` | A, B, C, D | `b1ee6f55e506` | Requires adaptation | #3492 contains the verified producer namespace adaptation. |
| `scripts/ci/test-native-changed-lines.py` | A | `14272bf973f7` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/test-native-changed-lines.py` | B, C, D | `a95bf7fffb32` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/test-native-coverage-evidence.py` | A, B, C, D | `3e49864d488c` | Integrated | Exact blob on the verification integration branch. Main promotion is separate. |
| `scripts/ci/test-parallel-lane-lib.sh` | E | `34aa2c2902de` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/test-penpot-phase-evidence.mjs` | E | `0e56df9d2eb5` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/test-playwright-shard-interop.py` | E | `75669c99676c` | Integrated | Exact blob on the verification integration branch. Main promotion is separate. |
| `scripts/ci/test-product-coverage-evidence.py` | A | `892c286785d3` | Deferred | #2633 owns the held multi-provider policy and gate. |
| `scripts/ci/test-product-coverage-evidence.py` | B | `2ea22a98f74a` | Deferred | #2633 owns the held multi-provider policy and gate. |
| `scripts/ci/test-product-coverage-evidence.py` | D | `98f0510ac71f` | Deferred | #2633 owns the held multi-provider policy and gate. |
| `scripts/ci/test-publication-readiness.py` | A, B, C, D | `bf674b262131` | Integrated | Exact blob at the compared Main path. |
| `scripts/ci/test-python-sast-closure.py` | A, B, C, D | `a9dd124e758a` | Requires qualification | #2633 owns distribution, notices and analyzer value. |
| `scripts/ci/test-python-sast-review.py` | A, B | `8a81f27b2258` | Requires qualification | #2633 owns distribution, notices and analyzer value. |
| `scripts/ci/test-python-sast-review.py` | C, D | `54174090a6df` | Requires qualification | #2633 owns distribution, notices and analyzer value. |
| `scripts/ci/test-python-sast-wheel.py` | A, B, C, D | `a0cefddab559` | Requires qualification | #2633 owns distribution, notices and analyzer value. |
| `scripts/ci/test-pyyaml-build-tools.py` | A, B | `b95588803a44` | Requires qualification | #2633 owns distribution, notices and analyzer value. |
| `scripts/ci/test-pyyaml-source-candidate.py` | A, B | `184d4407a79c` | Requires qualification | #2633 owns distribution, notices and analyzer value. |
| `scripts/ci/test-qualify-sdk-security-analyzers.py` | A, B, C, D | `1a6af0bd04cc` | Requires qualification | #2633 owns distribution, notices and analyzer value. |
| `scripts/ci/test-quality-shadow.py` | A, B, C, D | `3802117256d3` | Deferred | #2633 owns the held multi-provider policy and gate. |
| `scripts/ci/test-report-frontend-lint-counts.py` | A, B, C, D | `242b7af5befd` | Integrated | Exact blob at the compared Main path. |
| `scripts/ci/test-review-frontend-license-notices.py` | A | `eeb604df618c` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/test-route-main-ci-changes.sh` | E | `c5c428ed45a9` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `scripts/ci/test-route-socket-dependency-scopes.py` | E | `0a06aa02de55` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/test-security-artifact-single-owner.py` | E | `d74c32d2c54c` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/test-security-runtime-prebuilt.py` | E | `904bbe8de0a3` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/test-security-scanner-role-timing.sh` | E | `34b30cb4b8e4` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `scripts/ci/test-sonar-python-process-coverage.py` | A | `090483cb321f` | Requires qualification | #2633 owns parity with the active independent producers. |
| `scripts/ci/test-sonar-python-process-coverage.py` | B, C, D | `1bd61194456a` | Requires qualification | #2633 owns parity with the active independent producers. |
| `scripts/ci/test-sonar-python-process-coverage.py` | E | `a38861b69fd6` | Requires qualification | #2633 owns parity with the active independent producers. |
| `scripts/ci/test-sonarcloud-routing.py` | A, B, C, D | Deleted | Requires qualification | #2633 owns parity with the active independent producers. |
| `scripts/ci/test-workflow-trust-boundaries.rb` | A, B, C, D | `6f525abdc25b` | Integrated | Exact blob at the compared Main path. |
| `scripts/ci/verify_native_coverage_evidence.py` | A, B, C, D | `62717a196ebb` | Integrated | Exact blob on the verification integration branch. Main promotion is separate. |
| `scripts/ci/verify_product_coverage_evidence.py` | A | `c4e62049b2b8` | Requires qualification | #2633 owns parity with the active independent producers. |
| `scripts/ci/verify_product_coverage_evidence.py` | B, D | `2458b75ae9c8` | Requires qualification | #2633 owns parity with the active independent producers. |
| `scripts/ci/verify_security_misconfiguration_sarif.py` | E | `79ad5a9584e0` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `tests/ci/os-portability-contract.node-test.mjs` | A, B, C, D | `63c29214ac5b` | Requires qualification | Same path has later or independent content. Verify behavior before recovery. |
| `tests/ci/test_documentation_integrity.py` | E | `d9277f9d41f5` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `tests/ci/test_qodana_artifact_provenance.py` | E | `9a03f33e3549` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `tests/ci/test_qodana_cloud_send_preflight.py` | E | `fb178f0e7882` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `tests/ci/test_qodana_sarif_parity.py` | E | `9e074e7abda5` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `tests/ci/test_qodana_shadow_signature.py` | E | `e749bc63cc11` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `tests/ci/test_qodana_shadow_workflow.py` | E | `e7fda4671741` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `tests/ci/test_qodana_signed_subject.py` | E | `9ff6ec59bd5c` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `tests/ci/test_security_integration_workflow_triggers.py` | E | `b57c163d9c4f` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |
| `tests/ci/test_security_misconfiguration_sarif.py` | E | `1504afd5dc6e` | Requires adaptation | Compare against renamed or independently implemented infrastructure before proposing recovery. |

Reproduce the input roster with `git diff --no-renames --name-only BASE HEAD -- .github/workflows scripts/ci tests/ci governance docs/ci` for each pinned source. Use `git ls-tree -r REVISION` to compare source and destination blobs.
