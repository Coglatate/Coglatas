# Read-only label inventory summary

This first inventory slice summarizes repository labels and the issue-list
endpoint (which also includes pull requests). It makes no GitHub mutations and
does not evaluate review state or certify migration readiness. Issue bodies and
other captured metadata can be sensitive; keep raw snapshots in approved storage
and do not commit or publish them without a separate review.

For example, with an authenticated `gh`, `jq`, and Bash, capture all pages:

```bash
set -o pipefail
gh api --paginate 'repos/Coglatate/Coglatas/issues?state=all&per_page=100' | jq -s 'add // []' > issues.json
gh api --paginate 'repos/Coglatate/Coglatas/labels?per_page=100' | jq -s 'add // []' > labels.json
python3 scripts/label-governance/summarize-inventory.py issues.json labels.json > summary.json
python3 -m unittest discover -s scripts/label-governance -p 'test_*.py'
```

Do not use output from a failed or interrupted capture. Capture times, the
repository identity, API failures, and pagination evidence must be recorded
separately; successful summarization cannot prove completeness. Concurrent
repository updates can also make the two snapshots inconsistent. Unknown labels
and duplicate item numbers are signals to investigate, not permission to remove
labels. REST issue listings do not supply the review, conversation, branch
policy, project, and external dependency evidence needed for a complete audit.
