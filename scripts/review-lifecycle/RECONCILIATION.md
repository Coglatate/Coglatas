# Offline review-label reconciliation plan

`reconcile.py` produces a non-executable proposal for known derived review and
review-attention labels. It never removes unrelated manual labels, priority,
operational controls, legacy selectors, or unknown namespaces. An open item
with complete trusted evidence can have conflicting known review states reduced
to one proposed state. Missing evidence, an unknown review label, or a closed
item produces no mutation proposal and requires further investigation.

The caller must obtain the primary state from an independently verified review
evaluator. The planner itself cannot authenticate evidence or establish an
approval. It retains the full observed label snapshot so a future adapter can
detect intervening manual edits. `snapshot_matches` is only a local comparison;
it is not an atomic GitHub compare-and-swap and does not make concurrent writes
safe. A production adapter must define an appropriate concurrency, retry,
ownership, receipt and rollback strategy before using the proposal. No GitHub
API integration or label mutation is implemented here.

Run `python3 -B -m unittest discover -s scripts/review-lifecycle -p 'test_*.py' -v`.
