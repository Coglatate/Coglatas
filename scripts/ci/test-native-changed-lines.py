#!/usr/bin/env python3
"""Native multi-language changed-line inventory and refusal controls."""
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

from inventory_changed_native_lines import (
    COHORTS, lcov, cobertura, compile_pattern, exclusion_patterns,
    inventory, relative_source, summarize, compare_operational,
    validate_runner_cohort, RUNNER_SUBJECT, proven_noncode_rows, python_gap_diagnostic,
    bind_manifest, validate_sources, reconcile_python_parser_gaps, product_web_path,
    ANGULAR_TEST_DATA_SUBJECTS, language, AZURE_OPERATIONAL_PYTHON,
    python_operational_path, python_scope_inventory,
)
from inventory_changed_csharp_coverage import MANIFEST
from verify_native_coverage_evidence import digest


class NativeLinesTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.path = self.root / "report"

    def report(self, value):
        self.path.write_text(value, encoding="utf-8")
        return self.path

    def test_angular_test_data_retained_in_raw_receipt_not_metric(self):
        name = "frontend/src/app/features/aq/aq-attempt-order.vectors.json"
        product = "frontend/src/app/product.ts"
        cohorts = {key: ({}, 0) for key in COHORTS}
        cohorts["angular"] = ({product: {1: 0, 2: 1}, name: {1: 1}}, 0)
        row = inventory({product: {1, 2}}, cohorts, [])
        self.assertEqual(row["cohorts"]["angular"]["nativeLineRecords"], 3)
        self.assertEqual(row["cohorts"]["angular"]["nonLanguageTestDataFiles"], [name])
        self.assertEqual(row["cohorts"]["angular"]["nonLanguageTestDataLineRecords"], 1)
        self.assertEqual(row["cohorts"]["angular"]["nonLanguageTestDataVisitedLineRecords"], 1)
        self.assertEqual(row["coverageScopes"]["productWeb"],
                         summarize({product: {1, 2}}, {product: {1: 0, 2: 1}}))

    def test_lcov_uses_native_rows_not_inflated_header(self):
        files, mismatches = lcov(self.report(
            "TN:\nSF:src/a.ts\nDA:1,1\nDA:3,0\nLF:8\nLH:7\nend_of_record\n"))
        self.assertEqual(files, {"src/a.ts": {1: 1, 3: 0}})
        self.assertEqual(mismatches, 1)

    def test_lcov_duplicate_line_refused(self):
        with self.assertRaisesRegex(ValueError, "duplicate"):
            lcov(self.report("SF:a.ts\nDA:1,1\nDA:1,0\nLF:2\nLH:1\nend_of_record\n"))

    def test_lcov_incomplete_record_refused(self):
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            lcov(self.report("SF:a.ts\nDA:1,1\nend_of_record\n"))

    def test_lcov_duplicate_subject_refused(self):
        record = "SF:a.ts\nDA:1,1\nLF:1\nLH:1\nend_of_record\n"
        with self.assertRaisesRegex(ValueError, "Duplicate native source"):
            lcov(self.report(record + record))

    def test_python_native_class_lines(self):
        document = (f'<coverage><sources><source>{self.root}</source></sources>'
                    '<packages><package><classes><class filename="scripts/a.py">'
                    '<lines><line number="1" hits="0"/><line number="2" hits="3"/></lines>'
                    '</class></classes></package></packages></coverage>')
        files, mismatches = cobertura(self.report(document), self.root)
        self.assertEqual(files, {"scripts/a.py": {1: 0, 2: 3}})
        self.assertEqual(mismatches, 0)

    def test_python_wrong_checkout_refused(self):
        with self.assertRaisesRegex(ValueError, "source root"):
            cobertura(self.report('<coverage><sources><source>/elsewhere</source></sources></coverage>'),
                      self.root)

    def test_unsafe_paths_refused(self):
        for path in ("../a.ts", "/src/a.ts", "a//b.ts", "a/./b.ts", "a\\b.ts", "C:a.ts"):
            with self.subTest(path=path), self.assertRaises(ValueError):
                relative_source(path)

    def test_double_star_matches_root_and_nested(self):
        glob = compile_pattern("**/*.node-test.mjs")
        self.assertIsNotNone(glob.fullmatch("a.node-test.mjs"))
        self.assertIsNotNone(glob.fullmatch("tests/deep/a.node-test.mjs"))
        self.assertIsNone(glob.fullmatch("tests/deep/a.mjs"))

    def test_root_artifacts_does_not_exclude_application_artifacts(self):
        glob = compile_pattern("artifacts/**")
        self.assertIsNotNone(glob.fullmatch("artifacts/a.py"))
        self.assertIsNone(glob.fullmatch("src/App/artifacts/a.py"))

    def test_unsupported_scope_refused(self):
        with self.assertRaisesRegex(ValueError, "Unsupported"):
            compile_pattern("src/[ab].py")

    def test_missing_scope_property_refused(self):
        with self.assertRaisesRegex(ValueError, "missing"):
            exclusion_patterns("source.encoding=UTF-8\nsource.exclusions=artifacts/**")

    def test_unclassified_is_never_credited(self):
        result = summarize({"a.py": {1, 2, 3}, "b.py": {1}}, {"a.py": {1: 2, 2: 0}})
        self.assertEqual(result["mappedChangedLines"], 2)
        self.assertEqual(result["unclassifiedChangedLines"], 2)
        self.assertEqual(result["visitedChangedLines"], 1)
        self.assertEqual(result["filesWithoutNativePoints"], 1)
        self.assertEqual(result["visitedLineRatio"], {"numerator": 1, "denominator": 2})

    def test_python_blank_comments_outside_multiline_strings(self):
        raw = (b"# header\n\nvalue = '''text\n# literal\n\nend'''\n"
               b"# actual comment\nresult = 1\n")
        self.assertEqual(proven_noncode_rows(raw) & set(range(1, 9)), {1, 2, 7})

    def test_python_fstring_literal_and_expression_are_not_proven_noncode(self):
        raw = (b'value = f"""start\n# literal\n{1 +\n'
               b' # inside expression\n 2}\n"""\n# actual comment\n')
        self.assertEqual(proven_noncode_rows(raw) & set(range(1, 8)), {7})

    def test_python_bom_crlf_source_keeps_physical_line_numbers(self):
        raw = b"\xef\xbb\xbf# header\r\nvalue = 2\r\n \t\r\n"
        self.assertEqual(proven_noncode_rows(raw) & {1, 2, 3}, {1, 3})

    def test_invalid_python_does_not_prove_noncode(self):
        self.assertEqual(proven_noncode_rows(b"# comment\nx = (\n"), set())
        self.assertEqual(proven_noncode_rows(b"# comment\rx = 1\n"), set())

    def test_gap_breakdown_preserves_native_unknown_and_unvisited_counts(self):
        changes = {"a.py": {1, 2, 3, 4}, "b.py": {1, 2}}
        files = {"a.py": {1: 1, 3: 0}}
        sources = {"a.py": b"# mapped comment\n# unmapped comment\nx = 1\ny = 2\n",
                   "b.py": b"\nx = 3\n"}
        diagnostic = python_gap_diagnostic(changes, files, sources.__getitem__)
        native = summarize(changes, files)
        self.assertEqual(diagnostic["nativeUnclassifiedLines"], native["unclassifiedChangedLines"])
        self.assertEqual(diagnostic["unvisitedNativeLines"], native["unvisitedChangedLines"])
        self.assertEqual(diagnostic["provenBlankOrCommentOnlyLines"], 2)
        self.assertEqual(diagnostic["remainingUnclassifiedLines"], 2)
        self.assertEqual(diagnostic["files"][0]["provenBlankOrCommentOnlyLines"], [2])
        self.assertEqual(diagnostic["files"][0]["remainingUnclassifiedLines"], [4])
        self.assertEqual(diagnostic["files"][0]["unvisitedNativeLines"], [3])
        self.assertEqual(diagnostic["files"][1]["remainingUnclassifiedLines"], [2])
        self.assertEqual(diagnostic["status"], "DIAGNOSTIC_ONLY_NOT_EXECUTABLE_DENOMINATOR")

    def test_parser_reconciles_native_hits_and_preserves_unknown_physical_rows(self):
        path = self.root / "a.py"
        path.write_text("x = (\n    1\n)\ny = 2  # excluded\nz = 3\n", encoding="utf-8")
        changes = {"a.py": {1, 2, 3, 4, 5}}
        native = {"a.py": {1: 1, 5: 0}}
        gap = python_gap_diagnostic(changes, native, lambda name: path.read_bytes())
        result = reconcile_python_parser_gaps(
            self.root, gap, native, lambda name: (name, [1, 5], [4], [5], "5"))
        self.assertEqual(result["remainingUnclassifiedLines"], 3)
        self.assertEqual(result["statementLinesWithoutNativeRecord"], 0)
        self.assertEqual(result["parserExcludedLines"], 1)
        self.assertEqual(result["otherUnclassifiedPhysicalLines"], 2)
        self.assertEqual(result["filesWithReconciledNativeReport"], 1)
        self.assertEqual(result["files"][0]["otherUnclassifiedPhysicalLines"], [2, 3])
        self.assertEqual(gap["unvisitedNativeLines"], 1)

    def test_parser_missing_report_cannot_credit_statement(self):
        path = self.root / "a.py"
        path.write_text("x = 1\n", encoding="utf-8")
        gap = python_gap_diagnostic({"a.py": {1}}, {}, lambda name: path.read_bytes())
        result = reconcile_python_parser_gaps(
            self.root, gap, {}, lambda name: (name, [1], [], [], ""))
        self.assertEqual(result["statementLinesWithoutNativeRecord"], 1)
        self.assertEqual(result["filesWithoutNativeReport"], 1)
        self.assertEqual(gap["nativeUnclassifiedLines"], 1)

    def test_parser_report_line_set_and_hit_mismatch_refused(self):
        path = self.root / "a.py"
        path.write_text("x = 1\ny = 2\n", encoding="utf-8")
        native = {"a.py": {1: 1}}
        gap = python_gap_diagnostic({"a.py": {1, 2}}, native, lambda name: path.read_bytes())
        for statements, missing in (([1, 2], [2]), ([1], [1])):
            with self.subTest(statements=statements, missing=missing):
                with self.assertRaisesRegex(ValueError, "execution data disagree"):
                    reconcile_python_parser_gaps(
                        self.root, gap, native,
                        lambda name: (name, statements, [], missing, ""))

    def test_parser_wrong_source_and_malformed_line_sets_refused(self):
        path = self.root / "a.py"
        path.write_text("x = 1\ny = 2\n", encoding="utf-8")
        gap = python_gap_diagnostic({"a.py": {1, 2}}, {}, lambda name: path.read_bytes())
        for record, message in (
            ((str(self.root / "b.py"), [1], [], [], ""), "source identity"),
            ((str(path), [True], [], [], ""), "Invalid parser"),
            ((str(path), [1, 1], [], [], ""), "Invalid parser"),
            ((str(path), [3], [], [], ""), "Invalid parser"),
            ((str(path), [1], [1], [], ""), "exclusion inventory"),
            ((str(path), [1], [], [2], ""), "exclusion inventory"),
        ):
            with self.subTest(record=record), self.assertRaisesRegex(ValueError, message):
                reconcile_python_parser_gaps(self.root, gap, {}, lambda name: record)

    def test_parser_gap_total_mismatch_refused(self):
        path = self.root / "a.py"
        path.write_text("x = 1\n", encoding="utf-8")
        gap = python_gap_diagnostic({"a.py": {1}}, {}, lambda name: path.read_bytes())
        gap["remainingUnclassifiedLines"] = 0
        with self.assertRaisesRegex(ValueError, "gap totals differ"):
            reconcile_python_parser_gaps(
                self.root, gap, {}, lambda name: (name, [1], [], [1], "1"))

    def test_zero_denominator_has_no_ratio(self):
        self.assertIsNone(summarize({"a.py": {1}}, {})["visitedLineRatio"])

    def test_conversion_never_adds_hits(self):
        cohorts = {name: ({}, 0) for name in COHORTS}
        cohorts["node-operational"] = ({"a.mjs": {1: 0}}, 0)
        cohorts["node-operational-converted"] = ({"a.mjs": {1: 1, 2: 1}}, 0)
        result = inventory({"a.mjs": {1, 2}}, cohorts, [])
        self.assertEqual(result["families"]["web"]["visitedChangedLines"], 0)
        self.assertEqual(result["families"]["web"]["unclassifiedChangedLines"], 1)
        self.assertEqual(result["operationalCrosscheck"]["differentVisitStates"], 1)
        self.assertFalse(result["operationalCrosscheck"]["countedAsAdditionalCohort"])

    def test_product_web_partition_preserves_aggregate(self):
        product = "frontend/src/app/example.ts"
        public = "frontend/public/coglatas-ui-preferences.js"
        tooling = "tools/frontend-inspections/run.mjs"
        spec = "frontend/src/app/example.spec.ts"
        cohorts = {name: ({}, 0) for name in COHORTS}
        cohorts["angular"] = ({product: {1: 1, 2: 0}}, 0)
        cohorts["frontend-lint-runner"] = ({tooling: {1: 1}}, 0)
        result = inventory({product: {1, 2}, public: {1}, tooling: {1}, spec: {1}}, cohorts, [])
        self.assertEqual(result["coverageScopes"]["productWeb"]["changedLines"], 3)
        self.assertEqual(result["coverageScopes"]["productWeb"]["visitedChangedLines"], 1)
        self.assertEqual(result["coverageScopes"]["nonProductWeb"]["changedLines"], 2)
        self.assertEqual(result["coverageScopes"]["nonProductWeb"]["visitedChangedLines"], 1)
        self.assertEqual(result["families"]["web"]["changedLines"], 5)

    def test_product_web_path_excludes_test_story_and_mock_bodies(self):
        self.assertTrue(product_web_path("frontend/src/main.ts"))
        self.assertTrue(product_web_path("frontend/src/app/page.component.html"))
        self.assertTrue(product_web_path("frontend/public/coglatas-ui-preferences.js"))
        for name in ("frontend/src/app/page.spec.ts", "frontend/src/app/page.mock.ts",
                     "frontend/src/app/page.stories.ts", "frontend/src/app/testing/helper.ts",
                     "frontend/src/app/types.d.ts", "frontend/scripts/build.mjs",
                     "scripts/ci/helper.mjs", "coglatas-frontend/src/main.ts"):
            with self.subTest(name=name):
                self.assertFalse(product_web_path(name))

    def test_azure_python_scope_is_exact_and_diagnostic_only(self):
        known = {
            "deploy/azure/validate-config.py", "deploy/azure/verify-run-command.py",
            "deploy/azure/test-deploy-config.py", "deploy/azure/test-run-command.py",
        }
        self.assertEqual(set(AZURE_OPERATIONAL_PYTHON), known)
        cohorts = {name: ({}, 0) for name in COHORTS}
        changes = {name: {1} for name in known}
        result = inventory(changes, cohorts, [])
        self.assertEqual(result["families"]["python"]["unclassifiedChangedLines"], 4)
        self.assertEqual(result["coverageScopes"]["productWeb"]["changedLines"], 0)
        self.assertIsNone(result["families"]["python"]["visitedLineRatio"])
        for name in known:
            self.assertTrue(python_operational_path(name))
        for name in ("deploy/azure/new_runtime.py", "deploy/azure/test-unreviewed.py",
                     "src/runtime.py"):
            with self.subTest(name=name):
                self.assertFalse(python_operational_path(name))
                with self.assertRaisesRegex(ValueError, "requires scope review"):
                    inventory({name: {1}}, cohorts, [])
                with self.assertRaisesRegex(ValueError, "requires scope review"):
                    python_scope_inventory(known | {name})

    def test_python_scope_inventory_reconciles_without_numeric_target(self):
        paths = set(AZURE_OPERATIONAL_PYTHON) | {
            "scripts/ci/known.py", "tests/ci/known.py", "frontend/src/main.ts",
        }
        row = python_scope_inventory(paths)
        self.assertEqual(row["trackedPythonFiles"], 6)
        self.assertEqual(row["operationalPythonFiles"], 6)
        self.assertEqual(row["unclassifiedPythonFiles"], 0)
        self.assertEqual(row["reviewedAzureFiles"], AZURE_OPERATIONAL_PYTHON)
        self.assertEqual(sum(row["historicalRootCounts"].values()), 2)
        self.assertEqual(row["productCoverageContribution"], "NONE")
        self.assertEqual(row["numericCoverageTarget"], "NOT_APPLICABLE")

    def test_current_committed_python_tree_has_no_unknown_scope(self):
        root = Path(__file__).resolve().parents[2]
        names = subprocess.check_output(
            ["git", "ls-tree", "-r", "--name-only", "-z", "HEAD"], cwd=root
        ).decode("utf-8").split("\0")
        row = python_scope_inventory(names)
        self.assertGreater(row["trackedPythonFiles"], 0)
        self.assertEqual(row["operationalPythonFiles"], row["trackedPythonFiles"])
        self.assertEqual(row["reviewedAzureFiles"], AZURE_OPERATIONAL_PYTHON)

    def test_unclassified_python_root_requires_review(self):
        cohorts = {name: ({}, 0) for name in COHORTS}
        with self.assertRaisesRegex(ValueError, "requires scope review"):
            inventory({"src/new_runtime.py": {1}}, cohorts, [])

    def test_overlap_refused(self):
        cohorts = {name: ({}, 0) for name in COHORTS}
        cohorts["node"] = cohorts["node-pilot"] = ({"a.mjs": {1: 1}}, 0)
        with self.assertRaisesRegex(ValueError, "Overlapping"):
            inventory({}, cohorts, [])

    def test_runner_native_cohort_fills_unmapped_changed_rows(self):
        cohorts = {name: ({}, 0) for name in COHORTS}
        cohorts["frontend-lint-runner"] = ({RUNNER_SUBJECT: {1: 1, 2: 0}}, 0)
        result = inventory({RUNNER_SUBJECT: {1, 2}}, cohorts, [])
        self.assertEqual(result["families"]["web"]["visitedChangedLines"], 1)
        self.assertEqual(result["families"]["web"]["mappedChangedLines"], 2)
        self.assertEqual(result["families"]["web"]["unclassifiedChangedLines"], 0)

    def test_runner_exact_scope_and_changed_inventory(self):
        files = {RUNNER_SUBJECT: {1: 1, 2: 0}}
        changes = {RUNNER_SUBJECT: {1, 2}}
        receipt = {"baseSha": "a" * 40, "changedLineInventory": summarize(changes, files)}
        validate_runner_cohort(files, 0, receipt, "a" * 40, changes)
        with self.assertRaisesRegex(ValueError, "base differs"):
            validate_runner_cohort(files, 0, receipt, "b" * 40, changes)
        with self.assertRaisesRegex(ValueError, "inventory differs"):
            validate_runner_cohort(files, 0, receipt, "a" * 40, {RUNNER_SUBJECT: {2}})
        with self.assertRaisesRegex(ValueError, "scope or summary"):
            validate_runner_cohort({**files, "other.mjs": {1: 1}}, 0, receipt, "a" * 40, changes)

    def test_runner_overlap_is_refused(self):
        cohorts = {name: ({}, 0) for name in COHORTS}
        cohorts["frontend-lint-runner"] = cohorts["node"] = ({RUNNER_SUBJECT: {1: 1}}, 0)
        with self.assertRaisesRegex(ValueError, "Overlapping"):
            inventory({RUNNER_SUBJECT: {1}}, cohorts, [])

    def test_scope_exclusion_count_is_explicit(self):
        cohorts = {name: ({}, 0) for name in COHORTS}
        result = inventory({"artifacts/a.py": {1, 2}, "scripts/ci/a.py": {1}}, cohorts,
                           [compile_pattern("artifacts/**")])
        self.assertEqual(result["excludedChangedLines"], 2)
        self.assertEqual(result["families"]["python"]["unclassifiedChangedLines"], 1)
        self.assertEqual(result["qualityStatus"], "NOT_EVALUATED")


class NativeBindingTests(unittest.TestCase):
    """Use real temporary Git commits and synthetic native report bytes."""
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.git("init", "-q")
        self.git("config", "user.email", "test@example.invalid")
        self.git("config", "user.name", "Synthetic coverage test")
        self.git("config", "core.autocrlf", "false")
        self.write("src/a.py", b"# comment\nvalue = 1\n")
        self.write("src/a.ts", b"export const value = 1;\n")
        self.policy = "governance/native-coverage-evidence.json"
        self.write(self.policy, b'{"schemaVersion":1,"status":"qualification-only"}\n')
        self.git("add", ".")
        self.git("commit", "-qm", "synthetic committed subjects")
        self.sha = self.git("rev-parse", "HEAD")
        self.tree = self.git("rev-parse", "HEAD^{tree}")
        self.run, self.attempt = "123", "1"

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, text=True).strip()

    def write(self, relative, data):
        path = self.root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return path

    def manifest(self):
        reports = []
        for identity, (_, relative, _) in COHORTS.items():
            path = self.write(relative, ("synthetic report " + identity + "\n").encode())
            reports.append({"id": identity, "path": relative, "sha256": digest(path),
                            "bytes": path.stat().st_size})
        result = {"schemaVersion": 1, "status": "EVIDENCE_COMPLETE",
                  "sourceSha": self.sha, "treeSha": self.tree,
                  "runId": self.run, "attempt": self.attempt,
                  "qualityStatus": "NOT_EVALUATED", "releaseAdmission": "NOT_EVALUATED",
                  "policySha256": digest(self.root / self.policy), "reports": reports}
        self.save_manifest(result)
        return result

    def save_manifest(self, value):
        self.write(MANIFEST, json.dumps(value).encode())

    def bind(self):
        return bind_manifest(self.root, self.sha, self.tree, self.run, self.attempt)

    def test_source_accepts_exact_committed_bytes_and_physical_lines(self):
        validate_sources(self.root, {"src/a.py": {1: 0, 2: 2}}, "python")
        validate_sources(self.root, {"src/a.ts": {1: 1}}, "web")

    def test_wrong_language_and_untracked_source_refused(self):
        self.write("src/other.py", b"value = 1\n")
        for files in ({"src/a.ts": {1: 1}}, {"src/other.py": {1: 1}}):
            with self.subTest(files=files), self.assertRaisesRegex(ValueError, "Unexpected native"):
                validate_sources(self.root, files, "python")

    def test_angular_json_test_data_bound_but_never_language_or_product(self):
        name = "frontend/src/app/features/aq/aq-attempt-order.vectors.json"
        self.assertEqual(ANGULAR_TEST_DATA_SUBJECTS, {name})
        other = "frontend/src/other.json"
        self.write(name, b'[]\n')
        self.write(other, b'[]\n')
        self.git("add", ".")
        self.git("commit", "-qm", "synthetic test data subjects")
        self.assertIsNone(language(name))
        self.assertFalse(product_web_path(name))
        validate_sources(self.root, {name: {1: 1}}, "web", angular_report=True)
        for files, family, angular_report in (
                ({name: {1: 1}}, "web", False),
                ({name: {1: 1}}, "python", True),
                ({other: {1: 1}}, "web", True)):
            with self.subTest(files=files, family=family), self.assertRaisesRegex(ValueError, "Unexpected native"):
                validate_sources(self.root, files, family, angular_report=angular_report)
        with self.assertRaisesRegex(ValueError, "outside committed source"):
            validate_sources(self.root, {name: {2: 1}}, "web", angular_report=True)
        self.write(name, b'[1]\n')
        with self.assertRaisesRegex(ValueError, "committed bytes"):
            validate_sources(self.root, {name: {1: 1}}, "web", angular_report=True)
        self.git("rm", "-f", name)
        with self.assertRaisesRegex(ValueError, "Unexpected native"):
            validate_sources(self.root, {name: {1: 1}}, "web", angular_report=True)

    def test_dirty_source_refused(self):
        self.write("src/a.py", b"# comment\nvalue = 2\n")
        with self.assertRaisesRegex(ValueError, "committed bytes"):
            validate_sources(self.root, {"src/a.py": {2: 1}}, "python")

    def test_native_line_beyond_end_refused(self):
        with self.assertRaisesRegex(ValueError, "outside committed source"):
            validate_sources(self.root, {"src/a.py": {3: 1}}, "python")

    def test_symbolic_link_source_refused(self):
        path = self.root / "src/a.py"
        path.unlink()
        path.symlink_to(self.root / "src/a.ts")
        with self.assertRaisesRegex(ValueError, "Unsafe native"):
            validate_sources(self.root, {"src/a.py": {1: 1}}, "python")

    def test_manifest_binds_exact_cohort_bytes(self):
        expected = self.manifest()
        self.assertEqual(self.bind(), {row["id"]: row for row in expected["reports"]})

    def test_manifest_wrong_checkout_identity_refused(self):
        self.manifest()
        for sha, tree in (("a" * 40, self.tree), (self.sha, "b" * 40)):
            with self.subTest(sha=sha, tree=tree), self.assertRaisesRegex(ValueError, "checkout identity"):
                bind_manifest(self.root, sha, tree, self.run, self.attempt)

    def test_manifest_stale_attempt_refused(self):
        value = self.manifest()
        value["attempt"] = "2"
        self.save_manifest(value)
        with self.assertRaisesRegex(ValueError, "current-run"):
            self.bind()

    def test_manifest_false_admission_refused(self):
        value = self.manifest()
        for key in ("qualityStatus", "releaseAdmission"):
            changed = {**value, key: "PASS"}
            self.save_manifest(changed)
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "current-run"):
                self.bind()

    def test_manifest_duplicate_or_missing_cohort_refused(self):
        value = self.manifest()
        reports = value["reports"]
        for bad, message in ((reports + [reports[0]], "Duplicate manifest"),
                             (reports[1:], "report manifest mismatch")):
            self.save_manifest({**value, "reports": bad})
            with self.subTest(message=message), self.assertRaisesRegex(ValueError, message):
                self.bind()

    def test_manifest_changed_report_refused(self):
        value = self.manifest()
        relative = value["reports"][0]["path"]
        path = self.root / relative
        self.write(relative, path.read_bytes() + b"changed")
        with self.assertRaisesRegex(ValueError, "report manifest mismatch"):
            self.bind()

    def test_manifest_wrong_report_path_and_size_refused(self):
        value = self.manifest()
        original = value["reports"][0]
        for changed in ({**original, "path": "other/report"},
                        {**original, "bytes": original["bytes"] + 1}):
            self.save_manifest({**value, "reports": [changed, *value["reports"][1:]]})
            with self.subTest(changed=changed), self.assertRaisesRegex(ValueError, "report manifest mismatch"):
                self.bind()

    def test_rehashed_dirty_policy_refused(self):
        value = self.manifest()
        self.write(self.policy, b'{"schemaVersion":1,"status":"changed"}\n')
        value["policySha256"] = digest(self.root / self.policy)
        self.save_manifest(value)
        with self.assertRaisesRegex(ValueError, "policy differs from committed bytes"):
            self.bind()

    def test_manifest_wrong_policy_digest_refused(self):
        value = self.manifest()
        value["policySha256"] = "0" * 64
        self.save_manifest(value)
        with self.assertRaisesRegex(ValueError, "manifest policy differs"):
            self.bind()


if __name__ == "__main__":
    unittest.main()
