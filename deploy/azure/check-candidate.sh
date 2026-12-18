#!/usr/bin/env bash
set -euo pipefail
[[ "$GITHUB_REPOSITORY" == Coglatate/Coglatas ]]
[[ "$CANDIDATE_SHA" =~ ^[0-9a-f]{40}$ && "$SOURCE_RUN" =~ ^[1-9][0-9]*$ && "$SOURCE_ATTEMPT" =~ ^[1-9][0-9]*$ ]]

verify_identity() {
  [[ "$(gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/main" --jq .object.sha)" == "$CANDIDATE_SHA" ]] || return 1
  gh api "repos/$GITHUB_REPOSITORY/actions/runs/$SOURCE_RUN" |
    jq -e --arg sha "$CANDIDATE_SHA" --arg repo "$GITHUB_REPOSITORY" --argjson attempt "$SOURCE_ATTEMPT" --argjson run "$SOURCE_RUN" '
      .id == $run and .head_sha == $sha and .head_branch == "main" and .head_repository.full_name == $repo
      and .event == "push" and (.status == "in_progress" or .status == "completed")
      and .run_attempt == $attempt and .path == ".github/workflows/main-build-artifacts.yml"
      and (.conclusion == null or .conclusion == "success" or .conclusion == "failure")
    ' >/dev/null
}

verify_identity
# Inspect only the immutable attempt, never the latest jobs across attempts.
# The explicit release gate checks every non-advisory dependency in its own
# workflow. Do not treat overall Main CI success or skipped checks as proof.
gh api --paginate --slurp "repos/$GITHUB_REPOSITORY/actions/runs/$SOURCE_RUN/attempts/$SOURCE_ATTEMPT/jobs?per_page=100" |
  jq -e '
    length > 0 and
    (.[0].total_count as $expected |
      [.[].jobs[]] as $jobs |
      $expected > 0 and ($jobs | length) == $expected and
      ($jobs | map(.id) | unique | length) == $expected and
      (all(.[]; .total_count == $expected)) and
      ([$jobs[] | select(.name == "Main release admission")] as $gate |
        ($gate | length) == 1 and $gate[0].status == "completed" and $gate[0].conclusion == "success"))
  ' >/dev/null
python3 "$(dirname "${BASH_SOURCE[0]}")/check-queue-evidence.py"
verify_identity
echo "Verified Merge Queue binding and Main release admission passed; Qodana is independent."

