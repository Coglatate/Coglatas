# QSEC-MIG — local SDK diagnostic review (not qualification)

The current hosted inventory deliberately publishes aggregate counts only.
The latest verified receipt (d7fc0e7a, run 48994749620) contains eight
Security-category warnings: seven Infrastructure and one Web. Individual
rules and source locations are not recoverable from that aggregate.
Do not guess, mark them resolved, suppress them, or publish raw product SARIF.

The local-only review mode is a way for an authorized developer to inspect
those diagnostics without changing the hosted artifact contract.

## Run on a private Linux/WSL workstation

Use an exact clean checkout of the reconciliation candidate and the already
qualified repository-pinned SDK 11.0.101. A local review uses the existing
SDK analysis profile and exact analyzer/distribution hashes, no external
analysis service or new analyzer package. Normal project restore is still
required.

```bash
mkdir -m 700 "$HOME/qsec-private-review"
python3 -B scripts/ci/inventory_sdk_security.py \
  --local-review-parent "$HOME/qsec-private-review"
```

The mode refuses CI identities and requires a real POSIX owner-only
directory outside the repository. It creates a new 0700 directory and a
0600 JSON file containing Security-category rule IDs, levels, suppression
flags and location references only, with exact source/tree and report
digests. It does not retain message bodies or raw compiler logs. Do not
commit, upload or share the private file. A report with no source location
requires further local investigation.

This mode checks the installed SDK, notice hashes and evaluated analyzer
identities; it does **not** run the separate synthetic controls and is
explicitly marked LOCAL_PRIVATE_DIAGNOSTIC_REVIEW_ONLY, not a CI receipt
or release admission. Hosted CI still requires current-run synthetic
controls and emits only its existing aggregate schema.

## Review process

For every reported Security diagnostic, inspect the actual code and its
contract, record the rule and a private disposition, then apply a minimal
fix or document a substantiated false positive for owner review. Do not
add suppressions or weaken analysis. Re-run the ordinary test suite and
hosted pinned SDK qualification after changes. No raw diagnostic data
should be posted to the public repository.

Current blocker: actual local diagnostics have not been collected in the
agent environment, which has no .NET SDK or full repository checkout.
Synthetic tests and subsequent hosted qualification are still required.
