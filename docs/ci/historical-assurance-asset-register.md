# Historical assurance and optimization assets

Tracking issue #3348 owns this reconciliation. This register covers workflow, CI script, UI test, CI test and CI documentation paths in the pinned branches below. It supplements [the quality migration verification asset register](quality-migration-asset-register.md). Coverage is limited to the listed branch/path inventory.

`SecurityTestImplimation` is the source of #1502. It remains explicitly no-merge. This register authorizes no scanner reactivation or diagnostic promotion.

Main baseline is `4bd0827404e705c50e6b4bc5c4e1f7e19594a7fd`. Verification integration baseline is `fbcb04b4f60133c34314a48fecb7e8357aaa5ba6`. Exact blob matches establish asset presence at the pinned destination. Divergent and missing paths remain open for focused comparison.

| Source | Branch | Head | Comparison base |
| --- | --- | --- | --- |
| 1 | `SecurityTestImplimation` | `c754fcc9dc0d271f0984a447826af969cb77a129` | `d7a6f4fe83de9d4585b1456d17a5ea93c365dd11` |
| 2 | `ci/security-assurance-baseline-20261106` | `4ba7f9c370fa0c9ebc461aa26ca5601e59bcb5a5` | `9f4966850b36beb5e17de904125629188e6a68da` |
| 3 | `ci/assurance-continuation-20261106` | `bab311fd54b95f2ccac6d4e8e45504fd664c5f0d` | `fa31ef432f2dbaaf9a154ba9f9eef709973832a2` |
| 4 | `ci/functional-case-reconciliation-20261106` | `114e48914e265f29685286864aa5e467d77bcfc8` | `fa31ef432f2dbaaf9a154ba9f9eef709973832a2` |
| 5 | `ci-opt/playwright-shard-reconcile-20261103` | `047e614246967449be4354b32ff309b8f97205c9` | `9f4966850b36beb5e17de904125629188e6a68da` |
| 6 | `ci-opt/verified-pr-ci-profiling-20261104` | `bafb2db647594f0d7e80d5123e7a374df040c550` | `5dda2b0fcf597f015fdbab3bb1f550d24881d72b` |
| 7 | `ci/d10-artifact-provenance-20261106` | `4ad2ac2df97caaebfc4aa45b080c50856dcd208c` | `fa31ef432f2dbaaf9a154ba9f9eef709973832a2` |
| 8 | `ci/d10-capture-admission-candidate-20261106` | `ebc2d1f1449bade4fe7f97de83168f24cf5d7f0f` | `fa31ef432f2dbaaf9a154ba9f9eef709973832a2` |

| Source path | Sources | Source blob | Disposition | Destination or evidence needed |
| --- | --- | --- | --- | --- |
| `.github/workflows/action-pin-structure-advisory.yml` | 1, 2, 5 | `1164a83b1f81` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `.github/workflows/architecture-contract-advisory.yml` | 1, 2, 5 | `ae85312adbd1` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `.github/workflows/ci.yml` | 1 | `728b67fd4001` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `.github/workflows/ci.yml` | 2 | `2050c95b57ed` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `.github/workflows/ci.yml` | 3, 4, 7, 8 | `12e2e1f10ab6` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `.github/workflows/ci.yml` | 5 | `1c453ae6907c` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `.github/workflows/ci.yml` | 6 | `135d8c4f127a` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `.github/workflows/codeql.yml` | 1, 2, 3, 4, 5, 6, 7, 8 | `1f08485cff92` | Obsolete | Retired external workflow. Preserve historical source and evidence under #2633. |
| `.github/workflows/composer-functional-typecheck.yml` | 1, 2, 3, 4, 5, 6, 7, 8 | `8ee11dbead26` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `.github/workflows/documentation-integrity.yml` | 1, 2, 5 | `19bea4a3f0d3` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `.github/workflows/documentation-integrity.yml` | 3, 4, 6, 7, 8 | `6d0a4a82bee0` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `.github/workflows/external-pr-approval-evaluator.yml` | 1 | `c2409c455be5` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `.github/workflows/functional-validation.yml` | 1, 2, 3, 4, 5, 6, 7, 8 | `c96b481cd8ba` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `.github/workflows/legacy-name-guard.yml` | 1 | `72c8b6dfc60f` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `.github/workflows/legacy-name-guard.yml` | 2, 3, 4, 5, 6, 7, 8 | `0b3259855430` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `.github/workflows/licensed-real-backend-acceptance.yml` | 1, 2, 3, 4, 5, 6, 7, 8 | `265c00b5de3c` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `.github/workflows/main-build-artifacts.yml` | 1, 2, 3, 4, 5, 6, 7, 8 | `202d8ba02fb2` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `.github/workflows/main-validation.yml` | 1 | `237ace8a3e1e` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `.github/workflows/main-validation.yml` | 2, 5 | `aee6704d991f` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `.github/workflows/main-validation.yml` | 3, 4, 6, 7, 8 | `4b2d918e88f6` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `.github/workflows/node-toolchain-preflight.yml` | 1, 2, 5 | `9b153d4837d9` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `.github/workflows/node-toolchain-preflight.yml` | 3, 4, 6, 7, 8 | `bfef1a1e0c35` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `.github/workflows/osv-scanner.yml` | 1, 2, 3, 4, 5, 6, 7, 8 | `8bddc5c72881` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `.github/workflows/projectide-compiler-immutability-advisory.yml` | 1, 2, 5 | `a0b8b68d668a` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `.github/workflows/projectide-compiler-immutability-historical-red.yml` | 1, 2, 5 | `4d5bbb0a5f74` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `.github/workflows/projectide-compiler-output-advisory.yml` | 1, 2, 5 | `1491bf731884` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `.github/workflows/projectide-draft-rename-advisory.yml` | 1, 2, 5 | `3c37235fcf4e` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `.github/workflows/projectide-history-advisory.yml` | 1, 2, 5 | `5a5acdc3d734` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `.github/workflows/projectide-inspector-composition-advisory.yml` | 1, 2, 5 | `2e78dc350c31` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `.github/workflows/projectide-obsolete-run-advisory.yml` | 1, 2, 5 | `c44d86468d6c` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `.github/workflows/projectide-private-lookup-advisory.yml` | 1 | `e25afab96109` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `.github/workflows/projectide-private-lookup-advisory.yml` | 2, 5 | `a0cb55e13b5b` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `.github/workflows/projectide-project-test-advisory.yml` | 1, 2, 5 | `710a325f8210` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `.github/workflows/projectide-project-test-web-advisory.yml` | 1, 2, 5 | `39e3ed530779` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `.github/workflows/projectide-reference-cache-advisory.yml` | 1, 2, 5 | `5db08838e391` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `.github/workflows/projectide-regional-host-advisory.yml` | 1, 2, 5 | `559252d342ae` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `.github/workflows/projectide-regional-observation-advisory.yml` | 1, 2, 5 | `8ed96e48abbe` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `.github/workflows/projectide-resharper-premerge-advisory.yml` | 1, 2, 5 | `3685fb6f0602` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `.github/workflows/projectide-run-comparison-advisory.yml` | 1, 2, 5 | `e5d8f3977944` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `.github/workflows/projectide-run-comparison-web-advisory.yml` | 1, 2, 5 | `fbff9245aa49` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `.github/workflows/projectide-scenario-core-advisory.yml` | 1, 2, 5 | `3b426c48c7d1` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `.github/workflows/projectide-semantic-index-advisory.yml` | 1, 2, 5 | `85d830e9f634` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `.github/workflows/projectide-semantic-index-viewmodel-advisory.yml` | 1, 2, 5 | `52c5959bb68d` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `.github/workflows/projectide-semantic-index-web-advisory.yml` | 1, 2, 5 | `c0a337ed66f5` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `.github/workflows/projectide-symbol-cache-advisory.yml` | 1, 2, 5 | `7cdeb136c4b7` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `.github/workflows/projectide-test-discovery-advisory.yml` | 1, 2, 5 | `9298e3bed5fd` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `.github/workflows/projectide-trace-profile-advisory.yml` | 1, 2, 5 | `55771a0b0a7c` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `.github/workflows/qodana_cloud_quality.yml` | 1, 2, 3, 4, 5, 6, 7, 8 | `791f8df0e9c4` | Obsolete | Retired external workflow. Preserve historical source and evidence under #2633. |
| `.github/workflows/qodana_trusted_gate.yml` | 1 | `e01bf99c81dd` | Requires qualification | #2633 owns repository-side migration and historical findings. |
| `.github/workflows/qodana_trusted_gate.yml` | 2, 3, 4, 5, 6, 7, 8 | `592d41f74a53` | Requires qualification | #2633 owns repository-side migration and historical findings. |
| `.github/workflows/qodana-signed-shadow.yml` | 1, 2, 5 | `71936b8fdba5` | Requires qualification | #2633 owns repository-side migration and historical findings. |
| `.github/workflows/qodana-signed-shadow.yml` | 3, 4, 6, 7, 8 | `2f04529aae59` | Requires qualification | #2633 owns repository-side migration and historical findings. |
| `.github/workflows/real-backend-p0-preflight.yml` | 1, 2, 3, 4, 5, 6, 7, 8 | `1bb02e7dacfa` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `.github/workflows/resharper_pr.yml` | 1 | `63e397701f4f` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `.github/workflows/resharper_pr.yml` | 2, 5 | `1b41ab2b5268` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `.github/workflows/security-misconfiguration.yml` | 1, 2, 5 | `b4ad29f7f3bf` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `.github/workflows/security-misconfiguration.yml` | 3, 4, 6, 7, 8 | `4777226019f9` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `.github/workflows/socket-dependency-security.yml` | 1, 2, 5 | `0b2f1419eb12` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `.github/workflows/socket-dependency-security.yml` | 3, 4, 6, 7, 8 | `3010ce5c05e5` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `.github/workflows/sonarcloud-ci.yml` | 1 | `888db9a3dd09` | Obsolete | Retired external workflow. Preserve historical source and evidence under #2633. |
| `.github/workflows/sonarcloud-ci.yml` | 2, 5 | `c075e9fd3e04` | Obsolete | Retired external workflow. Preserve historical source and evidence under #2633. |
| `.github/workflows/sonarcloud-ci.yml` | 3, 4, 7, 8 | `12e5b0d98ba4` | Obsolete | Retired external workflow. Preserve historical source and evidence under #2633. |
| `.github/workflows/sonarcloud-ci.yml` | 6 | `7712c77ac1c9` | Obsolete | Retired external workflow. Preserve historical source and evidence under #2633. |
| `.github/workflows/thread-functional-typecheck.yml` | 1, 2, 3, 4, 5, 6, 7, 8 | `d2292a1731f7` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `.github/workflows/trivy-repository.yml` | 1, 2, 3, 4, 5, 6, 7, 8 | `501061415e9b` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `.github/workflows/workflow-static-analysis.yml` | 1, 2, 5 | `dd93d2aa77a6` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `.github/workflows/workflow-static-analysis.yml` | 3, 4, 6, 7, 8 | `e1e8f4431ba4` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `docs/ci/actor-admission-diagnostics.md` | 1, 2, 5 | `4310655f615c` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `docs/ci/architecture-archive-bytes.md` | 1, 2, 5 | `9b45a0df90b2` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `docs/ci/architecture-contract-advisory.md` | 1, 2, 5 | `532498623a27` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `docs/ci/architecture-evidence-pair.md` | 1, 2, 5 | `8de8c7f3fb47` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `docs/ci/architecture-github-metadata-witness.md` | 1, 2, 5 | `bb90f2f9c79d` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `docs/ci/architecture-source-native-parity.md` | 1, 2, 5 | `27ede409da8a` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `docs/ci/architecture-source-roster.md` | 1, 2, 5 | `73a2c2d704de` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `docs/ci/d10-artifact-provenance.md` | 7 | `7dd8974f5ffe` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `docs/ci/d10-capture-shadow/admission.json` | 8 | `2219f6f7edd1` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `docs/ci/d10-capture-shadow/playwright-shadow-capture-reporter.mjs.proposed` | 8 | `03453ad48822` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `docs/ci/d10-capture-shadow/playwright-shadow.config.ts.proposed` | 8 | `be787a35e4a5` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `docs/ci/d10-capture-shadow/producer-workflow.yml.disabled` | 8 | `3d735320d0af` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `docs/ci/d10-capture-shadow/README.md` | 8 | `d19d4a3841f5` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `docs/ci/d10-capture-shadow/workflow.yml.disabled` | 8 | `886a40526e70` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `docs/ci/documentation-integrity.md` | 1, 2, 3, 4, 5, 6, 7, 8 | `126c354a2424` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `docs/ci/github-action-pinning.md` | 1 | `fade183473d6` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `docs/ci/github-action-pinning.md` | 2, 5 | `f67ab9ecd982` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `docs/ci/playwright-shard-evidence-reconciliation.md` | 5 | `6c06229216bb` | Requires adaptation | #3502 owns native sharding and existing browser evidence compatibility. |
| `docs/ci/playwright-shard-source-identity.md` | 1, 2, 3, 4, 5, 6, 7, 8 | `578d2a1c2e73` | Requires adaptation | #3502 owns native sharding and existing browser evidence compatibility. |
| `docs/ci/playwright-shard-trial-contract.md` | 1, 2, 3, 4, 5, 6, 7, 8 | `1e79dbc4dee7` | Requires adaptation | #3502 owns native sharding and existing browser evidence compatibility. |
| `docs/ci/playwright-source-applicability.md` | 1, 2, 5 | `e3e2fc67c8a1` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `docs/ci/playwright-static-source-discovery.md` | 1, 2, 5 | `e6a08d1b6003` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `docs/ci/pr-ci-job-profile.md` | 6 | `b4e4856cb83a` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `docs/ci/projectide-resharper-premerge-evidence.md` | 1, 2, 5 | `51125ccee75d` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `docs/ci/security-artifact-single-owner.md` | 1, 2, 3, 4, 5, 6, 7, 8 | `c98dbb05b255` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/architecture_advisory.py` | 1 | `4618ee58a1bd` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/architecture_advisory.py` | 2, 5 | `3aa5be086e86` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/architecture_archive_bytes.py` | 1, 2, 5 | `4a408e8d0684` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/architecture_evidence_pair.py` | 1, 2, 5 | `dd34675241fa` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/architecture_github_metadata.py` | 1, 2, 5 | `008780bc49a7` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/architecture_source_native_parity.py` | 1 | `dac64cd0e206` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/architecture_source_native_parity.py` | 2, 5 | `1c758a94c0e8` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/architecture_source_roster.py` | 1, 2, 5 | `f5a4c53ca21e` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/cleanup-pr-ci-resources.sh` | 1, 2, 5 | `6d5d6f6bee89` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/collect-image-keyboard-observations.mjs` | 1, 2, 5 | `a58534459fbb` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/d10_provenance.py` | 7 | `9f72128995b7` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/d10_transport.py` | 7 | `236036accab9` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/documentation_integrity.py` | 1, 2, 3, 4, 5, 6, 7, 8 | `7e77ad160951` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/documentation-integrity-requirements.txt` | 1, 2, 3, 4, 5, 6, 7, 8 | `f67db7b43103` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/github_action_pins.py` | 2, 5 | `090ecf276625` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/github_action_yaml_structure.rb` | 1, 2, 5 | `6f2680aa81e4` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/package-pr-functional-runtime.sh` | 1 | `d89ed6027b3c` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/package-pr-functional-runtime.sh` | 2, 3, 4, 5, 6, 7, 8 | `47401c4fa4ea` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/parallel-lane-lib.sh` | 1 | `6191524afb8f` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/parallel-lane-lib.sh` | 2, 3, 4, 5, 6, 7, 8 | `416d75550f59` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/penpot-phase-evidence.mjs` | 1, 2, 3, 4, 5, 6, 7, 8 | `f5a2b6573c92` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/playwright_applicability_reconcile.py` | 1, 2, 5 | `c25f361e3d77` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/playwright_case_reconcile.py` | 4 | `3b1d495f4ccc` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/playwright_shard_reconcile.py` | 5 | `44fa338e9bb6` | Integrated | Exact blob on the verification integration branch. |
| `scripts/ci/playwright-source-applicability.mjs` | 1, 2, 5 | `992c672c7135` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/profile-pr-ci-jobs.py` | 6 | `fddd236bcbb3` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/projectide_obsolete_run_evidence.py` | 1, 2, 5 | `54baa46ae383` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/projectide_resharper_integration_gate.py` | 1, 2, 5 | `319112ff2be2` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/qualify-playwright-full-source-list.mjs` | 1 | `80feeda8784b` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/qualify-playwright-full-source-list.mjs` | 2, 5 | `c23f8931e1c7` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/required_check_contract.py` | 1 | `a2b013bf44ec` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/required_check_contract.py` | 2, 5 | `1546fbb89131` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/restore-main-build-artifacts.sh` | 1 | `ea49cad61040` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/restore-main-build-artifacts.sh` | 2, 3, 4, 5, 6, 7, 8 | `e93201e1d0b0` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/route-main-ci-changes.sh` | 1 | `a6e92f22f0af` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/route-main-ci-changes.sh` | 2, 5 | `6a18414bcc7a` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/route-main-ci-changes.sh` | 3, 4, 6, 7, 8 | `81a9e4bbcfbd` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/route-socket-dependency-scopes.py` | 1, 2, 3, 4, 5, 6, 7, 8 | `88d9651c1e6a` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/run-frontend-parallel.sh` | 1 | `252fc3ade8f6` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/run-frontend-parallel.sh` | 2, 3, 4, 5, 6, 7, 8 | `533400b213bf` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/run-security-runtime-parallel.sh` | 1 | `07c2617d35c2` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/run-security-runtime-parallel.sh` | 2, 3, 4, 5, 6, 7, 8 | `7d5c72d4524e` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/sec_arch_http_accounting.py` | 1 | `1aed5ebaeb12` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/sec_arch_reconcile.py` | 1, 2, 5 | `01d74e31f3d6` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/sec_arch_reconcile.py` | 7 | `6e0e3813112c` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/sec_arch_worker_accounting.py` | 1 | `419b6be70b9a` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/sec14_browser_evidence.py` | 1, 2, 5 | `67b944bec2df` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/specification_contract.py` | 1 | `db509bae8b12` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/test_architecture_archive_bytes.py` | 1, 2, 5 | `897d81dc2edc` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/test_architecture_evidence_pair.py` | 1, 2, 5 | `c1afe1a21036` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/test_architecture_github_metadata.py` | 1, 2, 5 | `b1da935087a1` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/test_architecture_source_native_parity.py` | 1, 2, 5 | `fdfae8bf5d5e` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/test_architecture_source_roster.py` | 1, 2, 5 | `663cde279950` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/test_av_mig_runtime_cli.py` | 1, 2, 5 | `079a2dac0c82` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/test_av_mig_runtime_cli.py` | 3, 4, 6, 7, 8 | `9eac5a872be0` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/test_av_mig_runtime_reuse.py` | 1, 2, 3, 4, 5, 6, 7, 8 | `2b34809b5401` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/test_d10_provenance.py` | 7 | `2b8097e8c92b` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/test_github_action_pins.py` | 1 | `0c17090b2fc0` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/test_github_action_pins.py` | 2, 5 | `59616c58ab8c` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/test_sec_arch_reconcile.py` | 1, 2, 5 | `d6d209cc7a20` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/test_setup_node_cache_policy.py` | 1, 2, 5 | `e0162fce0712` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/test_setup_node_cache_policy.py` | 3, 4, 6, 7, 8 | `1bba6769615e` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/test-frontend-execution-workflow.py` | 1 | `2de8c1e376ec` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/test-frontend-lane-evidence.py` | 1 | `574ddaee3843` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/test-functional-fast-gate.py` | 1, 2, 3, 4, 5, 6, 7, 8 | `dbae66cbe127` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/test-main-runtime-artifact.py` | 1 | `2b11964ac46f` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/test-main-runtime-artifact.py` | 2, 5 | `b99c3096eae1` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/test-main-runtime-artifact.py` | 3, 4, 6, 7, 8 | `75cd3f30a87c` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/test-mvp-a-required-a11y-tests.py` | 1 | `d71fdbd2345c` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/test-parallel-lane-lib.sh` | 1, 2, 3, 4, 5, 6, 7, 8 | `34aa2c2902de` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/test-penpot-phase-evidence.mjs` | 1, 2, 3, 4, 5, 6, 7, 8 | `0e56df9d2eb5` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/test-playwright-applicability-reconcile.py` | 1, 2, 5 | `fb5d044278d3` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/test-playwright-case-reconcile.py` | 4 | `7c23f092776e` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/test-playwright-shard-interop.py` | 1, 2, 3, 4, 5, 6, 7, 8 | `75669c99676c` | Integrated | Exact blob on the verification integration branch. |
| `scripts/ci/test-playwright-shard-reconcile.py` | 5 | `b6782c808413` | Integrated | Exact blob on the verification integration branch. |
| `scripts/ci/test-pr-ci-resource-cleanup.py` | 1, 2, 5 | `10551a1f2d19` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/test-profile-pr-ci-jobs.py` | 6 | `93e798d3d17e` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/test-required-check-workflow-gates.py` | 1 | `127bc101c09b` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/test-required-pr-checks.py` | 1 | `0f055b071db1` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/test-required-pr-checks.py` | 2, 5 | `0452535cee64` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/test-route-main-ci-changes.sh` | 1 | `05cc203de982` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/test-route-main-ci-changes.sh` | 2, 5 | `e1ff3c5bde04` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/test-route-main-ci-changes.sh` | 3, 4, 6, 7, 8 | `c5c428ed45a9` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/test-route-socket-dependency-scopes.py` | 1 | `fcf0c76b24b5` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/test-route-socket-dependency-scopes.py` | 2, 3, 4, 5, 6, 7, 8 | `0a06aa02de55` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/test-security-artifact-single-owner.py` | 1 | `33dc8d8715e8` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/test-security-artifact-single-owner.py` | 2, 3, 4, 5, 6, 7, 8 | `d74c32d2c54c` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/test-security-runtime-prebuilt.py` | 1, 2, 5 | `9ca3399893e5` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/test-security-runtime-prebuilt.py` | 3, 4, 6, 7, 8 | `904bbe8de0a3` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/test-security-scanner-role-timing.sh` | 1, 2, 5 | `bcb7ebb5eb95` | Requires qualification | #3236 and #3494 own the active timing evidence. |
| `scripts/ci/test-security-scanner-role-timing.sh` | 3, 4, 6, 7, 8 | `34b30cb4b8e4` | Requires qualification | #3236 and #3494 own the active timing evidence. |
| `scripts/ci/test-sonar-dotnet-coverage.py` | 1 | `8d8c8154049d` | Requires qualification | #2633 owns parity with the independent native producers. |
| `scripts/ci/test-sonar-python-process-coverage.py` | 1 | `424d71c3e0ed` | Requires qualification | #2633 owns parity with the independent native producers. |
| `scripts/ci/verify_sbom.py` | 1 | `7942e08b0bec` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `scripts/ci/verify_security_misconfiguration_sarif.py` | 1, 2, 3, 4, 5, 6, 7, 8 | `79ad5a9584e0` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `scripts/ci/workflow-trust-boundaries-lib.rb` | 1 | `a4bb1ae99629` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `tests/ci/pr-ci-profile-public-fixtures.json` | 6 | `36c1b8b242c0` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `tests/ci/test_architecture_advisory.py` | 1 | `4c857ec2f294` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `tests/ci/test_architecture_advisory.py` | 2, 5 | `3431217dfcaf` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `tests/ci/test_documentation_integrity.py` | 1, 2, 3, 4, 5, 6, 7, 8 | `d9277f9d41f5` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `tests/ci/test_projectide_obsolete_run_evidence.py` | 1, 2, 5 | `ff1906e5855a` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `tests/ci/test_projectide_resharper_integration_gate.py` | 1, 2, 5 | `02fe37c70bb5` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `tests/ci/test_qodana_artifact_provenance.py` | 1, 2, 3, 4, 5, 6, 7, 8 | `9a03f33e3549` | Requires qualification | #2633 owns repository-side migration and historical findings. |
| `tests/ci/test_qodana_cloud_send_preflight.py` | 1, 2, 3, 4, 5, 6, 7, 8 | `fb178f0e7882` | Requires qualification | #2633 owns repository-side migration and historical findings. |
| `tests/ci/test_qodana_sarif_parity.py` | 1, 2, 3, 4, 5, 6, 7, 8 | `9e074e7abda5` | Requires qualification | #2633 owns repository-side migration and historical findings. |
| `tests/ci/test_qodana_shadow_signature.py` | 1, 2, 3, 4, 5, 6, 7, 8 | `e749bc63cc11` | Requires qualification | #2633 owns repository-side migration and historical findings. |
| `tests/ci/test_qodana_shadow_workflow.py` | 1, 2, 3, 4, 5, 6, 7, 8 | `e7fda4671741` | Requires qualification | #2633 owns repository-side migration and historical findings. |
| `tests/ci/test_qodana_signed_subject.py` | 1, 2, 3, 4, 5, 6, 7, 8 | `9ff6ec59bd5c` | Requires qualification | #2633 owns repository-side migration and historical findings. |
| `tests/ci/test_release_browser_evidence.py` | 1, 2, 5 | `b602f103b17d` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `tests/ci/test_security_integration_workflow_triggers.py` | 1 | `354b7324bbf7` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `tests/ci/test_security_integration_workflow_triggers.py` | 2, 3, 4, 5, 6, 7, 8 | `b57c163d9c4f` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `tests/ci/test_security_misconfiguration_sarif.py` | 1, 2, 3, 4, 5, 6, 7, 8 | `1504afd5dc6e` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `tests/ci/test_security_schemathesis_bounded_evidence.py` | 1 | `88b5cad23522` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `tests/ci/test_security_schemathesis_bounded_evidence.py` | 2, 5 | `3c05696538c0` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `tests/ci/test_security_schemathesis_operation_identity.py` | 1, 2, 5 | `ef276f8cce5c` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `tests/ci/test_security_zap_risk_consistency.py` | 1, 2, 5 | `6a81d523015e` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `tests/ui/actor-replacement-runner.node-test.mjs` | 1 | `7ba12aefa89d` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `tests/ui/actor-replacement-runner.node-test.mjs` | 2, 5 | `36ff94ce7192` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `tests/ui/angular-smoke.spec.ts` | 1 | `166128738087` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `tests/ui/angular-smoke.spec.ts` | 2, 3, 4, 5, 6, 7, 8 | `4e6ff95f37da` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `tests/ui/file-image-viewport.spec.ts` | 1, 2, 5 | `0f3ed8d74b14` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `tests/ui/helpers/image-keyboard-observation.d.mts` | 1, 2, 5 | `24f8bd6d9723` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `tests/ui/helpers/image-keyboard-observation.mjs` | 1, 2, 5 | `8eec07379b03` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `tests/ui/image-keyboard-observation.node-test.mjs` | 1, 2, 5 | `8bced8ed6d95` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `tests/ui/penpot-phase-profile.node-test.mjs` | 1, 2, 3, 4, 5, 6, 7, 8 | `5c2521f28cd4` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `tests/ui/penpot-responsive.spec.ts` | 1, 2, 3, 4, 5, 6, 7, 8 | `97610ba9ad1c` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `tests/ui/playwright-case-capture.mjs` | 4 | `b2828c158132` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `tests/ui/playwright-case-capture.node-test.mjs` | 4 | `72c48600fc7d` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `tests/ui/playwright-full-source-list-reporter.mjs` | 1, 2, 5 | `8590a2d3b51a` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `tests/ui/playwright-full-source-list.node-test.mjs` | 1 | `0bb0ceeb3653` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `tests/ui/playwright-full-source-list.node-test.mjs` | 2, 5 | `9691ab9a0785` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `tests/ui/playwright-shard-capture.mjs` | 1, 2, 3, 4, 5, 6, 7, 8 | `398e2c624267` | Integrated | Exact blob on the verification integration branch. |
| `tests/ui/playwright-shard-capture.node-test.mjs` | 1, 2, 3, 4, 5, 6, 7, 8 | `f5776a7fa3b9` | Integrated | Exact blob on the verification integration branch. |
| `tests/ui/playwright-shard-evidence.mjs` | 1, 2, 5 | `575e32bb0110` | Integrated | Exact blob on the verification integration branch. |
| `tests/ui/playwright-shard-evidence.mjs` | 3, 6, 7, 8 | `70ece17b96b7` | Requires adaptation | #3502 owns native sharding and existing browser evidence compatibility. |
| `tests/ui/playwright-shard-evidence.mjs` | 4 | `506ed8e4a1e6` | Requires adaptation | #3502 owns native sharding and existing browser evidence compatibility. |
| `tests/ui/playwright-shard-evidence.node-test.mjs` | 1, 2, 3, 4, 5, 6, 7, 8 | `7afa11026fc3` | Requires adaptation | #3502 owns native sharding and existing browser evidence compatibility. |
| `tests/ui/playwright-source-applicability-reporter.mjs` | 1, 2, 5 | `de111686ebde` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `tests/ui/playwright-source-applicability.node-test.mjs` | 1, 2, 5 | `be6176353002` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `tests/ui/run-angular-playwright.mjs` | 1 | `68a8f731f853` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `tests/ui/run-angular-playwright.mjs` | 2, 5 | `8be23859ee82` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `tests/ui/run-angular-playwright.mjs` | 3, 4, 6, 7, 8 | `720f1fdfb49e` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `tests/ui/run-real-backend-actor-replacement.mjs` | 1 | `10417f68adc8` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `tests/ui/run-real-backend-actor-replacement.mjs` | 2, 5 | `47471de82189` | Requires qualification | Compare current same-path behavior and accepted replacements. |
| `tests/ui/settled-scroll-position.node-test.mjs` | 1, 2, 3, 4, 5, 6, 7, 8 | `192b93092436` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `tests/ui/settled-scroll-position.ts` | 1, 2, 3, 4, 5, 6, 7, 8 | `5df75bdaae2b` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `tests/ui/static-playwright-protected-launcher.node-test.mjs` | 1, 2, 3, 4, 5, 6, 7, 8 | `5f67ee20836a` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `tests/ui/static-playwright-shard.mjs` | 1, 2, 3, 4, 5, 6, 7, 8 | `4a33f58510fc` | Requires adaptation | #3502 owns native sharding and existing browser evidence compatibility. |
| `tests/ui/static-playwright-shard.node-test.mjs` | 1, 2, 3, 4, 5, 6, 7, 8 | `677d56b2172d` | Requires adaptation | #3502 owns native sharding and existing browser evidence compatibility. |
| `tests/ui/static-playwright-workers.mjs` | 1 | `d19ec9b2711e` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `tests/ui/static-playwright-workers.mjs` | 2, 3, 4, 5, 6, 7, 8 | `209a3b95f703` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `tests/ui/static-playwright-workers.node-test.mjs` | 1 | `32e4623b0b0e` | Requires adaptation | Identify the current destination or equivalent before porting. |
| `tests/ui/static-playwright-workers.node-test.mjs` | 2, 3, 4, 5, 6, 7, 8 | `30a20892346c` | Requires adaptation | Identify the current destination or equivalent before porting. |

Reproduce the input roster with `git diff --no-renames --name-only BASE HEAD -- .github/workflows scripts/ci tests/ui tests/ci docs/ci`. Compare source and destination blobs with `git ls-tree -r REVISION`.
