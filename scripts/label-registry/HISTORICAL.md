# Historical additive proposal

`plan_historical.py` processes a captured REST issue-list array and produces
per-item candidate additions backed by existing legacy labels. It never changes
or removes labels. Ambiguous labels, unknown labels, missing work type and
unlabeled items are flagged. Existing `codex` labels do not establish trusted
automation provenance; that candidate is withheld. The report does not infer
review outcomes or classify historical items from text or file paths.

```sh
python3 -B scripts/label-registry/plan_historical.py issues.json > historical-proposal.json
```

The output is non-executable and is not a complete migration plan or permission
to mutate GitHub. Before applying any future plan, capture fresh item state,
review mapping ambiguity, complete the dependency audit and all approval,
concurrency, rollback, and verification gates.
