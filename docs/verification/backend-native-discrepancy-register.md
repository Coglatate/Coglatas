# Native OpenCover discrepancy register

**BLOCKED** for #2633, #3237 and #3466. Retain the serial producer. Historical
[run 51380486171, attempt 1](https://github.com/Coglatate/Coglatas/actions/runs/51380486171/attempts/1)
measured source `4070b67b265d6b678fb9f1607e749967b0fedfcd`, with shared build
SHA-256 `6d467f19a2d6466cd38323376e2c38f35367cc30e7722b8b0048703f10a9b6e3`.
This evidence cannot establish parity of a later candidate.

## All tracked production points

The four GitHub archive digests, inner report digests, run, attempt, lane,
checkout and shared build matched. The independent streaming replay required
an identical ordered inventory across all four reports, unique keys, valid
tracked source paths at the measured commit and nonnegative visits. It summed
provider, architecture and remaining visits once for each control identity.

| Point | Total | Exact visits | Increase, still hit | Decrease, still hit | Control only | Shards only |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Sequence | 873730 | 69993 | 800980 | 2738 | 16 | 3 |
| Branch | 35535 | 34436 | 176 | 913 | 10 | 0 |

804807 changes preserved Boolean coverage while changing frequency. Of those,
772197 occurred in migration designer paths and 24793 in other migration
paths, all increases. Repeated model setup in separate hosts is a hypothesis.
Keep these tracked paths in the denominator. The `MoveNext` method-name
indicator matched 1740 frequency-only changes and six changed hit states.
It cannot independently identify compiler-generated async code.

## Changed hit states

| Assembly and method | Sequence lines | Branch count and lines | Sole executing lane |
| --- | --- | --- | --- |
| Coglatas.Infrastructure, ProjectActivationUnitOfWork.ContainsPostgresConflict | 115, 117, 120, 133, 134 | 6 on 115, 120, 133 | control |
| Coglatas.Infrastructure, ProjectActivationUnitOfWork.IsConflict | 138–141 | 3 on 138 | control |
| Coglatas.Infrastructure, ProjectActivationUnitOfWork.ConcurrentModification | 144–147 | 0 | control |
| Coglatas.Infrastructure, ProjectActivationUnitOfWork.ExecuteActivationAsync state machine | 54, 60, 61 | 1 on 80 | control |
| Coglatas.Web, AuditPackageExportWorker.ExecuteAsync state machine | 32, 34 | 0 | remaining |
| Coglatas.Application, AqSurveyManagementService.PublishTemplateAsync in AqSurveyTemplates.cs | 109 | 0 | remaining |

## Restricted evidence and reproduction

The private `visit-deltas.jsonl.gz` register contains 804836 deltas. Its
15364016 compressed bytes have SHA-256
`c84beb49a8722401d8065f3fde454ff1d1ee60b3337df6a0b52e8d10d9434c2c`.
Retain `visit-deltas-summary.json` with archive and report digests and lane
order. Keep raw rows, signatures and paths out of logs and uploaded artifacts.
With the four ZIPs named by lane in a fresh restricted directory, run the
retained `replay-deltas.py` there by absolute path from this checkout using
Python 3.13.9 with assertions enabled and the measured commit in Git.
The replay took 250.844 s. Independent decompression and count reconciliation
took 15.344 s. Compression timestamps vary. Compare rows and receipt digests.
No peak memory measurement is available.

For smaller reports use `compare_coverage_shards` in
`scripts/ci/verify-sonar-dotnet-coverage.py` with `include_visit_counts=True`
and a private `record_difference` callback after validating the lane receipts.
This mode retains one additional dictionary per shard and checks complete
inventories before emission. The historical low-memory replay used a separate
stream reader, on-disk uniqueness check and the same `native_visit_difference`
formatter. Each row records module, full class and method, source, point kind,
named native coordinates, control visits, ordered lane visits, sum, direction
and unresolved cause. The callback preserves the hit-parity exception.

Module name plus common build is the available assembly identity. Varying
OpenCover module hashes and empty method metadata tokens cannot prove binary
identity. No inventory or sum error surfaced. Instrumentation effects, test
selection, conflict and cancellation timing, platform variation, merging,
nondeterminism and measurement defects remain unresolved. Repeat paired runs
with binary and symbol digests, per-lane outcomes and conflict/cancellation
witnesses before assigning causes. Revert the optional register change to
roll back without changing hosted gates or the serial collector.
