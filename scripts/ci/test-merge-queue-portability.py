#!/usr/bin/env python3
"""Static regression guard for the branch-neutral merge queue entry points."""
import json
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

class MergeQueuePortability(unittest.TestCase):
    def test_required_workflows_are_unfiltered_and_queue_safe(self):
        registry = json.loads((ROOT / "governance/required-checks.json").read_text())
        for path in sorted({c["workflow"] for c in registry["checks"] if c["kind"] == "workflow-job"}):
            with self.subTest(workflow=path):
                source = (ROOT / path).read_text()
                trigger = source.split("\non:\n", 1)[1].split("\n\n", 1)[0]
                self.assertRegex(trigger, r"(?m)^  merge_group:\n    types: \[checks_requested\]$")
                group = re.search(r"(?m)^  group: (.+)$", source).group(1)
                self.assertIn("github.event.merge_group.head_sha", group)
                self.assertIn("cancel-in-progress: ${{ github.event_name == 'pull_request' }}", source)
                self.assertIn("github.event.merge_group.base_sha", source)

    def test_queue_checks_candidate_and_uses_conservative_route(self):
        source = (ROOT / ".github/workflows/ci.yml").read_text()
        self.assertIn('test "$MERGE_GROUP_HEAD_SHA" = "$GITHUB_SHA"', source)
        self.assertIn('git merge-base --is-ancestor "$MERGE_GROUP_BASE_SHA" "$GITHUB_SHA"', source)
        self.assertIn('BASE_SHA= HEAD_SHA="$GITHUB_SHA" bash scripts/ci/route-main-ci-changes.sh', source)

if __name__ == "__main__":
    unittest.main()
