"""Guard the original broad selector and exact compiled test partition."""
from pathlib import Path
import unittest

from projectide_artifact_partition import (
    ALL, DATABASE, PURE, discovery_names, require_execution, require_partition,
)

P1 = "Coglatas.Tests.ProjectIde.ArtifactTests.PureCase"
P2 = "Coglatas.Tests.ProjectIde.HistoryTests.OtherPureCase"
DB = "Coglatas.Tests.ProjectIde.HistoryTests.DatabaseCase"
OTHER_DB = "Coglatas.Tests.PostgreSql.ProjectIdeFixture.DatabaseCase"


class ArtifactPartitionTests(unittest.TestCase):
    def test_original_selector_is_not_replaced_by_a_narrower_namespace(self):
        self.assertEqual("FullyQualifiedName~ProjectIde", ALL)
        self.assertEqual(ALL + "&Category!=PostgreSQLIntegration", PURE)
        self.assertEqual(ALL + "&Category=PostgreSQLIntegration", DATABASE)

    def test_complete_partition_includes_both_database_namespaces(self):
        require_partition([P1, P2, DB, OTHER_DB], [P1, P2], [DB, OTHER_DB])
        require_partition([P1, P2], [P1, P2], [])

    def test_missing_extra_and_overlapping_identities_are_refused(self):
        for pure, database in (([P1], [DB]), ([P1, P2], []),
                               ([P1, P2], [DB, OTHER_DB]), ([P1, P2, DB], [DB])):
            with self.subTest(pure=pure, database=database), self.assertRaises(ValueError):
                require_partition([P1, P2, DB], pure, database)

    def test_duplicate_empty_or_foreign_rosters_are_refused(self):
        for complete, pure, database in (
            ([P1, P1], [P1], []), ([P1, DB], [P1, P1], [DB]),
            ([P1, DB], [P1], [DB, DB]), ([], [], []),
            ([DB], [], [DB]), ([P1, "foreign"], [P1], ["foreign"]),
        ):
            with self.subTest(complete=complete, pure=pure, database=database), self.assertRaises(ValueError):
                require_partition(complete, pure, database)

    def test_exact_execution_cannot_substitute_a_case_at_the_same_count(self):
        require_execution([P1, P2], [P2, P1])
        for actual in ([P1], [P1, P1], [P1, DB], []):
            with self.subTest(actual=actual), self.assertRaises(ValueError):
                require_execution([P1, P2], actual)

    def test_discovery_preserves_names_and_duplicate_witnesses(self):
        self.assertEqual([P1, P1, DB], discovery_names(
            f"The following Tests are available:\n    {DB}\n    {P1}\n    {P1}\n"))
        self.assertEqual([], discovery_names("No test matches the given testcase filter."))

    def test_both_hosts_run_partition_controls_and_only_ubuntu_owns_database(self):
        root = Path(__file__).resolve().parents[2]
        workflow = (root / ".github/workflows/projectide-artifact-candidates.yml").read_text(encoding="utf-8")
        ubuntu, windows = workflow.split("\n  windows:\n")
        for job in (ubuntu, windows):
            self.assertIn("python -B -m unittest discover -s tests/ci -p test_projectide_artifact_partition.py -v", job)
            self.assertIn("python -B tests/ci/projectide_artifact_partition.py --results candidate-evidence", job)
            self.assertIn("python -B tests/ci/projectide_artifact_inventory.py --results candidate-evidence", job)
            self.assertIn("timeout-minutes: 25", job)
        self.assertIn("services:\n      postgres:", ubuntu)
        self.assertIn("POSTGRES_TEST_CONNECTION_STRING:", ubuntu)
        self.assertIn("--database-owner", ubuntu)
        self.assertNotIn("--database-owner", windows)
        self.assertNotIn("POSTGRES_TEST_CONNECTION_STRING:", windows)
        self.assertNotIn("services:\n      postgres:", windows)


if __name__ == "__main__":
    unittest.main()
