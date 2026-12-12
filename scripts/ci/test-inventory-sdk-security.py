#!/usr/bin/env python3
"""Synthetic inventory parser and analyzer identity refusal controls."""
import copy
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import inventory_sdk_security as inventory

from inventory_sdk_security import (aggregate_sarif, descriptor_suppression_state,
                                    require_sdk_analyzers, load_json)

GOOD = {
    "version": "2.1.0",
    "runs": [{
        "tool": {"driver": {"name": "Microsoft C# Compiler", "version": "test",
                            "rules": [{"id": "CA5394", "properties": {"category": "Security"}}]}},
        "results": [{"ruleId": "CA5394", "level": "warning", "message": {"text": "private example"},
                     "locations": [{"physicalLocation": {"artifactLocation": {"uri": "private.cs"}}}]}],
    }],
}


class InventoryTests(unittest.TestCase):
    def test_aggregates_without_private_message_or_location(self):
        result = aggregate_sarif(GOOD)
        self.assertEqual(result["diagnostics"], 1)
        self.assertEqual(result["categories"], {"security": 1})
        self.assertNotIn("private", json.dumps(result))

    def test_security_descriptor_and_diagnostic_counts_are_independent(self):
        document = copy.deepcopy(GOOD)
        run = document["runs"][0]
        rules = run["tool"]["driver"]["rules"]
        rules[0]["properties"].update({"isEverSuppressed": "true", "suppressionKinds": ["external"]})
        rules.extend([
            {"id": "CA5394", "properties": {"category": "Security"}},
            {"id": "CA0001", "properties": {"category": "Design", "isEverSuppressed": True,
                                             "suppressionKinds": ["external", "inSource"]}},
            {"id": "CA0002", "properties": {"category": "Security", "isEverSuppressed": True,
                                             "suppressionKinds": ["inSource"]}},
        ])
        run["results"][0]["ruleIndex"] = 0
        run["results"].extend([
            {"ruleId": "CA5394", "ruleIndex": 1, "level": "note",
             "suppressions": [{"kind": "inSource", "justification": "private"}]},
            {"ruleId": "CA0001", "ruleIndex": 2, "level": "warning",
             "suppressions": [{"kind": "external"}]},
        ])
        row = aggregate_sarif(document)
        self.assertEqual(row["securityDescriptorInventory"], {
            "descriptors": 3, "distinctRuleIds": 2, "duplicateRuleIds": 1,
            "everSuppressed": 2, "external": 1, "inSource": 1,
        })
        self.assertEqual(row["securityDiagnosticInventory"], {
            "reported": 2, "reportedSuppressed": 1, "levels": {"note": 1, "warning": 1},
        })
        self.assertEqual(row["reportedSuppressed"], 2)
        self.assertEqual(row["descriptorSuppression"], {"everSuppressed": 3, "external": 2, "inSource": 2})
        for private in ("CA5394", "CA0001", "CA0002", "private"):
            self.assertNotIn(private, json.dumps(row))

    def test_local_rows_resolve_security_only_without_messages(self):
        document = copy.deepcopy(GOOD)
        run = document["runs"][0]
        run["tool"]["driver"]["rules"].append({"id": "CA5394", "properties": {"category": "Design"}})
        run["results"][0]["ruleIndex"] = 0
        run["results"][0]["locations"][0]["physicalLocation"]["region"] = {"startLine": 4}
        run["results"].append({"ruleId": "CA5394", "ruleIndex": 1, "level": "note"})
        self.assertEqual(inventory.local_security_rows(document), [
            {"ruleId": "CA5394", "level": "warning", "suppressed": False,
             "locations": [{"uri": "private.cs", "startLine": 4}]},
        ])
        self.assertNotIn("private example", json.dumps(inventory.local_security_rows(document)))
        self.assertNotIn("CA5394", json.dumps(aggregate_sarif(document)))

    def test_local_rows_refuse_malformed_location(self):
        document = copy.deepcopy(GOOD)
        document["runs"][0]["results"][0]["locations"][0]["physicalLocation"]["region"] = {"startLine": 0}
        with self.assertRaisesRegex(ValueError, "line reference"):
            inventory.local_security_rows(document)

    def test_no_security_descriptors_or_results_is_not_evidence_of_execution(self):
        document = copy.deepcopy(GOOD)
        run = document["runs"][0]
        run["tool"]["driver"]["rules"][0]["properties"]["category"] = "Design"
        row = aggregate_sarif(document)
        self.assertEqual(row["securityDescriptorInventory"], {
            "descriptors": 0, "distinctRuleIds": 0, "duplicateRuleIds": 0,
            "everSuppressed": 0, "external": 0, "inSource": 0,
        })
        self.assertEqual(row["securityDiagnosticInventory"],
                         {"reported": 0, "reportedSuppressed": 0, "levels": {}})

    def test_malformed_result_suppressions_refused(self):
        for value in (True, "external", {}, None, [1]):
            document = copy.deepcopy(GOOD)
            document["runs"][0]["results"][0]["suppressions"] = value
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, "suppression list"):
                aggregate_sarif(document)

    def test_empty_compiler_run_is_valid_inventory_not_gate_pass(self):
        document = copy.deepcopy(GOOD)
        document["runs"][0]["results"] = []
        self.assertEqual(aggregate_sarif(document)["diagnostics"], 0)

    def test_duplicate_id_with_indices_preserves_each_category(self):
        document = copy.deepcopy(GOOD)
        run = document["runs"][0]
        run["tool"]["driver"]["rules"].append(
            {"id": "CA5394", "properties": {"category": "Design"}}
        )
        run["results"][0]["ruleIndex"] = 0
        run["results"].append({"ruleId": "CA5394", "ruleIndex": 1, "level": "warning"})
        result = aggregate_sarif(document)
        self.assertEqual(result["diagnostics"], 2)
        self.assertEqual(result["categories"], {"security": 1, "other-described": 1})
        self.assertEqual(result["duplicateRuleIdCount"], 1)
        self.assertEqual(result["descriptorCount"], 2)

    def test_duplicate_id_without_index_refused(self):
        document = copy.deepcopy(GOOD)
        run = document["runs"][0]
        run["tool"]["driver"]["rules"].append({"id": "CA5394"})
        with self.assertRaisesRegex(ValueError, "Ambiguous"):
            aggregate_sarif(document)

    def test_unused_duplicate_descriptors_do_not_block_empty_inventory(self):
        document = copy.deepcopy(GOOD)
        run = document["runs"][0]
        run["tool"]["driver"]["rules"].append({"id": "CA5394"})
        run["results"] = []
        result = aggregate_sarif(document)
        self.assertEqual(result["diagnostics"], 0)
        self.assertEqual(result["duplicateRuleIdCount"], 1)

    def test_rule_index_out_of_range_or_invalid_refused(self):
        for index in (-1, 1, True, "0", None):
            with self.subTest(index=index):
                document = copy.deepcopy(GOOD)
                document["runs"][0]["results"][0]["ruleIndex"] = index
                with self.assertRaisesRegex(ValueError, "descriptor index"):
                    aggregate_sarif(document)

    def test_rule_index_different_id_refused(self):
        document = copy.deepcopy(GOOD)
        run = document["runs"][0]
        run["tool"]["driver"]["rules"].append({"id": "CA0000"})
        run["results"][0]["ruleIndex"] = 1
        with self.assertRaisesRegex(ValueError, "ID does not match"):
            aggregate_sarif(document)

    def test_nested_descriptor_reference(self):
        document = copy.deepcopy(GOOD)
        item = document["runs"][0]["results"][0]
        del item["ruleId"]
        item["rule"] = {"id": "CA5394", "index": 0}
        self.assertEqual(aggregate_sarif(document)["categories"], {"security": 1})

    def test_conflicting_descriptor_indices_refused(self):
        document = copy.deepcopy(GOOD)
        run = document["runs"][0]
        run["tool"]["driver"]["rules"].append({"id": "CA5394"})
        run["results"][0].update({"ruleIndex": 0, "rule": {"id": "CA5394", "index": 1}})
        with self.assertRaisesRegex(ValueError, "Conflicting diagnostic descriptor indices"):
            aggregate_sarif(document)

    def test_conflicting_descriptor_ids_refused(self):
        document = copy.deepcopy(GOOD)
        document["runs"][0]["results"][0]["rule"] = {"id": "CA0000", "index": 0}
        with self.assertRaisesRegex(ValueError, "Conflicting diagnostic identities"):
            aggregate_sarif(document)

    def test_unsupported_component_refused(self):
        document = copy.deepcopy(GOOD)
        document["runs"][0]["results"][0]["rule"] = {"id": "CA5394", "toolComponent": {"index": 0}}
        with self.assertRaisesRegex(ValueError, "Unsupported compiler"):
            aggregate_sarif(document)

    def test_descriptor_suppressions_aggregated_without_rule_details(self):
        document = copy.deepcopy(GOOD)
        props = document["runs"][0]["tool"]["driver"]["rules"][0]["properties"]
        props.update({"isEverSuppressed": True, "suppressionKinds": ["external", "inSource"]})
        result = aggregate_sarif(document)
        self.assertEqual(result["descriptorSuppression"], {"everSuppressed": 1, "external": 1, "inSource": 1})
        self.assertNotIn("CA5394", json.dumps(result))

    def test_roslyn_documented_string_true_is_counted(self):
        document = copy.deepcopy(GOOD)
        props = document["runs"][0]["tool"]["driver"]["rules"][0]["properties"]
        props.update({"isEverSuppressed": "true", "suppressionKinds": ["external"]})
        result = aggregate_sarif(document)
        self.assertEqual(result["descriptorSuppression"],
                         {"everSuppressed": 1, "external": 1, "inSource": 0})

    def test_false_string_and_absent_flag_are_not_truthy(self):
        for props in ({}, {"isEverSuppressed": False}, {"isEverSuppressed": "false"}):
            with self.subTest(props=props):
                self.assertEqual(descriptor_suppression_state(props), (False, []))

    def test_malformed_flag_refused(self):
        for flag in (1, 0, None, "TRUE", "1", "yes", "", [], {}):
            with self.subTest(flag=flag):
                with self.assertRaisesRegex(ValueError, "suppression flag"):
                    descriptor_suppression_state({"isEverSuppressed": flag})

    def test_conflicting_suppression_metadata_refused(self):
        for props in (
            {"isEverSuppressed": "false", "suppressionKinds": ["inSource"]},
            {"isEverSuppressed": "true"},
            {"suppressionKinds": ["external"]},
        ):
            with self.subTest(props=props):
                with self.assertRaisesRegex(ValueError, "Conflicting"):
                    descriptor_suppression_state(props)

    def test_invalid_or_duplicate_suppression_kind_refused(self):
        for kinds in ("external", ["unknown"], [1], ["inSource", "inSource"], [{}]):
            with self.subTest(kinds=kinds):
                with self.assertRaisesRegex(ValueError, "suppression kinds"):
                    descriptor_suppression_state(
                        {"isEverSuppressed": "true", "suppressionKinds": kinds}
                    )

    def test_analyzer_failure_refused(self):
        document = copy.deepcopy(GOOD)
        document["runs"][0]["results"][0]["ruleId"] = "AD0001"
        with self.assertRaisesRegex(ValueError, "execution failed"):
            aggregate_sarif(document)

    def test_wrong_producer_refused(self):
        document = copy.deepcopy(GOOD)
        document["runs"][0]["tool"]["driver"]["name"] = "Other"
        with self.assertRaisesRegex(ValueError, "producer"):
            aggregate_sarif(document)

    def test_invalid_result_refused(self):
        document = copy.deepcopy(GOOD)
        document["runs"][0]["results"][0]["level"] = "invalid"
        with self.assertRaisesRegex(ValueError, "level"):
            aggregate_sarif(document)

    def test_missing_run_refused(self):
        with self.assertRaisesRegex(ValueError, "one compiler"):
            aggregate_sarif({"version": "2.1.0", "runs": []})

    def test_duplicate_json_keys_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "data.json"
            path.write_text('{"a": 1, "a": 2}', encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "Duplicate"):
                load_json(path)

    def test_analyzer_identity_and_digest(self):
        with tempfile.TemporaryDirectory() as directory:
            sdk = Path(directory) / "sdk"
            sdk.mkdir()
            dll = sdk / "example.dll"
            dll.write_bytes(b"original")
            expected = {"example.dll": {"path": "example.dll",
                                       "sha256": hashlib.sha256(b"original").hexdigest()}}
            require_sdk_analyzers([str(dll)], sdk, expected)
            dll.write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError, "identity"):
                require_sdk_analyzers([str(dll)], sdk, expected)

    def test_duplicate_analyzer_refused(self):
        with self.assertRaisesRegex(ValueError, "ambiguous"):
            require_sdk_analyzers(["/tmp/example.dll", "/tmp/example.dll"],
                                  Path("/tmp"), {"example.dll": {}})


class InventoryExecutionTests(unittest.TestCase):
    """Real local Git/file checks with a synthetic compiler output producer.

    The fake build supplies only test records; this does not qualify a real SDK
    or a product scan. The existing hosted SDK qualification stays independent.
    """
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve()
        self.root = self.home / "repo"
        self.root.mkdir()
        self.sdk = self.home / "dotnet" / "sdk" / "11.0.100"
        self.sdk.mkdir(parents=True)
        self.analyzer = self.write(self.sdk / "analyzers" / "example.dll", b"synthetic analyzer")
        notice = self.write(self.sdk.parent.parent / "LICENSE.txt", b"synthetic notice")
        projects = []
        self.sources = {}
        for index in range(5):
            name = f"Fixture{index}"
            relative = f"src/{name}/{name}.csproj"
            project = self.write(self.root / relative, b"<Project />\n")
            self.sources[relative] = self.write(project.parent / "Example.cs", b"class Example {}\n")
            projects.append(relative)
        self.extra_source = self.write(self.root / "src/Uncompiled.cs", b"class Uncompiled {}\n")
        self.write(self.root / "Coglatas.slnx", (
            "<Solution>" + "".join(f'<Project Path="{p}" />' for p in projects) +
            '<Project Path="tests/Other.csproj" /></Solution>\n').encode())
        self.write(self.root / "global.json", b'{"sdk":{"version":"11.0.100"}}\n')
        self.git("init", "-q")
        self.git("config", "user.name", "Synthetic test")
        self.git("config", "user.email", "test@example.invalid")
        self.git("config", "core.autocrlf", "false")
        self.git("add", ".")
        self.git("-c", "commit.gpgsign=false", "commit", "-qm", "synthetic source")
        self.sha = self.git("rev-parse", "HEAD")
        expected = {
            "rule": "CA5394",
            "distributionNotices": {"LICENSE.txt": inventory.digest(notice)},
            "evaluatedSdkAnalyzers": {
                self.analyzer.name: {"path": "analyzers/example.dll",
                                     "sha256": inventory.digest(self.analyzer)}
            },
        }
        self.policy = {
            "schemaVersion": 1, "status": "INVENTORY_ONLY", "sdkVersion": "11.0.100",
            "targetFramework": "net11.0", "projects": projects,
            "analysisProperties": {"EnableNETAnalyzers": "true", "AnalysisModeSecurity": "All",
                                   "RunAnalyzers": "true", "RunAnalyzersDuringBuild": "true"},
            "syntheticControl": expected,
        }
        self.control = {**copy.deepcopy(expected), "sourceSha": self.sha,
                        "runId": "123", "attempt": "1", "sdkVersion": "11.0.100",
                        "status": "SYNTHETIC_CONTROL_PASS"}
        self.calls = []
        self.build_fault = None
        for context in (
            patch.object(inventory, "ROOT", self.root),
            patch.dict(os.environ, {"GITHUB_SHA": self.sha, "GITHUB_RUN_ID": "123",
                                    "GITHUB_RUN_ATTEMPT": "1"}),
            patch.object(inventory, "installed_sdk", return_value=self.sdk),
            patch.object(inventory, "run_private", side_effect=self.fake_build),
        ):
            context.start()
            self.addCleanup(context.stop)

    @staticmethod
    def write(path, data):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return path

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, text=True).strip()

    def fake_build(self, args, log, phase):
        self.calls.append((phase, list(args)))
        log.write_bytes(("synthetic " + phase).encode())
        if phase != "Build":
            return
        private = log.parent
        for relative, source in self.sources.items():
            stem = Path(relative).stem
            prefix = private / stem
            prefix.with_suffix(".profile").write_text(
                "\n".join([str(self.root / relative), "net11.0", "true", "All", "true", "true"]) + "\n",
                encoding="utf-8")
            prefix.with_suffix(".analyzers").write_text(str(self.analyzer) + "\n", encoding="utf-8")
            prefix.with_suffix(".compile").write_text(str(source) + "\n", encoding="utf-8")
            prefix.with_suffix(".sarif").write_text(json.dumps(GOOD), encoding="utf-8")
        first = private / Path(self.policy["projects"][0]).stem
        if self.build_fault == "missing":
            first.with_suffix(".compile").unlink()
        elif self.build_fault == "profile":
            first.with_suffix(".profile").write_text("unexpected profile\n", encoding="utf-8")
        elif self.build_fault == "analyzer":
            first.with_suffix(".analyzers").write_text("/tmp/unrelated.dll\n", encoding="utf-8")
        elif self.build_fault == "compile":
            generated = self.write(self.root / "generated.cs", b"class Generated {}\n")
            first.with_suffix(".compile").write_text(str(generated) + "\n", encoding="utf-8")
        elif self.build_fault == "dirty":
            self.extra_source.write_bytes(b"class Changed {}\n")

    def execute(self):
        return inventory.qualify(self.policy, self.control)

    def test_five_project_inventory_and_uncompiled_source_accounting(self):
        result = self.execute()
        self.assertEqual([phase for phase, _ in self.calls], ["Restore", "Build"])
        build = self.calls[1][1]
        self.assertIn("--no-restore", build)
        self.assertIn("-p:AnalysisModeSecurity=All", build)
        self.assertEqual(result["sourceSha"], self.sha)
        self.assertEqual(result["treeSha"], self.git("rev-parse", "HEAD^{tree}"))
        self.assertEqual(result["trackedSourceCsFiles"], 6)
        self.assertEqual(result["trackedCompiledCsFiles"], 5)
        self.assertEqual(result["trackedCsFilesNotInCompileInputs"], 1)
        self.assertEqual(len(result["projects"]), 5)
        self.assertTrue(all(p["trackedCompiledFiles"] == 1 and p["diagnostics"] == 1
                            for p in result["projects"]))
        self.assertEqual(result["qualityStatus"], "NOT_EVALUATED")
        self.assertEqual(result["releaseAdmission"], "NOT_EVALUATED")
        self.assertNotIn("private example", json.dumps(result))
        self.assertNotIn(str(self.home), json.dumps(result))

    @unittest.skipUnless(os.name == "posix", "Local review requires POSIX permissions")
    def test_local_review_is_private_and_not_a_hosted_receipt(self):
        parent = self.home / "review"
        parent.mkdir(mode=0o700)
        clean_env = {key: value for key, value in os.environ.items()
                     if key not in inventory.LOCAL_CI_MARKERS}
        with patch.dict(os.environ, clean_env, clear=True):
            output = inventory.review_local(self.policy, parent)
        self.assertTrue(output.is_relative_to(parent))
        self.assertEqual(output.stat().st_mode & 0o777, 0o600)
        self.assertEqual(output.parent.stat().st_mode & 0o777, 0o700)
        row = json.loads(output.read_bytes())
        self.assertEqual(row["status"], "LOCAL_PRIVATE_DIAGNOSTIC_REVIEW_ONLY")
        self.assertEqual(row["sourceSha"], self.sha)
        self.assertEqual(row["syntheticControlStatus"], "NOT_EXECUTED_IN_LOCAL_REVIEW")
        self.assertEqual(row["releaseAdmission"], "NOT_EVALUATED")
        self.assertNotIn("runId", row)
        self.assertEqual(len(row["projects"]), 5)
        self.assertTrue(all(p["diagnostics"][0]["ruleId"] == "CA5394" for p in row["projects"]))
        self.assertNotIn("private example", json.dumps(row))
        self.assertNotIn("CA5394", json.dumps(row["aggregate"]))

    @unittest.skipUnless(os.name == "posix", "Local review requires POSIX permissions")
    def test_local_review_refuses_ci_and_unsafe_destinations_before_build(self):
        parent = self.home / "review"
        parent.mkdir(mode=0o700)
        with self.assertRaisesRegex(ValueError, "refused in CI"):
            inventory.review_local(self.policy, parent)
        clean_env = {key: value for key, value in os.environ.items()
                     if key not in inventory.LOCAL_CI_MARKERS}
        with patch.dict(os.environ, clean_env, clear=True):
            for path in (self.root, self.root / "src"):
                with self.subTest(path=path), self.assertRaisesRegex(ValueError, "outside the repository"):
                    inventory.review_local(self.policy, path)
            parent.chmod(0o755)
            with self.assertRaisesRegex(ValueError, "owner-only"):
                inventory.review_local(self.policy, parent)
            parent.chmod(0o700)
            alias = self.home / "alias"
            alias.symlink_to(parent, target_is_directory=True)
            with self.assertRaisesRegex(ValueError, "real directory"):
                inventory.review_local(self.policy, alias)
        self.assertEqual(self.calls, [])

    def test_wrong_source_and_run_refused_before_build(self):
        for env, message in (({"GITHUB_SHA": "a" * 40}, "Wrong source"),
                             ({"GITHUB_RUN_ATTEMPT": "0"}, "Invalid run")):
            with self.subTest(env=env), patch.dict(os.environ, env):
                with self.assertRaisesRegex(ValueError, message):
                    self.execute()
        self.assertEqual(self.calls, [])

    def test_invalid_policy_and_project_scope_refused(self):
        self.policy["status"] = "APPROVED"
        with self.assertRaisesRegex(ValueError, "Invalid inventory policy"):
            self.execute()
        self.policy["status"] = "INVENTORY_ONLY"
        self.policy["projects"].pop()
        with self.assertRaisesRegex(ValueError, "source-project scope"):
            self.execute()
        self.assertEqual(self.calls, [])

    def test_dirty_source_refused_before_build(self):
        self.extra_source.write_bytes(b"class Changed {}\n")
        with self.assertRaisesRegex(ValueError, "Tracked source is not clean"):
            self.execute()
        self.assertEqual(self.calls, [])

    def test_repository_sdk_pin_change_refused(self):
        self.policy["sdkVersion"] = "other"
        with self.assertRaisesRegex(ValueError, "Repository SDK changed"):
            self.execute()
        self.assertEqual(self.calls, [])

    def test_stale_control_receipt_refused(self):
        self.control["attempt"] = "2"
        with self.assertRaisesRegex(ValueError, "Current-run synthetic control"):
            self.execute()
        self.assertEqual(self.calls, [])

    def test_control_analyzer_identity_change_refused(self):
        self.control["evaluatedSdkAnalyzers"] = {}
        with self.assertRaisesRegex(ValueError, "qualified distribution"):
            self.execute()
        self.assertEqual(self.calls, [])

    def test_installed_notice_digest_change_refused(self):
        (self.sdk.parent.parent / "LICENSE.txt").write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "notice digest mismatch"):
            self.execute()
        self.assertEqual(self.calls, [])

    def test_unreviewed_analysis_profile_refused(self):
        self.policy["analysisProperties"]["RunAnalyzers"] = "false"
        with self.assertRaisesRegex(ValueError, "Unexpected analysis profile"):
            self.execute()
        self.assertEqual(self.calls, [])

    def test_missing_project_evidence_refused(self):
        self.build_fault = "missing"
        with self.assertRaisesRegex(ValueError, "Missing project compile evidence"):
            self.execute()

    def test_unexpected_effective_profile_refused(self):
        self.build_fault = "profile"
        with self.assertRaisesRegex(ValueError, "Effective project analysis profile"):
            self.execute()

    def test_unexpected_analyzer_list_refused(self):
        self.build_fault = "analyzer"
        with self.assertRaisesRegex(ValueError, "Missing or ambiguous required analyzer"):
            self.execute()

    def test_compile_input_without_tracked_sources_refused(self):
        self.build_fault = "compile"
        with self.assertRaisesRegex(ValueError, "No tracked C# sources"):
            self.execute()

    def test_build_changes_to_tracked_sources_refused(self):
        self.build_fault = "dirty"
        with self.assertRaisesRegex(ValueError, "Build modified tracked"):
            self.execute()


class PrivateProcessTests(unittest.TestCase):
    def test_private_process_success_and_empty_log(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            log = root / "capture.log"
            with patch.object(inventory, "ROOT", root):
                inventory.run_private([sys.executable, "-c", "print('synthetic')"], log, "Restore")
                self.assertIn(b"synthetic", log.read_bytes())
                with self.assertRaisesRegex(ValueError, "produced no log"):
                    inventory.run_private([sys.executable, "-c", "pass"], log, "Restore")

    def test_private_process_exit_does_not_expose_raw_output(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            with patch.object(inventory, "ROOT", root):
                with self.assertRaisesRegex(ValueError, r"Build failed \(exit 7\)") as caught:
                    inventory.run_private([sys.executable, "-c", "print('private fixture'); raise SystemExit(7)"],
                                          root / "capture.log", "Build")
                self.assertNotIn("private fixture", str(caught.exception))

    def test_private_process_reported_analyzer_failure_refused(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            with patch.object(inventory, "ROOT", root):
                with self.assertRaisesRegex(ValueError, "loading/execution failure"):
                    inventory.run_private([sys.executable, "-c", "print('warning AD0001: synthetic')"],
                                          root / "capture.log", "Build")


if __name__ == "__main__":
    unittest.main()
