#!/usr/bin/env python3
"""Positive and refusal controls for evaluated SDK analyzer identity."""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "sdk_probe", Path(__file__).with_name("qualify-sdk-security-analyzers.py")
)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class AnalyzerIdentityTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.sdk = Path(self.temp.name) / "sdk"
        self.root = self.sdk / "Sdks/Microsoft.NET.Sdk/analyzers"
        self.root.mkdir(parents=True)
        self.items = []
        for name in module.EXPECTED_ANALYZERS:
            path = self.root / name
            path.write_bytes(name.encode())
            self.items.append({"Identity": str(path), "FullPath": str(path)})

    def evaluate(self):
        return module.selected_analyzers(self.sdk, json.dumps({"Items": {"Analyzer": self.items}}))

    def test_evaluated_files_owned_by_sdk(self):
        result = self.evaluate()
        self.assertEqual(set(result), set(module.EXPECTED_ANALYZERS))
        for name, entry in result.items():
            self.assertEqual(entry["path"], f"Sdks/Microsoft.NET.Sdk/analyzers/{name}")
            self.assertEqual(len(entry["sha256"]), 64)

    def test_alternative_layout_inside_sdk(self):
        path = Path(self.items[0]["FullPath"])
        alternate = self.root / "nested" / path.name
        alternate.parent.mkdir()
        path.rename(alternate)
        self.items[0]["FullPath"] = str(alternate)
        self.assertIn("/nested/", self.evaluate()[path.name]["path"])

    def test_absent_analyzer_refused(self):
        self.items.pop()
        with self.assertRaisesRegex(ValueError, "exactly one"):
            self.evaluate()

    def test_duplicate_analyzer_refused(self):
        self.items.append(self.items[0].copy())
        with self.assertRaisesRegex(ValueError, "exactly one"):
            self.evaluate()

    def test_outside_sdk_refused(self):
        outside = Path(self.temp.name) / module.EXPECTED_ANALYZERS[0]
        outside.write_bytes(b"not SDK")
        self.items[0]["FullPath"] = str(outside)
        with self.assertRaisesRegex(ValueError, "not owned"):
            self.evaluate()

    def test_symlink_outside_sdk_refused(self):
        path = Path(self.items[0]["FullPath"])
        outside = Path(self.temp.name) / path.name
        outside.write_bytes(b"not SDK")
        path.unlink()
        path.symlink_to(outside)
        with self.assertRaisesRegex(ValueError, "not owned"):
            self.evaluate()

    def test_relative_path_refused(self):
        self.items[0]["FullPath"] = module.EXPECTED_ANALYZERS[0]
        with self.assertRaisesRegex(ValueError, "Non-absolute"):
            self.evaluate()

    def test_empty_file_refused(self):
        Path(self.items[0]["FullPath"]).write_bytes(b"")
        with self.assertRaisesRegex(ValueError, "Empty or invalid"):
            self.evaluate()


class QualificationExecutionTests(unittest.TestCase):
    """Real filesystem and Git with an explicitly synthetic SDK command producer."""

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve()
        self.root = self.home / "repo"
        self.root.mkdir()
        self.sdk = self.home / "dotnet" / "sdk" / "11.0.100"
        self.analyzer_root = self.sdk / "Sdks/Microsoft.NET.Sdk/analyzers"
        self.analyzer_root.mkdir(parents=True)
        self.items = []
        for name in module.EXPECTED_ANALYZERS:
            path = self.analyzer_root / name
            path.write_bytes(name.encode())
            self.items.append({"Identity": str(path), "FullPath": str(path)})
        distribution = self.sdk.parent.parent
        (distribution / "LICENSE.txt").write_text("MIT License\nSynthetic fixture", encoding="utf-8")
        (distribution / "ThirdPartyNotices.txt").write_text("Synthetic notice", encoding="utf-8")
        (self.root / "global.json").write_text('{"sdk":{"version":"11.0.100"}}\n', encoding="utf-8")
        self.git("init", "-q")
        self.git("config", "user.name", "Synthetic test")
        self.git("config", "user.email", "test@example.invalid")
        self.git("config", "core.autocrlf", "false")
        self.git("add", ".")
        self.git("-c", "commit.gpgsign=false", "commit", "-qm", "synthetic SDK pin")
        self.sha = self.git("rev-parse", "HEAD")
        self.output = self.root / "artifacts/control"
        self.actual_command = module.command
        self.events = []
        self.fault = None
        for context in (
            patch.object(module, "ROOT", self.root),
            patch.object(module, "command", side_effect=self.synthetic_command),
            patch.dict(os.environ, {"GITHUB_SHA": self.sha, "GITHUB_RUN_ID": "123",
                                    "GITHUB_RUN_ATTEMPT": "1"}),
        ):
            context.start()
            self.addCleanup(context.stop)

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, text=True).strip()

    def synthetic_command(self, args, cwd, log=None):
        if args[0] == "git":
            return self.actual_command(args, cwd, log)
        self.assertEqual(args[0], "dotnet")
        phase = args[1]
        if phase == "--version":
            return "11.0.101\n" if self.fault == "version" else "11.0.100\n"
        if phase == "--list-sdks":
            row = f"11.0.100 [{self.sdk.parent}]\n"
            return row * 2 if self.fault == "ambiguous_sdk" else row
        name = cwd.name
        self.assertIn(name, module.CONTROLS)
        self.assertEqual((cwd / "Fixture.cs").read_text(encoding="utf-8"), module.CONTROLS[name])
        self.events.append((name, phase))
        if phase == "restore":
            config = Path(args[args.index("--configfile") + 1])
            self.assertIn("<clear/>", config.read_text(encoding="utf-8"))
            self.assertEqual(json.loads((cwd.parent / "global.json").read_text(encoding="utf-8"))
                             ["sdk"]["rollForward"], "disable")
            result = "synthetic restore"
        elif phase == "msbuild":
            self.assertIn("-getItem:Analyzer", args)
            self.assertTrue(all(p in args for p in module.ANALYSIS_PROPERTIES))
            if self.fault == "different_analyzer" and name == "negative":
                (self.analyzer_root / module.EXPECTED_ANALYZERS[0]).write_bytes(b"changed analyzer")
            result = json.dumps({"Items": {"Analyzer": self.items}})
        elif phase == "build":
            self.assertIn("--no-restore", args)
            self.assertTrue(all(p in args for p in module.ANALYSIS_PROPERTIES))
            props = {"category": "Security"}
            items = []
            if name in ("positive", "suppressed"):
                items.append({"ruleId": module.RULE, "level": "warning"})
            if name == "suppressed":
                if self.fault != "missing_suppression_descriptor":
                    props.update({"isEverSuppressed": "true", "suppressionKinds": ["inSource"]})
                items[0]["suppressions"] = [{"kind": "inSource"}]
            if self.fault == "missing_native_detection" and name == "positive":
                items = []
            document = {"version": "2.1.0", "runs": [{
                "tool": {"driver": {"name": "Microsoft C# Compiler", "version": "synthetic",
                                    "rules": [{"id": module.RULE, "properties": props}]}},
                "results": items,
            }]}
            (cwd / "control.sarif").write_text(json.dumps(document), encoding="utf-8")
            result = f"warning {module.RULE}: synthetic\n" if name == "positive" else "synthetic build"
            if self.fault == "analyzer_failure" and name == "positive":
                result += "\nwarning AD0001: synthetic\n"
            if self.fault == "missing_build_detection" and name == "positive":
                result = "synthetic build"
        else:
            self.fail("Unexpected synthetic command")
        if log is not None:
            log.write_text(result, encoding="utf-8")
        return result

    def execute(self):
        return module.qualify(self.output)

    def test_three_controls_preserve_synthetic_only_status_and_digests(self):
        result = self.execute()
        self.assertEqual(result["sourceSha"], self.sha)
        self.assertEqual(result["runId"], "123")
        self.assertEqual(result["attempt"], "1")
        self.assertEqual(result["status"], "SYNTHETIC_CONTROL_PASS")
        self.assertEqual(result["productSastStatus"], "NOT_EVALUATED")
        self.assertEqual(result["releaseAdmission"], "NOT_EVALUATED")
        self.assertEqual(result["licenseReviewStatus"], "NOTICE_CAPTURED_REVIEW_PENDING")
        self.assertEqual(self.events, [(name, phase) for name in module.CONTROLS
                                       for phase in ("restore", "msbuild", "build")])
        self.assertEqual([c["diagnosticObserved"] for c in result["controls"]], [True, False, False])
        self.assertEqual(result["controls"][2]["nativeSarifAggregate"]["reportedSuppressed"], 1)
        for control in result["controls"]:
            name = control["control"]
            self.assertEqual(control["buildLogSha256"], module.digest(self.output / f"{name}-build.log"))
            self.assertEqual(control["evaluatedAnalyzerItemsSha256"],
                             module.digest(self.output / f"{name}-analyzer-items.json"))
            self.assertEqual(control["syntheticSarifSha256"],
                             module.digest(self.output / f"{name}-synthetic.sarif"))
        for name, expected in result["distributionNotices"].items():
            self.assertEqual(expected, module.digest(self.output / name))

    def test_invalid_run_and_wrong_source_refused(self):
        for env, message in (({"GITHUB_RUN_ATTEMPT": "0"}, "Invalid CI identity"),
                             ({"GITHUB_SHA": "a" * 40}, "Wrong source revision")):
            with self.subTest(env=env), patch.dict(os.environ, env):
                with self.assertRaisesRegex(ValueError, message):
                    self.execute()
        self.assertEqual(self.events, [])

    def test_wrong_sdk_pin_refused(self):
        self.fault = "version"
        with self.assertRaisesRegex(ValueError, "SDK differs"):
            self.execute()

    def test_ambiguous_sdk_installation_refused(self):
        self.fault = "ambiguous_sdk"
        with self.assertRaisesRegex(ValueError, "Cannot identify"):
            self.execute()

    def test_missing_distribution_notice_refused(self):
        (self.sdk.parent.parent / "ThirdPartyNotices.txt").unlink()
        with self.assertRaisesRegex(ValueError, "Missing installed distribution notice"):
            self.execute()

    def test_unreviewed_license_refused(self):
        (self.sdk.parent.parent / "LICENSE.txt").write_text("unrecognized fixture", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "requires separate review"):
            self.execute()

    def test_different_analyzers_between_controls_refused(self):
        self.fault = "different_analyzer"
        with self.assertRaisesRegex(ValueError, "different SDK analyzer binaries"):
            self.execute()

    def test_compiler_analyzer_failure_refused(self):
        self.fault = "analyzer_failure"
        with self.assertRaisesRegex(ValueError, "loading or execution failure"):
            self.execute()

    def test_missing_build_detection_refused(self):
        self.fault = "missing_build_detection"
        with self.assertRaisesRegex(ValueError, "Unexpected CA5394 detection"):
            self.execute()

    def test_missing_native_detection_refused(self):
        self.fault = "missing_native_detection"
        with self.assertRaisesRegex(ValueError, "Native compiler SARIF"):
            self.execute()

    def test_missing_suppression_descriptor_refused(self):
        self.fault = "missing_suppression_descriptor"
        with self.assertRaisesRegex(ValueError, "source-suppression metadata"):
            self.execute()

    def test_existing_evidence_directory_never_overwritten(self):
        self.output.mkdir(parents=True)
        prior = self.output / "prior.txt"
        prior.write_text("prior evidence", encoding="utf-8")
        with self.assertRaises(FileExistsError):
            self.execute()
        self.assertEqual(prior.read_text(encoding="utf-8"), "prior evidence")


class CommandTests(unittest.TestCase):
    def test_command_captures_real_process_output(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            log = root / "output.log"
            result = module.command([sys.executable, "-c", "print('synthetic')"], root, log)
            self.assertEqual(result.strip(), "synthetic")
            self.assertEqual(log.read_text(encoding="utf-8"), result)

    def test_command_preserves_failure_and_log(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            log = root / "output.log"
            with self.assertRaisesRegex(RuntimeError, "exit 7"):
                module.command([sys.executable, "-c", "print('synthetic'); raise SystemExit(7)"],
                               root, log)
            self.assertIn("synthetic", log.read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
