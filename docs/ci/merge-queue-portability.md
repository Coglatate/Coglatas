# Merge queue rollout for integration branches

The six existing required contexts are registered in governance/required-checks.json.
The three producer workflows accept unfiltered merge_group checks_requested events.
PR cancellation is scoped to the PR; queue concurrency is keyed by the candidate SHA.
Queue CI validates the exact checked-out candidate and its base ancestry, and uses the conservative full route. The API performance workflow retains its assurance policy, including suspended/not-evaluated status. This is not proof of numerical performance acceptance.

## Enable a new target

1. Land the producer changes on the target branch and verify normal PR CI.
2. Inspect the effective repository and organization rules for the exact ref. Create a separate branch ruleset targeting that ref, with PR-only changes, deletion and non-fast-forward protection, and the six registered required contexts from GitHub Actions. Do not change the Main ruleset or weaken existing protection.
3. Enable a separate merge queue rule for the exact ref. Start with squash, build concurrency 2, one entry per merge, ALLGREEN and a 180-minute response timeout; tune against measured durations.
4. Queue a small controlled PR and inspect the actual merge_group run SHA, all required contexts, producer artifacts, failures and cancellation. Exercise two entries, removal/rebuild and a deliberately failing candidate in a controlled branch before increasing concurrency.
5. Do not make PR-head-only, path-filtered, historical pinned-candidate or post-merge workflows required without adapting and qualifying them. ProjectIDE isolated and browser evidence workflows retain their original semantics in this change.
6. If validation fails, disable only the new queue rule, keep required checks and PR protection, and fix the producers before re-enabling.

ProjectIDE pilot target: refs/heads/projectide/integration-20261031.
No branch administration mutation is performed by this PR. Future branches need the same code and a separately scoped ruleset, not new hard-coded core CI branch filters.
