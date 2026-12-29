# Open review observations

`report-open-reviews.py` reads open PRs and reports current review request
counts and unresolved thread counts. It does not request reviewers, label items,
post comments, change repository settings, determine approval eligibility, or
apply overdue deadlines. Results reflect a non-atomic snapshot and must not be
used as a merge authorization. Reviewer identities and comment bodies are not
included in the report.

The collector follows outer pagination sequentially and checks reported totals,
duplicate PRs, request/thread pagination, and rate and page budgets. An API
error, changing total, incomplete nested connection or exhausted budget yields
`partial` coverage and exit status 2. A partial report can contain lower-bound
observations and must not be presented as complete. Review request history,
policy requirements, codeowner coverage and historical outcomes are outside the
report's scope.

For open, non-draft PRs with complete evidence, GitHub's native
`REVIEW_REQUIRED` decision supports `review-attention: required-review-missing`.
An outstanding native request to a user, team or bot with that same decision also
supports `review: pending` and `review-attention: awaiting-reviewer`. A native
`CHANGES_REQUESTED` decision supports `review-attention: awaiting-author`.
These observations can inform exact execution plans. Revalidate them before any
approved write, including when a request ends or the native decision changes.
The collector does not propose removals or infer which required reviewer is missing.

Commit lineage is evaluated conservatively. A current latest opinionated review
from a non-author with native repository push access can qualify only when its
reviewed commit is the direct parent of the current single-parent head and
their Git trees differ. A verified approval in that case supports
`review-attention: stale-approval`. With a native `CHANGES_REQUESTED` decision,
if every current change-request review qualifies on that parent, the report
proposes `review: re-review-required` in place of `review-attention: awaiting-author`.
A partial latest-review connection or a moved, missing, or merge head does not
support commit-lineage proposals. Push access is a conservative reviewer
screen and does not establish CODEOWNERS satisfaction or merge eligibility.

```sh
python3 -B scripts/label-governance/report-open-reviews.py \
  --repo Coglatate/Coglatas --output open-review-report.json
python3 -B -m unittest discover -s scripts/label-governance -p 'test_report_open_reviews.py' -v
```

The workflow runs its tests for relevant pull requests and merge groups. After
merge, a read-only report runs on `main` at 00:17 and 12:17 UTC and can also be
dispatched on `main`. Its job summary contains only aggregate counts; the
seven-day artifact includes affected PR numbers and counts. Schedule delivery,
permissions, exact execution and artifact accessibility must be verified from
actual Actions runs. A workflow file or a passing test alone is not evidence of
scheduled operation. Scheduled execution may be delayed or disabled by GitHub.
