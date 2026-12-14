#!/usr/bin/env python3
"""Synthetic reference/structure controls for optional certificate deployment."""
import copy
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

TOOL = Path(__file__).with_name("data-protection-compose.py")
SPEC = importlib.util.spec_from_file_location("data_protection_compose", TOOL)
dp = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(dp)


class CertificateComposeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="dp-compose-test-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.source = self.root / "source"
        self.source.mkdir()
        self.manifest = self.root / "manifest.json"
        self.marker = "synthetic-reference-only-control"
        self.current = self.pair("current")
        self.previous = [self.pair("previous-" + str(i)) for i in range(4)]
        self.write_manifest()

    def pair(self, label):
        pfx = self.root / (label + ".pfx")
        password = self.root / (label + ".credential")
        for file in (pfx, password):
            file.write_text(self.marker, encoding="utf-8")
            file.chmod(0o400)
        return {"pfxFile": str(pfx), "passwordFile": str(password)}

    def write_manifest(self, previous=None, current=None):
        document = {"schemaVersion": 1, "current": current or self.current,
                    "previous": [] if previous is None else previous}
        self.manifest.write_text(json.dumps(document), encoding="utf-8")
        self.manifest.chmod(0o600)

    def overlay(self, service="web"):
        return dp.overlay_for(service, str(self.manifest), self.source)

    def rendered(self, overlay, service="web"):
        document = copy.deepcopy(overlay)
        document["services"][service]["environment"]["DataProtection__KeysPath"] = dp.KEYS_PATH
        document["services"]["postgres"] = {"environment": {}, "secrets": []}
        return document

    def cli(self):
        return subprocess.run([sys.executable, str(TOOL), "--service", "web",
                               "--source-root", str(self.source),
                               "--manifest", str(self.manifest)],
                              capture_output=True, text=True, check=False)

    def test_current_and_maximum_previous_reference_scope(self):
        for service in ("app", "web"):
            for count in range(5):
                with self.subTest(service=service, count=count):
                    self.write_manifest(previous=self.previous[:count])
                    overlay = self.overlay(service)
                    self.assertEqual(set(overlay["services"]), {service})
                    self.assertEqual(len(overlay["secrets"]), 2 * (count + 1))
                    self.assertEqual(overlay["services"][service]["environment"][dp.PREFIX + "Mode"], "Certificate")
                    self.assertNotIn(self.marker, json.dumps(overlay))
                    dp.validate_rendered(self.rendered(overlay, service), service, overlay)

    def test_default_render_has_no_certificate_configuration(self):
        dp.validate_rendered({"services": {"app": {}, "postgres": {}}}, "app", None)
        with self.assertRaises(dp.ConfigurationError):
            dp.validate_rendered(self.rendered(self.overlay()), "web", None)

    def test_invalid_manifest_and_reference_controls(self):
        cases = [
            ("schema", {"schemaVersion": True, "current": self.current, "previous": []}),
            ("unknown", {"schemaVersion": 1, "current": self.current, "previous": [], "raw": self.marker}),
            ("too-many", {"schemaVersion": 1, "current": self.current, "previous": self.previous + [self.current]}),
            ("repeat", {"schemaVersion": 1, "current": self.current, "previous": [self.current]}),
            ("missing", {"schemaVersion": 1, "current": {"pfxFile": self.current["pfxFile"]}, "previous": []}),
            ("raw", {"schemaVersion": 1, "current": {**self.current, "password": self.marker}, "previous": []}),
            ("relative", {"schemaVersion": 1, "current": {**self.current, "pfxFile": "relative.pfx"}, "previous": []}),
            ("interpolation", {"schemaVersion": 1, "current": {**self.current, "pfxFile": "/tmp/$secret"}, "previous": []}),
        ]
        for name, document in cases:
            with self.subTest(name=name):
                self.manifest.write_text(json.dumps(document), encoding="utf-8")
                result = self.cli()
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, "")
                self.assertEqual(result.stderr, "Data Protection certificate deployment configuration is invalid.\n")
        self.manifest.write_text('{"schemaVersion":1,"schemaVersion":1,"current":{},"previous":[]}', encoding="utf-8")
        self.assertEqual(self.cli().returncode, 1)

    def test_private_files_outside_source_tree(self):
        file = Path(self.current["pfxFile"])
        for mode in (0o644, 0o440, 0o000, 0o700):
            with self.subTest(mode=mode):
                file.chmod(mode)
                with self.assertRaises(dp.ConfigurationError):
                    self.overlay()
        file.chmod(0o400)
        symlink = self.root / "link.pfx"
        symlink.symlink_to(file)
        hardlink = self.root / "hardlink.pfx"
        os.link(file, hardlink)
        with self.assertRaises(dp.ConfigurationError):
            self.overlay()
        hardlink.unlink()
        inside = self.source / "inside.pfx"
        inside.write_text(self.marker, encoding="utf-8")
        inside.chmod(0o400)
        for invalid in (symlink, inside, self.source, self.root / "missing.pfx"):
            with self.subTest(kind=invalid.name):
                self.write_manifest(current={**self.current, "pfxFile": str(invalid)})
                self.assertEqual(self.cli().returncode, 1)

    def test_unsafe_manifest_and_file_size_rejected(self):
        self.manifest.chmod(0o644)
        self.assertEqual(self.cli().returncode, 1)
        self.manifest.chmod(0o600)
        password = Path(self.current["passwordFile"])
        password.chmod(0o600)
        for size in (0, dp.MAX_PASSWORD_BYTES + 1):
            with self.subTest(size=size):
                password.write_bytes(b"x" * size)
                self.assertEqual(self.cli().returncode, 1)

    def test_rendered_mount_environment_and_build_scope_rejected(self):
        self.write_manifest(previous=self.previous)
        overlay = self.overlay()
        for mutation in ("missing", "wrong-target", "other-service", "build", "source",
                         "environment", "case-alias", "duplicate", "shadow", "keys-path", "raw-source"):
            with self.subTest(mutation=mutation):
                document = self.rendered(overlay)
                web = document["services"]["web"]
                postgres = document["services"]["postgres"]
                name = web["secrets"][0]["source"]
                if mutation == "missing":
                    web["secrets"].pop()
                elif mutation == "wrong-target":
                    web["secrets"][0]["target"] = "/other"
                elif mutation == "other-service":
                    postgres["secrets"] = [copy.deepcopy(web["secrets"][0])]
                elif mutation == "build":
                    web["build"] = {"secrets": [{"source": name}]}
                elif mutation == "source":
                    document["secrets"][name]["file"] = "/other"
                elif mutation == "environment":
                    postgres["environment"][dp.PREFIX + "Mode"] = "Certificate"
                elif mutation == "case-alias":
                    web["environment"]["dataprotection:keyencryption:mode"] = "None"
                elif mutation == "duplicate":
                    web["secrets"].append(copy.deepcopy(web["secrets"][0]))
                elif mutation == "shadow":
                    web["volumes"] = [{"type": "bind", "target": "/run/secrets"}]
                elif mutation == "keys-path":
                    web["environment"]["DataProtection__KeysPath"] = "/wrong"
                elif mutation == "raw-source":
                    document["secrets"][name]["environment"] = "RAW"
                with self.assertRaises(dp.ConfigurationError):
                    dp.validate_rendered(document, "web", overlay)

    def test_compose_equivalent_normalized_target_is_accepted(self):
        overlay = self.overlay()
        document = self.rendered(overlay)
        for mount in document["services"]["web"]["secrets"]:
            mount["target"] = mount["source"]
        dp.validate_rendered(document, "web", overlay)


if __name__ == "__main__":
    unittest.main()
