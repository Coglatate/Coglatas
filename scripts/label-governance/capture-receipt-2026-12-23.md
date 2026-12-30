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

## Historical PR review metadata observation

A separate read-only GraphQL traversal observed terminal outer pagination after
116 pages and returned 2,880 PRs, matching the total reported on every page:
121 open, 266 closed without merge, and 2,493 merged. None of the returned
review, current-review-request, or thread connections reported a further page
or a mismatch between its returned node count and total. There were 1,528 review
records (306 `APPROVED`, 19 `CHANGES_REQUESTED`, 1,199 `COMMENTED`, and four
`DISMISSED`). Page checksums were verified before summarizing. A separate live
two-page, one-page-per-invocation exercise verified checkpoint resumption.

These are observed native records, not proven valid approval outcomes. The
capture does not reconstruct request history, review eligibility, branch policy,
commit history or historical decisions, and cannot guarantee consistency under
concurrent changes. The initial full capture preceded query-fingerprint
checkpoint binding; its existing page checksums were verified separately. The
revised collector binds new checkpoints to the exact query.

An expanded traversal subsequently included filtered review-request,
request-removal and dismissal events. It returned 2,881 PRs and found no nested
next pages, but the reported outer total changed from 2,880 to 2,881 during
collection. The collector therefore marked this traversal **partial**. The
observed event records included 390 review requests and four dismissals; they
have not been reconstructed into historical outcomes or eligibility decisions.

A subsequent bounded traversal, completed before PR #3529 was created,
observed 2,882 PRs over 116 pages with a consistent reported total of 2,882 and
no returned nested next pages or review/request/thread node-count mismatches.
It observed 1,528 review records and, among the filtered timeline nodes, 390
review requests and four dismissals. A separate small query confirmed that
filtered timeline `totalCount` can reflect unfiltered timeline items while
`hasNextPage` tracks the filtered connection. Matching counts reduce, but do not
remove, concurrency and access-coverage uncertainty. No review decision or
label was derived from these totals.

Of the 121 open PRs observed in that traversal, 71 were drafts, five had five
current review requests in total, and 11 contained 75 unresolved threads.
These figures do not establish policy-required reviews or overdue obligations.
