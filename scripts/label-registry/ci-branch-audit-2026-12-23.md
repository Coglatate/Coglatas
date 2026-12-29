# Selected active PR `ci` selector audit

On 2026-12-23 UTC, a literal `git grep -F` search for
`github.event.label.name == 'ci'` examined `.github/workflows` at 60 selected
open PR head snapshots previously enumerated in PR #3522. All 60 searches
completed without command errors. 13 heads contained 192 matching lines.

The result supports retaining the legacy `ci` label as an operational
compatibility selector. It is not evidence that branches without a literal
match, dynamically constructed references, all other branches, Projects or
external consumers are independent of the label. Head commits can change.

| PR | Head branch | Head SHA | Matching lines |
| --- | --- | --- | ---: |
| #3158 | `fix/ci-p0-artifact-compression-split-20261215` | `6a754ed7afcf9326049edccd46f522eada2773fe` | 3 |
| #3372 | `codex/3236-actor-slim-runtime` | `09608cbbe413581b653bdc14932e260df02304c6` | 6 |
| #3416 | `codex/3236-nightly-producer-budget` | `5cb734931f6ec88d3692cec784841e7d1506a7e3` | 16 |
| #3460 | `codex/3236-event-draft-network-checkpoints` | `0bf3c43606cbe4fc856d77bef052e52264c0ae66` | 16 |
| #3466 | `codex/2633-parallel-native-coverage` | `188fbe9d90a6ada791603ecf54ec6df8ba496c1f` | 16 |
| #3468 | `codex/2633-retired-scanner-policy` | `51b67f75113129fe4c48fc24115a6108b0eba00b` | 16 |
| #3485 | `codex/3348-promote-audit-controls` | `edeab5fca6541c2ef252b84863f85845252eebae` | 16 |
| #3486 | `codex/3348-promote-angular-native-coverage` | `2aed3a18144c4b99e8d15744531443894652f4c4` | 17 |
| #3487 | `codex/3348-promote-windows-native-coverage` | `56e508c8e52864355e6a430195427753f30ce36c` | 17 |
| #3492 | `codex/3348-promote-native-coverage-evidence` | `43dea3fc2d1dd2ab65d8cd2bcdad9b9f04d43be1` | 17 |
| #3494 | `codex/3236-reject-ambiguous-timing-timestamps` | `6d767ba8a43878265da009600ac9539dc139698f` | 16 |
| #3497 | `codex/3236-manager-issue-response-observation` | `bd1ef5f1e4932ece8f0463c0a2ebd89f7fe6b84e` | 16 |
| #3502 | `codex/3348-trial-native-browser-shard-parity` | `6df8768a920db8ed10990f760ec566bfaa972e27` | 20 |

No workflow was triggered and no label was changed by this read-only audit.
