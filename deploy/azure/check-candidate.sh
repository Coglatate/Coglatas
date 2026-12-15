#!/usr/bin/env bash
set -euo pipefail
[[ "$GITHUB_REPOSITORY" == Coglatate/Coglatas ]]
[[ "$CANDIDATE_SHA" =~ ^[0-9a-f]{40}$ && "$SOURCE_RUN" =~ ^[0-9]+$ && "$SOURCE_ATTEMPT" =~ ^[0-9]+$ ]]

read_candidate() {
  [[ "$(gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/main" --jq .object.sha)" == "$CANDIDATE_SHA" ]] || return 1
  gh api "repos/$GITHUB_REPOSITORY/actions/runs/$SOURCE_RUN" |
    jq -e -r --arg sha "$CANDIDATE_SHA" --arg repo "$GITHUB_REPOSITORY" --argjson attempt "$SOURCE_ATTEMPT" '
      select(.head_sha == $sha and .head_branch == "main" and .head_repository.full_name == $repo
        and .event == "push" and .status == "completed" and .run_attempt == $attempt
        and .path == ".github/workflows/main-build-artifacts.yml")
      | .conclusion'
}

conclusion="$(read_candidate)"
if [[ "$conclusion" == success ]]; then
  exit 0
fi
# This exception is only for explicitly designated synthetic-data test deployments.
# Main CI, required checks, Qodana findings and release admission remain unchanged.
[[ "${AQ_AZURE_CD_TEST_ONLY:-}" == true && "$conclusion" == failure ]]
gh api --paginate --slurp "repos/$GITHUB_REPOSITORY/actions/runs/$SOURCE_RUN/jobs?filter=latest&per_page=100" |
  jq -e '
    length > 0 and
    (.[0].total_count as $expected |
      [.[].jobs[]] as $jobs |
      $expected > 0 and ($jobs | length) == $expected and
      ($jobs | map(.id) | unique | length) == $expected and
      (all(.[]; .total_count == $expected)) and
      (all($jobs[]; .status == "completed" and
        (.conclusion == "success" or .conclusion == "skipped" or
          (.conclusion == "failure" and
            (.name == "Qodana Community from main artifacts / Qodana Community / .NET" or
             .name == "Qodana Cloud from main artifacts"))))) and
      (any($jobs[]; .conclusion == "failure")) and
      (["Main runtime artifact assembler", "build-test", "frontend-test", "security-scan",
        "specification-contract", "functional-fast", "functional-full"] |
        all(.[]; . as $required | any($jobs[]; .name == $required and .conclusion == "success"))))
  ' >/dev/null
# Fail closed if Main or the source run changed while the job pages were read.
[[ "$(read_candidate)" == "$conclusion" ]]
echo "::warning::Synthetic-data test deployment: Main CI failed only in Qodana; no release qualification is implied."
