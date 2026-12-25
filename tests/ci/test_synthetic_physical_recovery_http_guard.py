#!/usr/bin/env python3
"""Loopback-only, secret-free controls for the draft physical-recovery HTTP client."""

from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import json
from pathlib import Path
import tempfile
import os
import secrets
import threading
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[2]
PROBE_FILE = ROOT / "scripts/ci/synthetic-physical-recovery-probe.py"
SPEC = importlib.util.spec_from_file_location("synthetic_physical_recovery_probe", PROBE_FILE)
if SPEC is None or SPEC.loader is None:
    raise RuntimeError("Cannot import the recovery probe.")
PROBE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(PROBE)


class LocalRedirectFixture(ThreadingHTTPServer):
    redirect_status = 302
    unexpected_requests = 0


class SyntheticHandler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        self.respond()

    def do_POST(self) -> None:
        self.respond()

    def respond(self) -> None:
        if self.path == "/redirect":
            self.send_response(self.server.redirect_status)
            self.send_header("Location", f"http://127.0.0.1:{self.server.server_port}/unexpected")
            self.end_headers()
        elif self.path == "/unexpected":
            self.server.unexpected_requests += 1
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"redirect was followed")
        elif self.path == "/ok":
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"synthetic-ok")
        else:
            self.send_response(403)
            self.end_headers()
            self.wfile.write(b"denied")

    def log_message(self, format: str, *args: object) -> None:
        pass


class RecoveryHttpRedirectTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.server = LocalRedirectFixture(("127.0.0.1", 0), SyntheticHandler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=5)

    def test_all_supported_redirects_fail_closed_for_get_and_post(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            app = PROBE.SyntheticApplication(ROOT, Path(tmp))
            app.origin = f"http://127.0.0.1:{self.server.server_port}"
            for code in (301, 302, 303, 307, 308):
                for body in (None, {"syntheticPassword": secrets.token_urlsafe(24)}):
                    with self.subTest(redirect_status=code, method="POST" if body else "GET"):
                        self.server.redirect_status = code
                        with self.assertRaisesRegex(PROBE.ProbeFailure, "^APPLICATION_REDIRECT_FORBIDDEN$"):
                            app.request("/redirect", body)
            self.assertEqual(self.server.unexpected_requests, 0)

    def test_allowed_loopback_success_and_nonredirect_denial(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            app = PROBE.SyntheticApplication(ROOT, Path(tmp))
            app.origin = f"http://127.0.0.1:{self.server.server_port}"
            self.assertEqual(app.request("/ok"), (200, b"synthetic-ok"))
            self.assertEqual(app.request("/deny"), (403, b"denied"))
            self.assertEqual(self.server.unexpected_requests, 0)


class RecoveryProbePathBoundaryTests(unittest.TestCase):
    def test_reproduction_uses_hosted_workflow_not_unadmitted_local_probe(self) -> None:
        guide = (ROOT / "docs/verification/synthetic-physical-recovery-candidate.md").read_text(
            encoding="utf-8")
        workflow = (ROOT / ".github/workflows/synthetic-physical-recovery.yml").read_text(
            encoding="utf-8")
        caller = (ROOT / "scripts/ci/run-synthetic-physical-recovery-ci.py").read_text(
            encoding="utf-8")
        reproduction = guide.split("## Reproduction and evidence", 1)[1].split(
            "The probe checks collisions", 1)[0]
        self.assertIn("bounded-synthetic-candidate", reproduction)
        self.assertIn("run-synthetic-physical-recovery-ci.py", reproduction)
        self.assertNotIn("python scripts/ci/synthetic-physical-recovery-probe.py", reproduction)
        self.assertNotIn("--original-ef-ddl work/", reproduction)
        self.assertIn("RUNNER_TEMP", reproduction)
        self.assertIn("run-synthetic-physical-recovery-ci.py", workflow)
        self.assertIn('tempfile.mkdtemp(prefix="cgr-", dir=os.environ["RUNNER_TEMP"])', caller)
        self.assertIn('"--original-ef-ddl", str(ddl)', caller)
        self.assertIn('"--evidence-dir", str(evidence)', caller)

    def test_ci_recovery_admission_accepts_only_owned_private_fresh_paths(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            runner = Path(directory)
            private = runner / "cgr-isolated-fixture"
            private.mkdir(mode=0o700)
            ddl = private / "original.sql"
            ddl.write_bytes(b"CREATE TABLE synthetic_recovery_fixture (id integer);")
            evidence = private / "e"
            selected = {
                "RUNNER_TEMP": str(runner),
                "COGLATAS_RECOVERY_RUNNER_ENVIRONMENT": "github-hosted",
                "GITHUB_EVENT_NAME": "pull_request",
                "RUNNER_OS": "Linux",
            }
            with patch.dict(os.environ, selected):
                self.assertEqual((ddl, evidence), PROBE.admit_ephemeral_probe_paths(ddl, evidence))
                main = {"GITHUB_EVENT_NAME": "push", "GITHUB_REPOSITORY_ID": "1261244608", "GITHUB_REPOSITORY": "Coglatate/Coglatas",
                        "GITHUB_REF": "refs/heads/main", "GITHUB_SHA": "a" * 40,
                        "COGLATAS_PR_HEAD_SHA": "", "COGLATAS_PR_BASE_SHA": ""}
                with patch.dict(os.environ, main):
                    self.assertEqual((ddl, evidence), PROBE.admit_ephemeral_probe_paths(ddl, evidence))
                    for change in ({"GITHUB_REPOSITORY_ID": "98765"}, {"GITHUB_REPOSITORY_ID": ""},
                                   {"GITHUB_REF": "refs/heads/other"}, {"GITHUB_SHA": "bad"},
                                   {"COGLATAS_PR_HEAD_SHA": "b" * 40},
                                   {"COGLATAS_PR_BASE_SHA": "c" * 40}):
                        with self.subTest(change=change), patch.dict(os.environ, change), \
                             self.assertRaises(PROBE.ProbeFailure):
                            PROBE.admit_ephemeral_probe_paths(ddl, evidence)
                for invalid_ddl, invalid_evidence in (
                    (ddl, runner / "external"),
                    (ddl, private / "other"),
                    (ddl, private / "e/../e"),
                    (private / "other.sql", evidence),
                    (runner / "foreign.sql", evidence),
                ):
                    with self.subTest(ddl=invalid_ddl, evidence=invalid_evidence):
                        with self.assertRaises(PROBE.ProbeFailure):
                            PROBE.admit_ephemeral_probe_paths(invalid_ddl, invalid_evidence)
                evidence.symlink_to(runner, target_is_directory=True)
                with self.assertRaises(PROBE.ProbeFailure):
                    PROBE.admit_ephemeral_probe_paths(ddl, evidence)
                evidence.unlink()
                other = private / "other.sql"
                other.write_bytes(b"SELECT 1;")
                ddl.unlink()
                ddl.symlink_to(other)
                with self.assertRaises(PROBE.ProbeFailure):
                    PROBE.admit_ephemeral_probe_paths(ddl, evidence)
                ddl.unlink()
                ddl.write_bytes(b"SELECT 1;")
                private.chmod(0o755)
                with self.assertRaises(PROBE.ProbeFailure):
                    PROBE.admit_ephemeral_probe_paths(ddl, evidence)
                private.chmod(0o700)
            with self.assertRaises(PROBE.ProbeFailure):
                PROBE.admit_ephemeral_probe_paths(ddl, evidence)



    def test_probe_checkout_identity_rejects_forgery_and_admits_only_exact_source(self):
        for source, admitted in (("b" * 40, False), ("malformed", False), ("a" * 40, True)):
            with self.subTest(source=source), tempfile.TemporaryDirectory() as directory:
                ddl, evidence = Path(directory) / "original.sql", Path(directory) / "e"
                ddl.write_bytes(b"CREATE TABLE synthetic_identity_control (id integer);")
                argv = ["probe", "--execute-isolated-synthetic", "--postgres-image-id", "sha256:" + "a" * 64,
                        "--original-ef-ddl", str(ddl), "--evidence-dir", str(evidence)]
                with patch("sys.argv", argv), patch.dict(os.environ, {"GITHUB_SHA": "a" * 40}), \
                     patch.object(PROBE, "admit_ephemeral_probe_paths", return_value=(ddl, evidence)), \
                     patch.object(PROBE, "run", return_value=(source + "\n").encode()), \
                     patch.object(PROBE, "docker", side_effect=PROBE.ProbeFailure("IDENTITY_CONTROL_STOP")) as docker, \
                     patch("builtins.print"):
                    if admitted:
                        # Stop at the first mocked daemon observation: no real Docker is invoked.
                        self.assertEqual(PROBE.main(), 1)
                        docker.assert_called_once_with("info", "--format", "{{.ServerVersion}}")
                        receipt = json.loads((evidence / "receipt.json").read_bytes())
                        self.assertEqual(receipt["sourceSha"], source)
                        self.assertEqual(receipt["status"], "FAIL")
                        self.assertEqual(receipt["failureCategory"], "IDENTITY_CONTROL_STOP")
                        self.assertEqual(receipt["cleanupState"], "INCOMPLETE")
                    else:
                        with self.assertRaisesRegex(PROBE.ProbeFailure, "SOURCE_IDENTITY_REJECTED"):
                            PROBE.main()
                        docker.assert_not_called()


class RecoveryApplicationIsolationTests(unittest.TestCase):
    def test_application_launch_masks_docker_socket_and_drops_privileges(self) -> None:
        with patch.object(os, "getuid", return_value=1001), patch.object(os, "getgid", return_value=1002):
            command = PROBE.application_command(Path("/work/web"), Path("/state"), Path("/postgres"),
                                                Path("/private/cid"), 8011, ["FIXTURE"])
        self.assertEqual(command[:3], PROBE.DOCKER + ["run"])
        options = command[3:]
        for option, value in [("--user", "1001:1002"), ("--cap-drop", "ALL"),
                              ("--security-opt", "no-new-privileges"), ("--env", "FIXTURE"),
                              ("--publish", "127.0.0.1:8011:8080")]:
            self.assertEqual(options[options.index(option) + 1], value)
        self.assertIn("--read-only", options)
        self.assertIn("--rm", options)
        self.assertEqual([options[i + 1] for i, item in enumerate(options) if item == "--mount"], [
            "type=bind,source=/work/web,target=/work/web,readonly",
            "type=bind,source=/postgres,target=/postgres,readonly",
            "type=bind,source=/state,target=/state"])
        self.assertNotIn("docker.sock", " ".join(options))
        self.assertEqual(options[-3], PROBE.application_image())
        self.assertIn(PROBE.application_image(), (ROOT / "Dockerfile").read_text())
        self.assertIn("subprocess.Popen(command, env=environment", PROBE_FILE.read_text())

    def test_runtime_requires_a_single_digest_pin(self):
        runtime = PROBE.application_image()
        for value in (runtime.split("@")[0], "other.example/runtime:11", runtime + " AS runtime\nFROM " + runtime):
            with patch.object(Path, "read_text", return_value=f"FROM {value} AS runtime"), self.assertRaises(PROBE.ProbeFailure):
                PROBE.application_image()

    def test_no_privileged_or_ambiguous_mount_fallback(self):
        for uid, web in ((0, "/work/web"), (1001, "/work,other"), (1001, "web")):
            with patch.object(os, "getuid", return_value=uid), patch.object(os, "getgid", return_value=1002):
                with self.assertRaises(PROBE.ProbeFailure):
                    PROBE.application_command(Path(web), Path("/state"), Path("/postgres"),
                                              Path("/private/cid"), 8011, [])


if __name__ == "__main__":
    unittest.main()
