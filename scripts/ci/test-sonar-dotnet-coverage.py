#!/usr/bin/env python3
"""Positive and negative controls for real OpenCover production evidence."""

from __future__ import annotations

import importlib.util
import io
import json
from contextlib import redirect_stdout
import subprocess
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

SCRIPT = Path(__file__).with_name("verify-sonar-dotnet-coverage.py")
SPEC = importlib.util.spec_from_file_location("sonar_coverage", SCRIPT)
if not (SPEC and SPEC.loader):
    raise AssertionError
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class CoverageTests(unittest.TestCase):
    def setUp(self) -> None:
        self.work = tempfile.TemporaryDirectory()
        self.addCleanup(self.work.cleanup)
        self.root = Path(self.work.name)
        self.source = self.root / "src/App/Logic.cs"
        self.source.parent.mkdir(parents=True)
        self.source.write_text("public class Logic {}", encoding="utf-8")
        self.report = self.root / "coverage.opencover.xml"

    def write_report(self, *, path: Path | None = None, visits: str = "2",
                     fileid: str = "1") -> None:
        document = ET.Element("CoverageSession")
        module = ET.SubElement(ET.SubElement(document, "Modules"), "Module")
        files = ET.SubElement(module, "Files")
        ET.SubElement(files, "File", uid="1", fullPath=str(path or self.source))
        points = ET.SubElement(module, "SequencePoints")
        ET.SubElement(points, "SequencePoint", fileid=fileid, vc=visits)
        ET.SubElement(points, "SequencePoint", fileid="1", vc="0")
        ET.ElementTree(document).write(self.report, encoding="utf-8")

    def write_points(self, name: str, *, sequence: tuple[int, ...], branches: tuple[int, ...]) -> Path:
        report = self.root / f"{name}.xml"
        document = ET.Element("CoverageSession")
        module = ET.SubElement(ET.SubElement(document, "Modules"), "Module")
        ET.SubElement(module, "ModuleName").text = "App"
        files = ET.SubElement(module, "Files")
        ET.SubElement(files, "File", uid="1", fullPath="/_/src/App/Logic.cs")
        cls = ET.SubElement(ET.SubElement(module, "Classes"), "Class")
        ET.SubElement(cls, "FullName").text = "App.Logic"
        method = ET.SubElement(ET.SubElement(cls, "Methods"), "Method")
        ET.SubElement(method, "Name").text = "App.Logic::Run()"
        seq = ET.SubElement(method, "SequencePoints")
        for index, visits in enumerate(sequence):
            ET.SubElement(seq, "SequencePoint", fileid="1", vc=str(visits), sl=str(index + 1),
                          sc="1", el=str(index + 1), ec="8", ordinal=str(index), uspid=str(index + 1))
        branch = ET.SubElement(method, "BranchPoints")
        ET.SubElement(method, "FileRef", uid="1")
        for index, visits in enumerate(branches):
            ET.SubElement(branch, "BranchPoint", vc=str(visits), sl="2", offset="0",
                          offsetend=str(index + 1), path=str(index), ordinal=str(index))
        ET.ElementTree(document).write(report, encoding="utf-8")
        return report

    def test_shard_hit_union_matches_control_without_rewriting_native_bytes(self) -> None:
        control = self.write_points("control", sequence=(1, 0), branches=(0, 3))
        first = self.write_points("first", sequence=(2, 0), branches=(0, 0))
        second = self.write_points("second", sequence=(0, 0), branches=(0, 7))
        original = [path.read_bytes() for path in (control, first, second)]
        result = MODULE.compare_coverage_shards(control, [first, second], self.root, {"src/App/Logic.cs"})
        self.assertEqual(result["SequencePoint"], {"total": 2, "visited": 1})
        self.assertEqual(result["BranchPoint"], {"total": 2, "visited": 1})
        self.assertEqual(original, [path.read_bytes() for path in (control, first, second)])

    def test_equal_totals_and_hit_states_do_not_hide_shifted_visit_counts(self):
        control = self.write_points("control", sequence=(5, 7), branches=(3, 5))
        first = self.write_points("first", sequence=(6, 5), branches=(1, 3))
        second = self.write_points("second", sequence=(1, 0), branches=(0, 4))
        result = MODULE.compare_coverage_shards(
            control, [first, second], self.root, {"src/App/Logic.cs"}, include_visit_counts=True
        )
        self.assertEqual(result["visitCounts"], {
            "observedCountsEqual": False,
            "differingSequencePoints": 2,
            "differingBranchPoints": 2,
        })

    def test_private_register_retains_all_deltas_without_masking_failed_hit_parity(self):
        control = self.write_points("control", sequence=(2, 0, 3), branches=(3, 5))
        first = self.write_points("first", sequence=(0, 2, 1), branches=(2, 3))
        second = self.write_points("second", sequence=(0, 0, 2), branches=(4, 1))
        records = []
        with self.assertRaisesRegex(ValueError, "2 changed hit states") as failure:
            MODULE.compare_coverage_shards(
                control, [first, second], self.root, {"src/App/Logic.cs"},
                include_visit_counts=True, record_difference=records.append,
            )
        self.assertNotIn("App.Logic::Run", str(failure.exception))
        self.assertEqual([item["difference"] for item in records],
                         ["control-only", "shards-only", "count-increase", "count-decrease"])
        self.assertEqual(records[0]["coordinates"], {
            "sl": 1, "sc": 1, "el": 1, "ec": 8, "ordinal": 0, "uspid": 1,
        })
        self.assertEqual(records[2], {
            "kind": "BranchPoint", "module": "App", "class": "App.Logic",
            "method": "App.Logic::Run()", "source": "src/App/Logic.cs",
            "coordinates": {"sl": 2, "offset": 0, "offsetend": 1, "path": 0, "ordinal": 0},
            "controlVisits": 3, "shardVisits": [2, 4], "combinedVisits": 6,
            "difference": "count-increase", "cause": "UNRESOLVED",
        })

    def test_private_register_requires_complete_lane_inventories_before_any_output(self):
        control = self.write_points("control", sequence=(1,), branches=(1,))
        first = self.write_points("first", sequence=(2,), branches=(1,))
        second = self.write_points("second", sequence=(1,), branches=())
        records = []
        for include_counts, message in ((False, "requires complete"), (True, "Incomplete native")):
            with self.assertRaisesRegex(ValueError, message):
                MODULE.compare_coverage_shards(
                    control, [first, second], self.root, {"src/App/Logic.cs"},
                    include_visit_counts=include_counts, record_difference=records.append,
                )
            self.assertEqual(records, [])

    def test_repeated_identity_in_one_shard_cannot_inflate_native_counts(self):
        control = self.write_points("control", sequence=(2,), branches=(1,))
        first = self.write_points("first", sequence=(1,), branches=(1,))
        second = self.write_points("second", sequence=(0,), branches=(0,))
        tree = ET.ElementTree(MODULE.parse_xml_file(first))
        points = tree.find(".//SequencePoints")
        points.append(points[0])
        tree.write(first)
        with self.assertRaisesRegex(ValueError, "Duplicate native point identity"):
            MODULE.compare_coverage_shards(control, [first, second], self.root, {"src/App/Logic.cs"})

    def test_per_shard_missing_point_cannot_be_reported_as_equal_counts(self):
        control = self.write_points("control", sequence=(1,), branches=(1,))
        first = self.write_points("first", sequence=(1,), branches=(1,))
        second = self.write_points("second", sequence=(0,), branches=())
        tracked = {"src/App/Logic.cs"}
        # Original hit-only comparison still accepts the complete union.
        result = MODULE.compare_coverage_shards(control, [first, second], self.root, tracked)
        self.assertNotIn("visitCounts", result)
        with self.assertRaisesRegex(ValueError, "Incomplete native point inventory"):
            MODULE.compare_coverage_shards(
                control, [first, second], self.root, tracked, include_visit_counts=True
            )

    def test_shard_comparison_rejects_point_drift_even_when_covered_totals_match(self) -> None:
        control = self.write_points("control", sequence=(1, 0), branches=(0, 3))
        first = self.write_points("first", sequence=(1, 0), branches=(0, 0))
        second = self.write_points("second", sequence=(0, 0), branches=(3, 0))
        with self.assertRaisesRegex(ValueError, "0 missing, 0 extra, 2 changed hit states") as failure:
            MODULE.compare_coverage_shards(control, [first, second], self.root, {"src/App/Logic.cs"})
        examples = json.loads(str(failure.exception).split("changed hit examples: ", 1)[1])
        self.assertEqual(examples, [
            {"source": "src/App/Logic.cs", "coordinates": [2, 0, 1, 0, 0], "kind": "BranchPoint",
             "controlVisited": False, "shardsVisited": True},
            {"source": "src/App/Logic.cs", "coordinates": [2, 0, 2, 1, 1], "kind": "BranchPoint",
             "controlVisited": True, "shardsVisited": False},
        ])

    def test_shard_comparison_limits_hit_examples(self) -> None:
        control = self.write_points("control", sequence=(1,) * 12, branches=(1,))
        first = self.write_points("first", sequence=(0,) * 12, branches=(1,))
        second = self.write_points("second", sequence=(0,) * 12, branches=(1,))
        with self.assertRaisesRegex(ValueError, "0 missing, 0 extra, 12 changed hit states") as failure:
            MODULE.compare_coverage_shards(control, [first, second], self.root, {"src/App/Logic.cs"})
        examples = json.loads(str(failure.exception).split("changed hit examples: ", 1)[1])
        self.assertEqual([example["coordinates"][0] for example in examples], list(range(1, 9)))

    def test_shard_comparison_rejects_missing_and_added_points(self) -> None:
        control = self.write_points("control", sequence=(1, 0), branches=(0, 3))
        first = self.write_points("first", sequence=(1,), branches=(0, 3, 0))
        second = self.write_points("second", sequence=(0,), branches=(0, 0))
        with self.assertRaisesRegex(ValueError, "1 missing, 1 extra, 0 changed hit states"):
            MODULE.compare_coverage_shards(control, [first, second], self.root, {"src/App/Logic.cs"})

    def test_shard_comparison_rejects_duplicate_reports_and_untracked_sources(self) -> None:
        control = self.write_points("control", sequence=(1,), branches=(1,))
        first = self.write_points("first", sequence=(1,), branches=(1,))
        second = self.write_points("second", sequence=(0,), branches=(0,))
        with self.assertRaisesRegex(ValueError, "distinct reports"):
            MODULE.compare_coverage_shards(control, [first, first], self.root, {"src/App/Logic.cs"})
        with self.assertRaisesRegex(ValueError, "Untracked production coverage source"):
            MODULE.compare_coverage_shards(control, [first, second], self.root, set())

    def test_native_coverage_maps_only_the_recorded_linux_checkout(self):
        report = self.write_points("native", sequence=(1,), branches=(0,))
        original = report.read_bytes()
        prefix = "/home/runner/work/Coglatas/Coglatas"
        native = original.replace(b"/_/", prefix.encode() + b"/")
        report.write_bytes(native)
        tracked = {"src/App/Logic.cs"}

        observed = MODULE.native_production_points(report, self.root, tracked, report_root=prefix)
        self.assertEqual(len(observed), 2)
        self.assertEqual(report.read_bytes(), native)

        for path in (prefix + "-other/src/App/Logic.cs", prefix + "/../src/App/Logic.cs"):
            with self.subTest(path=path), self.assertRaises(ValueError):
                report.write_bytes(original.replace(b"/_/src/App/Logic.cs", path.encode()))
                MODULE.native_production_points(report, self.root, tracked, report_root=prefix)

    def test_visited_and_unvisited_production_points_are_retained(self) -> None:
        self.write_report()
        result = MODULE.verify_report(self.report, self.root)
        self.assertEqual(result["productionFiles"], 1)
        self.assertEqual(result["sequencePoints"], 2)
        self.assertEqual(result["visitedSequencePoints"], 1)
        self.assertEqual(len(result["reportSha256"]), 64)

    def test_empty_or_summary_only_report_fails(self) -> None:
        self.report.write_text('<CoverageSession><Summary visitedSequencePoints="42"/></CoverageSession>')
        with self.assertRaises(ValueError):
            MODULE.verify_report(self.report, self.root)

    def test_deterministic_paths_bind_to_checkout_without_rewriting_native_bytes(self) -> None:
        self.write_report()
        document = ET.parse(self.report)
        document.find("./Modules/Module/Files/File").set("fullPath", "/_/src/App/Logic.cs")
        document.write(self.report, encoding="utf-8")
        original = self.report.read_bytes()
        result = MODULE.verify_report(self.report, self.root)
        self.assertEqual(result["productionFiles"], 1)
        self.assertEqual(result["sequencePoints"], 2)
        self.assertEqual(result["visitedSequencePoints"], 1)
        self.assertEqual(self.report.read_bytes(), original)

    def test_deterministic_paths_reject_aliases_missing_sources_and_test_credit(self) -> None:
        for path in ("/_/src/../App/Logic.cs", "/_/src//App/Logic.cs",
                     "/_/src/App/Missing.cs", "/_/tests/PassingTests.cs",
                     "/_/src/App/obj/Generated.cs", "/_/src/App/Logic.cs/../Logic.cs"):
            with self.subTest(path=path):
                self.write_report()
                document = ET.parse(self.report)
                document.find("./Modules/Module/Files/File").set("fullPath", path)
                document.write(self.report, encoding="utf-8")
                with self.assertRaises(ValueError):
                    MODULE.verify_report(self.report, self.root)

    def test_all_unvisited_points_fail(self) -> None:
        self.write_report(visits="0")
        with self.assertRaises(ValueError):
            MODULE.verify_report(self.report, self.root)

    def test_tests_only_coverage_cannot_satisfy_production_evidence(self) -> None:
        self.write_report(path=self.root / "tests/PassingTests.cs")
        with self.assertRaises(ValueError):
            MODULE.verify_report(self.report, self.root)

    def test_unknown_file_reference_cannot_supply_visits(self) -> None:
        self.write_report(fileid="99")
        with self.assertRaises(ValueError):
            MODULE.verify_report(self.report, self.root)

    def test_missing_production_source_fails(self) -> None:
        self.write_report(path=self.root / "src/App/Missing.cs")
        with self.assertRaises(ValueError):
            MODULE.verify_report(self.report, self.root)

    def test_another_checkout_cannot_supply_source_paths(self) -> None:
        self.write_report(path=self.root.parent / "other-checkout/src/Logic.cs")
        with self.assertRaises(ValueError):
            MODULE.verify_report(self.report, self.root)

    def test_malformed_or_wrong_format_report_fails(self) -> None:
        for content in ("broken", "<coverage/>"):
            with self.subTest(content=content):
                self.report.write_text(content)
                with self.assertRaises((ValueError, ET.ParseError)):
                    MODULE.verify_report(self.report, self.root)

    def test_generated_points_cannot_supply_production_visits(self) -> None:
        generated = self.root / "src/App/obj/Release/Generated.cs"
        generated.parent.mkdir(parents=True)
        generated.write_text("// generated", encoding="utf-8")
        self.write_report(path=generated)
        with self.assertRaises(ValueError):
            MODULE.verify_report(self.report, self.root)

    def test_missing_or_multiple_reports_fail_before_receipt(self) -> None:
        original_root = MODULE.ROOT
        self.addCleanup(setattr, MODULE, "ROOT", original_root)
        MODULE.ROOT = self.root
        with self.assertRaises(ValueError):
            MODULE.main()
        self.write_report()
        for folder in ("a", "b"):
            destination = self.root / "artifacts/sonar-dotnet" / folder
            destination.mkdir(parents=True)
            (destination / "coverage.opencover.xml").write_bytes(self.report.read_bytes())
        with self.assertRaises(ValueError):
            MODULE.main()
        self.assertFalse((self.root / "artifacts/sonar-dotnet/receipt.json").exists())

    def test_receipt_binds_real_report_and_git_checkout(self) -> None:
        original_root = MODULE.ROOT
        self.addCleanup(setattr, MODULE, "ROOT", original_root)
        MODULE.ROOT = self.root
        for args in (["init", "--quiet"], ["add", "src"],
                     ["-c", "user.name=Coverage control", "-c",
                      "user.email=coverage@example.test", "-c", "commit.gpgsign=false",
                      "commit", "--quiet", "-m", "Synthetic coverage fixture"]):
            subprocess.run(["git", *args], cwd=self.root, check=True, capture_output=True)
        self.write_report()
        destination = self.root / "artifacts/sonar-dotnet/993ff674-8ddf-4916-ac9a-b6f614e902a2"
        destination.mkdir(parents=True)
        (destination / "coverage.opencover.xml").write_bytes(self.report.read_bytes())
        output = io.StringIO()
        with redirect_stdout(output):
            MODULE.main()
        result = json.loads((destination.parent / "receipt.json").read_text())
        self.assertEqual(json.loads(output.getvalue()), result)
        expected_sha = subprocess.check_output(
            ["git", "rev-parse", "HEAD"], cwd=self.root, text=True).strip()
        self.assertEqual(result["sourceSha"], expected_sha)
        self.assertEqual(len(result["treeSha"]), 40)
        self.assertEqual(result["visitedSequencePoints"], 1)
        self.assertEqual(result["identicalVSTestCopies"], 0)
        self.assertEqual((destination.parent / "verified.opencover.xml").read_bytes(), self.report.read_bytes())
        self.assertEqual(result["reportSha256"], MODULE.verify_report(self.report, self.root)["reportSha256"])
        self.assertEqual(result["scope"], "DOTNET_COVERAGE_IMPORT_ONLY_NOT_RELEASE_ACCEPTANCE")

    def collector_fixture(self) -> tuple[Path, Path, Path]:
        self.write_report()
        folder = self.root / "artifacts/sonar-dotnet"
        primary = folder / "993ff674-8ddf-4916-ac9a-b6f614e902a2/coverage.opencover.xml"
        attachment = folder / "_runner_2026-10-28_22_40_45/In/runner/coverage.opencover.xml"
        for path in (primary, attachment):
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(self.report.read_bytes())
        return folder, primary, attachment

    def test_native_vstest_identical_attachment_is_not_a_second_collector(self) -> None:
        folder, primary, _ = self.collector_fixture()
        self.assertEqual(MODULE.select_collector_report(folder), (primary, 1))

    def test_changed_vstest_attachment_fails(self) -> None:
        folder, _, attachment = self.collector_fixture()
        attachment.write_bytes(attachment.read_bytes() + b" ")
        with self.assertRaisesRegex(ValueError, "differs"):
            MODULE.select_collector_report(folder)

    def test_two_collectors_fail_even_with_identical_bytes(self) -> None:
        folder, primary, _ = self.collector_fixture()
        second = folder / "22222222-2222-4222-8222-222222222222/coverage.opencover.xml"
        second.parent.mkdir()
        second.write_bytes(primary.read_bytes())
        with self.assertRaisesRegex(ValueError, "one fresh"):
            MODULE.select_collector_report(folder)

    def test_attachment_without_collector_fails(self) -> None:
        folder, primary, _ = self.collector_fixture()
        primary.unlink()
        with self.assertRaisesRegex(ValueError, "one fresh"):
            MODULE.select_collector_report(folder)

    def test_unexpected_nested_report_fails_even_with_identical_bytes(self) -> None:
        folder, primary, _ = self.collector_fixture()
        extra = folder / "unrecognized/coverage.opencover.xml"
        extra.parent.mkdir()
        extra.write_bytes(primary.read_bytes())
        with self.assertRaisesRegex(ValueError, "layout"):
            MODULE.select_collector_report(folder)

    def test_attachment_runner_identity_must_match_directory(self) -> None:
        folder, _, attachment = self.collector_fixture()
        wrong = folder / "_other_2026-10-28_22_40_45/In/runner/coverage.opencover.xml"
        wrong.parent.mkdir(parents=True)
        wrong.write_bytes(attachment.read_bytes())
        with self.assertRaisesRegex(ValueError, "layout"):
            MODULE.select_collector_report(folder)

    def test_invalid_visit_counts_fail(self) -> None:
        for visits in ("-1", "invalid"):
            with self.subTest(visits=visits):
                self.write_report(visits=visits)
                with self.assertRaises(ValueError):
                    MODULE.verify_report(self.report, self.root)


if __name__ == "__main__":
    unittest.main()
