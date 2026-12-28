# Contract Engineering transition checkpoint

The foundation remains the advisory API review workflow. The ADR remains proposed for owner adoption. Ordinary API work can use extraction, stable operation IDs, semantic comparison and explicit Keep / Clear / Set today. Keep handwritten consumers as the default. Roll back ID assignment and its registration together, restore the prior ledger, and revert response metadata by operation. The foundation requires no database migration.

| Decision | Status and next action | Blocks ordinary development |
| --- | --- | --- |
| ADR and advisory baseline | Proposed for formal adoption. Preserve PR-base comparison and the independent review. Owner approves adoption after current-head gates. | No |
| Operation IDs, extraction and semantic comparison | Retain. Six exact-head Node tests passed. Use the base diff and review runtime behavior independently. | No |
| Explicit mutation intent | Retain Keep / Clear / Set and optimistic concurrency. Raw nullable request types lose presence. | No |
| #3865 | Conditional at 63e9214d9ab8f2a470e892edc4a49077e220d32b, updated to main 143b53facacf2014bf4fbb758db37d6bbbaee1b4. The intervening main change was the release supply-chain correction. Require current-head checks and owner authorization. | Blocks formal foundation adoption |
| #3884 | Keep the independent, stacked change. Kestrel produces an empty request-line 414 before middleware. The marker applies to the exporter-owned response and is ignored for references and responses with content. Application, proxy and gateway responses can differ. Review the failing hosted Schemathesis check separately. | No |
| Success response debt | Start with Task detail/activity on #3863, then Workspace membership. Group by proven shared result/serialization mechanism. Export findings are triage signals. | No |
| TypeScript dependency graph | Exact build-only approval requested separately under #804. Historical combined graph rejected. | No |
| Workspace dashboard read pilot | Conditional. Retained rollback and generation evidence. Live browser-to-backend parity and production authentication remain open. Owner separately approves production adoption. | No |
| C# read DTOs | Deferred pending runtime read parity and dependency review. | No |
| Raw generated C# mutation DTOs | Rejected for Task PATCH due to lost presence. | No |
| Explicit C# mutation adapters | Retain handwritten presence mapping. Qualify any experimental adapter separately. | No |
| Candidate E | Deferred. | No |
| Codex harness | Local preflight implemented. Noninteractive nested approvals and live telemetry remain unverified. | No |
| Additional Codex CLI execution | Deferred pending separate explicit owner approval for one smoke task. | No |
| PostgreSQL 18.7 | Retain two historical selections of 23 passing tests each. The disabled control skipped 18 cases. | No |
| PostgreSQL 19 | Deferred. Qualify separately with approved infrastructure. | No |
| Production authentication | Open, independent of test-authenticated HTTP evidence. | Blocks pilot production qualification only |
| Avalonia and connectors | Deferred runtime qualification under #3864. | No |
| Mandatory contract and generated-code enforcement | Deferred. Consider new-regression detection after stable routing and reproducibility evidence and explicit owner approval. | No |

## Benchmark diagnosis and future smoke

The retained receipts show six completed turns, zero accepted tasks and 594,800 input-plus-output tokens. Cached input and reasoning output are subsets. Exit zero signaled completion of the CLI invocation. The child configured a human approval reviewer while noninteractive execution immediately rejected approval requests. Even read-only repository inspection failed. The launcher kept event names and usage but discarded command arguments and results, so the full list of rejected commands is unrecoverable. The launcher neither checked the approval warning before making the model call nor stopped on repeated approval rejections. The nested environment was unsuitable for the configured launcher. These receipts provide no A/B productivity result.

Run the local-only control from this worktree.

```sh
node scripts/contracts/benchmark-preflight.mjs artifacts/adoption-a-handler.prepared.json artifacts/adoption-benchmark-receipts.json artifacts/future-smoke.json
```

This verifies the pinned clean checkout, local Git reads, Node syntax check, SDK availability, write access beside the intended receipt and receipt accounting. It deliberately reports nested approval and independent telemetry as unverified. A future owner-approved smoke requires a host that can satisfy existing tool permissions and capture full redacted JSON events. Check that host's actual permission path before invoking an agent. Keep workspace-write scope and use one clean worktree, one read-only operation review, one turn, and a five-minute maximum. Set a provider-side hard token limit if supported. If hard spending bounds cannot be established, return to the owner before launching. Stop on the first permission denial, missing required tools, missing usage, unavailable acceptance checks or the authorized limit. Retain raw events, stderr, exit status, elapsed time, exact commit, dirty state and a separate acceptance verdict. A CLI exit code alone is insufficient. Configurations C through E stay deferred.

## Ordinary work receipt

Use one note in the existing issue or PR. Record issue, base and head commits, dirty state, operation IDs, extracted bytes, files inspected, handwritten/generated changed lines, implementation and verification duration, failures, retries and matching CI outcomes. Take timestamps at implementation and verification boundaries. Use Git numstat for line counts and the exact file length for extraction size. Record provider-reported total, input, cached input, output and reasoning tokens where task-level attribution exists. Label unavailable values and any estimates. Exclude credentials, response payloads and unrelated session history. Use these receipts to identify concrete friction in prioritized API work. Observational receipts establish no causal productivity comparison.
