# Selected active PR branch label dependency audit

On 2026-12-23 UTC, inspected the head commit of 60 open PR branches selected
for CI, integration, ProjectIDE, and security-related branch names. For each
commit, `git grep -n -i -E` searched `.github`, `scripts`, and `governance`
for these six literal names: `Do-Not-Merge`, `ci-axe-single-frame-shadow`,
`ci-penpot-phase-profile`, `ci-security-prebuilt-shadow`,
`ci-static-asset-cache-shadow`, and `polling-only`.

The search completed without command errors. Seventeen PR heads contained a
literal `ci-penpot-phase-profile` reference; one also contained
`ci-axe-single-frame-shadow`. The selector uses occur in CI workflow code.
These labels must remain compatible until all consumers are migrated and
verified. No matches for the other four names in these selected paths and
snapshots do not prove that the labels are unused.

Coverage excludes other active branches, dynamically generated names, other
repository paths, GitHub Projects, ruleset details unavailable to the current
integration, and external systems. Branch heads may have changed after this
snapshot. No label deletion or migration is justified by this report alone.

| PR | Head branch | Head SHA | Literal matching lines |
| --- | --- | --- | ---: |
| #1399 | `test/sec17-private-member-revoke-20261025` | `2a35e13cf5988912e3df867ce018fc8a29cb88c6` | 0 |
| #1459 | `test/sec15-restler-compile-20261027` | `99b0be35f564215e8a53b0b597362cd0bc0dc1a6` | 0 |
| #1502 | `SecurityTestImplimation` | `c754fcc9dc0d271f0984a447826af969cb77a129` | 1 |
| #1565 | `ci/axe-single-frame-shadow-20261030` | `539ff038dc4be090b484dee9e23c5b7c13d88651` | 2 |
| #1599 | `ci/sonar-actor-measurement` | `59e1b02bca993a2317cd9e4634ae58e4e4118ddb` | 0 |
| #1610 | `test/council-channel-invite-20261101` | `43cda37f0f4959b9a02161c890369ae09f11faa0` | 1 |
| #1619 | `test/council-message-retry-20261101` | `61cba56793b0f5e7fc65e88a1f55d6286fa6600b` | 1 |
| #1622 | `test/council-observer-runtime-20261101` | `0ee545e1246c997935fe74cb0b3b115956d8eb54` | 1 |
| #1627 | `test/council-gcp-loopback-20261101` | `8ee9a78bfff1229048277a23f033b0abc54e8557` | 1 |
| #1630 | `test/council-audit-identity-20261101` | `2981eb8910b00bbe5b7fc593bc964baa7f8be259` | 1 |
| #1632 | `test/council-real-backend-native-coverage-20261101` | `88ffeb75a5363e1b411557f164de95a0e2c98bed` | 1 |
| #1680 | `ci-opt/playwright-shard-reconcile-20261103` | `047e614246967449be4354b32ff309b8f97205c9` | 1 |
| #1696 | `ci-opt/verified-pr-ci-profiling-20261104` | `bafb2db647594f0d7e80d5123e7a374df040c550` | 1 |
| #1738 | `ci/security-assurance-baseline-20261106` | `4ba7f9c370fa0c9ebc461aa26ca5601e59bcb5a5` | 1 |
| #1747 | `ci/assurance-continuation-20261106` | `bab311fd54b95f2ccac6d4e8e45504fd664c5f0d` | 1 |
| #1749 | `ci/qodana-native-coverage-20261106` | `3744b32bdc5dd049592157e17b0db6e93b4cd0e7` | 1 |
| #1755 | `ci/functional-case-reconciliation-20261106` | `114e48914e265f29685286864aa5e467d77bcfc8` | 1 |
| #1760 | `ci/d10-artifact-provenance-20261106` | `4ad2ac2df97caaebfc4aa45b080c50856dcd208c` | 1 |
| #1761 | `ci/d10-capture-admission-candidate-20261106` | `ebc2d1f1449bade4fe7f97de83168f24cf5d7f0f` | 1 |
| #2054 | `integration/recovery-qodana-completion-20261117` | `b692b181acb4a18a7af645e277528189a3c1f77d` | 0 |
| #2103 | `projectide/integration-20261031` | `616db2d253e6aa01e668bf3aedefc05b8531ccb9` | 0 |
| #2228 | `projectide/sonar-source-evidence-repair-2103` | `43c02f559db7f095766e67b82fc455c3383b2647` | 0 |
| #2229 | `projectide/sonar-m1-analysis-only-2103` | `cb064df93bad4257dbe9c94eeb4fca5dfdfec5f4` | 0 |
| #2263 | `projectide/ci-cancellation-1974-diagnostic-20261125` | `8d8d8d36ab11ddcde4041aec9c3929d7af6f1a2d` | 0 |
| #2309 | `projectide/ci-prospective-cancellation-20261128` | `f27efd274c1116afa907e5f1a4e656b0ad843cb6` | 0 |
| #2310 | `security/diagnostic-j17-windows-uia3-20261128` | `83fca49adaa4ffb6b689aeb5faec313f9ab8961b` | 1 |
| #2394 | `integration/aq-admission-current-code-statement` | `f3e23ec33b78baae0e85913266ea9ac4ed2e5dea` | 0 |
| #2427 | `ci/automerge-branch-update-and-all-ci-gate` | `9db5c79de10e0a9c64cfda932883dec5a75eb4d6` | 0 |
| #2431 | `integration/announcement-distribution-test-host` | `08c1b8360a9daedf1c59152bc6549fb5922a39f9` | 0 |
| #2435 | `integration/aq-synthetic-admission-queue` | `6bb5faeb76f163b1d41696f7974c7ff5e12d877a` | 0 |
| #2504 | `ci/mq06-security-build-reuse` | `09e87f039a3dd55183e67d0c835c0af890d30a87` | 0 |
| #2508 | `ci/mq09-monitoring-runbook` | `cd312255fb32f4aa0796962913e3362e03ba9e0a` | 0 |
| #2509 | `ci/mq08-frontend-artifact-transfer` | `8df7489d320ebbd864edb20c3df5057f53372a8c` | 0 |
| #2510 | `ci/mq07-policy-trial-plan` | `c677699d3e148bc5f74a644f060796a04504c31d` | 0 |
| #2511 | `ci/mq05-observation-comparison` | `cad23fb7d761fda4cc8e4b28e5ef8ab01d60cf75` | 0 |
| #2513 | `ci/mq05-penpot-phase-profile` | `9c584732e8e1211bbdb94c7556fb691bb93367f9` | 0 |
| #2514 | `ci/sonar-coverage-sharding-main-sync-20261203` | `a09a084f286ed48035cbd271d5bcd73ee7344b6f` | 0 |
| #2532 | `ci/sonar-coverage-sharding-template-fixtures-20261203` | `1e6c6f7b647e477b38b2fa7b5f4c4e4230d27091` | 0 |
| #2598 | `ci/sonar-coverage-sharding-main-sync-20261204` | `61f6148c3602b10718cbfba788f2a69998560ddc` | 0 |
| #2599 | `ci/mq06-security-runtime-phase-profile` | `6265f78fab4bd3cb5771aaf192c36de5fbe88397` | 0 |
| #2606 | `ci/mq03-osv-candidate-concurrency` | `aa1efd3f3e3024844d2b6fabacc8d12340b1125d` | 0 |
| #2839 | `integration/aq-foundation-qualification-20261213` | `721430e6781735172fa556346a3e5f7a1f5104ea` | 0 |
| #3068 | `integration/aq-forms-expansion` | `e43db544e0797917147497fcd0154db276f73638` | 0 |
| #3158 | `fix/ci-p0-artifact-compression-split-20261215` | `6a754ed7afcf9326049edccd46f522eada2773fe` | 0 |
| #3326 | `codex/3236-cancellable-security-execution` | `ef9c28864eca583bf92fe86dcf3514455431635f` | 0 |
| #3329 | `codex/3236-cancellable-frontend-execution` | `0e5cb8f8a9a87b7e3404d5b86f24c4e1ae609f6c` | 0 |
| #3345 | `codex/3236-combined-browser-and-supersession` | `d270b3604463e4cbad5fa35514334008e2564bb6` | 0 |
| #3372 | `codex/3236-actor-slim-runtime` | `09608cbbe413581b653bdc14932e260df02304c6` | 0 |
| #3416 | `codex/3236-nightly-producer-budget` | `5cb734931f6ec88d3692cec784841e7d1506a7e3` | 0 |
| #3460 | `codex/3236-event-draft-network-checkpoints` | `0bf3c43606cbe4fc856d77bef052e52264c0ae66` | 0 |
| #3466 | `codex/2633-parallel-native-coverage` | `188fbe9d90a6ada791603ecf54ec6df8ba496c1f` | 0 |
| #3468 | `codex/2633-retired-scanner-policy` | `51b67f75113129fe4c48fc24115a6108b0eba00b` | 0 |
| #3485 | `codex/3348-promote-audit-controls` | `edeab5fca6541c2ef252b84863f85845252eebae` | 0 |
| #3486 | `codex/3348-promote-angular-native-coverage` | `2aed3a18144c4b99e8d15744531443894652f4c4` | 0 |
| #3487 | `codex/3348-promote-windows-native-coverage` | `56e508c8e52864355e6a430195427753f30ce36c` | 0 |
| #3492 | `codex/3348-promote-native-coverage-evidence` | `43dea3fc2d1dd2ab65d8cd2bcdad9b9f04d43be1` | 0 |
| #3494 | `codex/3236-reject-ambiguous-timing-timestamps` | `6d767ba8a43878265da009600ac9539dc139698f` | 0 |
| #3497 | `codex/3236-manager-issue-response-observation` | `bd1ef5f1e4932ece8f0463c0a2ebd89f7fe6b84e` | 0 |
| #3502 | `codex/3348-trial-native-browser-shard-parity` | `6df8768a920db8ed10990f760ec566bfaa972e27` | 0 |
| #3517 | `ci/projectide-merge-queue-portable-20261223` | `c2d17f8290b04d441e40e36f49158a9adddc82cc` | 0 |

Examples of verified selectors:

- [Penpot selector on SecurityTestImplimation](https://github.com/Coglatate/Coglatas/blob/c754fcc9dc0d271f0984a447826af969cb77a129/.github/workflows/ci.yml#L1134).
- [Penpot and axe selectors on PR #1565 head](https://github.com/Coglatate/Coglatas/blob/539ff038dc4be090b484dee9e23c5b7c13d88651/.github/workflows/ci.yml#L986).
## Project and issue-type visibility

A GraphQL query on 2026-12-23 returned zero Projects V2 visible to this
integration on both the repository and the organization, with no further pages.
This does not cover inaccessible or personal Projects or external integrations.
The organization Issue Types query returned `FORBIDDEN`, and the main branch
protection REST endpoint returned HTTP 403. Issue Type policy and all branch
protection settings therefore remain unverified. The separate active rulesets
are not proof that every other policy source has been observed.
