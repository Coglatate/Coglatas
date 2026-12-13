# AQ presentation summary projection

This candidate reduces the answer payload returned by PostgreSQL for a
presentation summary. Text, Date and Boolean cells return a presence bit;
Number, Scale, SingleChoice and MultipleChoice cells retain their JSON values.
The existing aggregator still owns compatibility, historical labels, response
denominators, numeric statistics and choice distributions.

The isolated branch retains PR #2430's original head
`2acef4199e6ef6678ef4798e910ff12f554a9b26` and incorporates AQ Integration
`05804111b2224a02b6f1b3cdf4d52ba40533d284` by a forward merge. The merge retains
the current `versionRef` filter in both the count and answer queries.

The candidate also incorporates the package reconciliation from PR #2738 at
`f0ac6b272c3aa8a45c7cbbd3e175f17548d8f437`. Its EF Core 10.0.16, OpenAPI 11.0.1
and Test SDK 18.13.0 alignment is included for composition testing. This
synchronization does not itself merge either PR.

## Data contract

The summary count and cells remain in one PostgreSQL Repeatable Read
transaction. A hidden cell retains the existing non-value sentinel. Visible
historical JSON null remains absent, while Boolean false and the literal text
`"null"` remain present. The projection retains each cell's immutable
compatibility root, field type, visibility version and published display
metadata. Detail reads continue to return their existing typed values.

The projection uses an explicit allowlist for presence-only field types. Other
types retain their JSON so their aggregation rules are not silently replaced by
a count. Non-PostgreSQL providers retain the existing full-value fallback.

## Regression coverage

`AqSummarySnapshotPostgreSqlTests` keeps a guest submission and moderation commit
between the count and cell reads. The first read must keep its original
snapshot; the next read observes the committed submission. It also checks
historical null, hidden values, question filtering and unchanged detail values.

`AqSummaryProjectionPostgreSqlTests` compares the reduced input with the
aggregate derived from full detail reads over two compatible publications. It
checks all seven field types, changed question/option labels, hidden answers,
a voided response, a 4,096-character text answer, Boolean false and historical
null. It repeats the comparison for each `versionRef`, combines question and
version filters, and checks absent-version, mismatched-Tenant and stopped-result
empty reads.

The provider regression captures the executed summary SELECT and its typed
parameters, then re-executes that same query against the unchanged synthetic
fixture. It checks the database result columns directly: presence-only cells
must have SQL NULL payloads and the correct presence bit; numeric and choice
cells must retain their JSON. This is query-shape and data-conservation evidence.

## Qualification boundary

No latency, throughput, memory, production query plan or hardware performance
qualification is claimed. Hardware-dependent performance acceptance remains
`NOT_EVALUATED` under #1128 and the decision in `docs/AI_CONTEXT.md`. This change
does not authorize deployment, feature activation or a release disposition
change. The consolidated AQ release remains `RELEASE_NO_GO`.
