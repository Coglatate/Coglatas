#!/usr/bin/env python3
"""Offline positive and negative controls for AQ configuration preflight."""

import json
from pathlib import Path
import os
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parent


class DeploymentConfigTests(unittest.TestCase):
    def validate(self, include_public_surveys=False, **overrides):
        env = {
            "AllowedHosts": "localhost;aq.example.test",
            "Tenancy__DefaultTenantSlug": "default",
            "AQ__EnablePublicSurveys": "false",
            "AQ__EnableWorkspaceSurveyExports": "false",
            "ConnectionStrings__DefaultConnection": "PRIVATE_SYNTHETIC_SECRET",
            **overrides,
        }
        result = subprocess.run(
            [sys.executable, str(ROOT / "validate-config.py")] +
            (["--include-public-surveys"] if include_public_surveys else []),
            input=json.dumps({"services": {"app": {"environment": env}}}),
            encoding="utf-8", capture_output=True, check=False,
        )
        self.assertNotIn("PRIVATE_SYNTHETIC_SECRET", result.stdout + result.stderr)
        return result

    def test_rendered_default_and_explicit_opt_in(self):
        result = self.validate()
        self.assertEqual(result.returncode, 0)
        self.assertEqual(result.stdout.strip(), "aq.example.test default")
        result = self.validate(Tenancy__DefaultTenantSlug="restored-aq",
                               AQ__EnablePublicSurveys="true", AQ__EnableWorkspaceSurveyExports="true")
        self.assertEqual(result.returncode, 0)
        self.assertEqual(result.stdout.strip(), "aq.example.test restored-aq")

    def test_public_survey_state_is_explicit_in_deploy_preflight(self):
        for enabled in ("false", "true"):
            with self.subTest(enabled=enabled):
                result = self.validate(include_public_surveys=True, AQ__EnablePublicSurveys=enabled)
                self.assertEqual(result.returncode, 0)
                self.assertEqual(result.stdout.strip(), "aq.example.test default " + enabled)

    def test_invalid_config_is_rejected_without_dumping_values(self):
        for changes in [
            {"AllowedHosts": "localhost;https://aq.example.test"},
            {"Tenancy__DefaultTenantSlug": " AQ "},
            {"Tenancy__DefaultTenantSlug": "default;other"},
            {"AQ__EnablePublicSurveys": "yes"},
            {"AQ__EnablePublicSurveys": True},
            {"AQ__EnablePublicSurveys": None},
            {"AQ__EnableWorkspaceSurveyExports": "yes"},
            {"AQ__EnableWorkspaceSurveyExports": True},
        ]:
            with self.subTest(changes=changes):
                self.assertNotEqual(self.validate(**changes).returncode, 0)

    def check_tenant(self, slug, table, active="t", query_status="0"):
        with tempfile.TemporaryDirectory() as temp:
            mock = Path(temp) / "compose"
            mock.write_text("""#!/usr/bin/env bash
set -euo pipefail
[[ "$1 $2 $3 $4" == "exec -T postgres psql" ]]
if [[ "$*" == *"to_regclass"* ]]; then
  printf '%s\\n' "$TABLE"
else
  query=$(cat)
  [[ "$query" == *"SELECT EXISTS"* && "$query" == *"DeletedAt"* ]]
  [[ "$*" == *"tenant_slug=$SLUG"* ]]
  printf '%s\\n' "$ACTIVE"
  exit "$QUERY_STATUS"
fi
""", encoding="utf-8", newline="\n")
            mock.chmod(0o700)
            return subprocess.run(
                ["bash", str(ROOT / "check-tenant.sh"), slug, str(mock)],
                env={**os.environ, "TABLE": table, "ACTIVE": active,
                     "QUERY_STATUS": query_status, "SLUG": slug},
                encoding="utf-8", capture_output=True, check=False,
            )

    def test_fresh_database_requires_migration_slug(self):
        self.assertEqual(self.check_tenant("default", "f").returncode, 0)
        self.assertNotEqual(self.check_tenant("aq", "f").returncode, 0)

    def test_existing_active_tenant_must_match(self):
        self.assertEqual(self.check_tenant("restored-aq", "t").returncode, 0)
        self.assertNotEqual(self.check_tenant("default", "t", "f").returncode, 0)
        self.assertNotEqual(self.check_tenant("default", "unknown").returncode, 0)
        self.assertNotEqual(self.check_tenant("default", "t", query_status="1").returncode, 0)


if __name__ == "__main__":
    unittest.main()
