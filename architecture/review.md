# Independent engineering review • #3899

Independent read-only agent review of the draft sources and generated data
against bfb5a9897da16db04795b6c7b6684aa413d977d6. No P0 found in these
tooling changes. Existing product authority questions stay open.

| Priority | Evidence and disposition |
| --- | --- |
| P1 | All-zero Git IDs accepted on #3914. New tests failed both formats then passed on c6579dd4. Reviewer confirmed rejection. |
| P1 | Entity Publish factories mislabeled as events and partial methods linked to unrelated declarations. Corrected on #3915 with negative and positive controls. |
| P1 | File-only attribution disagreed with 53 of 147 table proposals and 110 of 240 write edges. Join entity and FK owners. Reviewer confirmed resolved proposals agree. |
| P1 | Sidecar absence and incomplete compilation were invisible. Now report exit 2. CS8795 first failure retained. Opt-in generated context on b8701883e reconstructs all five projects. |
| P1 | Same-module UI.Core to persistence references could evade checks. Check before cross-module filtering. Require edge revision and count. |
| P1 | Erased TS imports appeared as runtime. Check transpiled module specifiers and classify erased imports. |
| P2 | Deduplicate partial types. Fingerprint width statements and occurrence rather than line. Exclude stories from product and leave four unmapped admission writes unassigned. |

Independent four-node reachability comparison checked 65,536 graphs and
witness continuity. Checked-in tests repeat a three-node exhaustive oracle.
Local final controls passed 19/19, existing ArchUnitNET 15/15, release
suite 29/29 including nested tests. The identical baseline comparison found
zero new results. No production approval. Registry precision, indirect
writes, incomplete event consumers, proof of authorization through commit,
binary compatibility, trusted evidence and migration recovery remain open.
Hosted fixture step passed but Node Toolchain Preflight run 52563809757
rejected the initial Node 24 workflow. Updated to the repository Node 26
standard. Verify the new head before accepting CI.
Do not interpret a green report-only job as evidence for the full graph.
