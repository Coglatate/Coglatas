# Checkpointed read-only inventory receipt

A read-only capture of `Coglatate/Coglatas` on 2026-12-23 UTC observed terminal
pages for 56 labels in one page and 3,519 issue-list records in 36 pages. The
summary classified the latter as 643 issues and 2,876 PRs. A separate GraphQL
count query returned 643 issues and 2,876 PRs shortly afterward. The summary
found no duplicate item numbers and no observed item label absent from the label
snapshot. Raw pages, page checksums, cursor URLs, and capture timestamps are in
private workspace artifacts, not in this repository.

The API collections are not atomic, so matching totals do not prove every
record was observed consistently under concurrent activity. This receipt does
not cover detailed PR reviews, request history, conversation resolution, branch
protection, Projects, Issue Types, every active branch, or external integrations.
The evidence does not authorize label creation, item migration, or deletion.

## Open PR review observation

A separate paginated GraphQL observation returned 119 open PRs, including 71
Drafts. Five PRs had five outstanding requests in total; 11 had 75 unresolved
review threads. There were 109 submitted review records across 35 PRs: 13
`APPROVED`, 12 `CHANGES_REQUESTED`, and 84 `COMMENTED`. All six outer pages
reported a total of 119; the final page had no next page, and no returned PR
reported further pages for its reviews, requests, or threads. These counts are
not a policy evaluation: an `APPROVED` submission may be dismissed, superseded,
stale, ineligible, or insufficient, and the native branch protection API was
inaccessible. Request history, deadline status, issue triage, historical review
outcomes, and concurrent updates remain unverified.
