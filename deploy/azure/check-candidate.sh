#!/usr/bin/env bash
set -euo pipefail
[[ "$GITHUB_REPOSITORY" == Coglatate/Coglatas ]]
[[ "$CANDIDATE_SHA" =~ ^[0-9a-f]{40}$ && "$SOURCE_RUN" =~ ^[0-9]+$ && "$SOURCE_ATTEMPT" =~ ^[0-9]+$ ]]
[[ "$(gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/main" --jq .object.sha)" == "$CANDIDATE_SHA" ]]
gh api "repos/$GITHUB_REPOSITORY/actions/runs/$SOURCE_RUN" |
  jq -e --arg sha "$CANDIDATE_SHA" --arg repo "$GITHUB_REPOSITORY" --argjson attempt "$SOURCE_ATTEMPT" \
    '.head_sha == $sha and .head_branch == "main" and .head_repository.full_name == $repo and .event == "push" and .status == "completed" and .conclusion == "success" and .run_attempt == $attempt and .path == ".github/workflows/main-build-artifacts.yml"' >/dev/null
