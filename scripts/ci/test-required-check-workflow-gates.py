#!/usr/bin/env python3
"""Execute required-check Bash from the real workflows at its command boundaries.

These local contracts do not emulate the Actions scheduler or execute scanners.
Git ancestry, route CLI calls, the assurance policy, and gate Bash remain real;
only Docker and API governance/fault injection are controlled external commands.
"""
from __future__ import annotations

import copy
import datetime as dt
from functools import lru_cache
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest

import required_check_contract as contract


ROOT = Path(__file__).resolve().parents[2]
CI = ".github/workflows/ci.yml"
AQ = ".github/workflows/aq-browser-validation.yml"
AQ_CONDITION = "needs.changes.outputs.aq_browser_required == 'true'"
PUBLICATION = ".github/workflows/publication-readiness.yml"
PERFORMANCE = ".github/workflows/performance-api.yml"
SHA = "a" * 40
INVALID_STATES = ("failure", "cancelled", "skipped", "", "unknown")
INVALID_FLAGS = ("", "unknown", "TRUE", "false ", None)
GUARDS = {
    "backend-execution": ("dotnet-build", "Require successful build producer", (
        "backend", "backend_ef", "backend_tests",
        "backend_pr07b", "backend_pr07c", "backend_pr07d",
    )),
    "frontend-test": ("frontend-build", "Require successful frontend producer", (
        "frontend", "frontend_build", "frontend_unit", "frontend_architecture",
        "frontend_license_guard", "frontend_storybook", "frontend_playwright",
    )),
    "security-scan": ("dotnet-build", "Require successful build producer", (
        "security", "security_dotnet", "security_compose", "security_image",
        "avmig_contract", "avmig_selftests",
    )),
}


@lru_cache(maxsize=None)
def workflow_jobs(relative: str) -> dict:
    return contract._jobs((ROOT / relative).read_text(encoding="utf-8"))


def workflow_step(relative: str, job: str, name: str) -> dict:
    matches = [step for step in workflow_jobs(relative)[job]["steps"] if step.get("name") == name]
    if len(matches) != 1:
        raise AssertionError(f"Expected exactly one {relative}/{job} step named {name!r}")
    return matches[0]


class WorkflowBashTests(unittest.TestCase):
    def setUp(self) -> None:
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.work = Path(temporary.name)

    def execute(self, step: dict, values: dict) -> subprocess.CompletedProcess:
        environment = os.environ.copy()
        environment.update({
            "GITHUB_SHA": SHA,
            "GITHUB_OUTPUT": str(self.work / "outputs"),
            "GITHUB_STEP_SUMMARY": str(self.work / "summary"),
            "PYTHONDONTWRITEBYTECODE": "1",
        })
        for name, value in values.items():
            if value is None:
                environment.pop(name, None)
            else:
                environment[name] = value
        return subprocess.run(
            ["bash", "--noprofile", "--norc", "-e", "-o", "pipefail"],
            input=step["run"], cwd=self.work, env=environment,
            text=True, capture_output=True, timeout=30, check=False,
        )

    def assert_exit(self, step: dict, values: dict, *, success: bool) -> subprocess.CompletedProcess:
        result = self.execute(step, values)
        self.assertEqual(success, result.returncode == 0, result.stdout + result.stderr)
        return result

    def git(self, *arguments: str) -> str:
        return subprocess.run(
            ["git", *arguments], cwd=self.work, text=True, capture_output=True,
            timeout=10, check=True,
        ).stdout.strip()

    def commit_file(self, name: str, contents: str) -> str:
        path = self.work / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(contents, encoding="utf-8")
        self.git("add", "--", name)
        self.git("commit", "-qm", "Workflow boundary test")
        return self.git("rev-parse", "HEAD")

    def group_history(self) -> tuple[str, str, str]:
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.name", "Workflow Gate Test")
        self.git("config", "user.email", "workflow-gate@example.invalid")
        base = self.commit_file("README.md", "Base\n")
        first = self.commit_file("src/Example.cs", "// First group member\n")
        head = self.commit_file("docs/second.md", "Second group member\n")
        return base, first, head

    def link_performance_scripts(self) -> None:
        (self.work / "scripts").mkdir(exist_ok=True)
        (self.work / "scripts/performance").symlink_to(ROOT / "scripts/performance", target_is_directory=True)


class PublicHttpsDispatchTests(WorkflowBashTests):
    workflow = ".github/workflows/public-https-golden-path.yml"

    def test_fixture_job_depends_on_secret_free_main_admission(self):
        jobs = workflow_jobs(self.workflow)
        admission = jobs["verify-dispatch-policy"]
        self.assertNotIn("environment", admission)
        self.assertEqual({}, admission["permissions"])
        self.assertEqual(1, len(admission["steps"]))
        self.assertNotIn("uses", admission["steps"][0])
        self.assertNotIn("secrets.", json.dumps(admission))
        protected = jobs["public-https-production-gate"]
        self.assertEqual("verify-dispatch-policy", protected["needs"])
        self.assertEqual("github.ref == 'refs/heads/main'", protected["if"])
        self.assertEqual("public-https-gate", protected["environment"])
        self.assertNotIn("env", protected)
        self.assertEqual([name for name, job in jobs.items() if "secrets." in json.dumps(job)],
                         ["public-https-production-gate"])

    def test_dispatch_checks_only_one_exact_branch_before_environment_access(self):
        step = workflow_step(self.workflow, "verify-dispatch-policy", "Require the protected main deployment policy")
        client = self.work / "curl"
        client.write_text("""#!/bin/bash
set -eu
endpoint=https://api.github.com/repos/Coglatate/Coglatas/environments/public-https-gate
echo called >> requests
case "${!#}" in
  "$endpoint") echo "$FIXTURE_ENVIRONMENT" ;;
  "$endpoint/deployment-branch-policies?per_page=100") echo "$FIXTURE_RULES" ;;
  *) exit 22 ;;
esac
""", encoding="utf-8")
        client.chmod(0o700)
        requests = self.work / "requests"
        policy = {"name": "public-https-gate", "protection_rules": [{"type": "branch_policy"}],
                  "deployment_branch_policy": {"custom_branch_policies": True, "protected_branches": False}}
        branch = {"type": "branch", "name": "main"}
        values = {
            "PATH": str(self.work) + os.pathsep + os.environ["PATH"],
            "GITHUB_REPOSITORY": "Coglatate/Coglatas", "GITHUB_EVENT_NAME": "workflow_dispatch",
            "GITHUB_REF": "refs/heads/main", "FIXTURE_ENVIRONMENT": json.dumps(policy),
            "FIXTURE_RULES": json.dumps({"total_count": 1, "branch_policies": [branch]}),
        }
        for ref in ("refs/heads/feature", "refs/tags/main", "refs/heads/main-copy", ""):
            with self.subTest(ref=ref):
                self.assert_exit(step, {**values, "GITHUB_REF": ref}, success=False)
                self.assertFalse(requests.exists())
        self.assert_exit(step, values, success=True)
        self.assertEqual(["called", "called"], requests.read_text().splitlines())
        for environment in ("", "null", "{}", json.dumps({**policy, "deployment_branch_policy": None}),
                            json.dumps({**policy, "protection_rules": []})):
            self.assert_exit(step, {**values, "FIXTURE_ENVIRONMENT": environment}, success=False)
        for count, rules in ((0, []), (1, [{"type": "tag", "name": "main"}]),
                             (1, [{**branch, "name": "*"}]), (2, [branch]), (1, [branch, branch])):
            invalid = json.dumps({"total_count": count, "branch_policies": rules})
            self.assert_exit(step, {**values, "FIXTURE_RULES": invalid}, success=False)


class ProducerGateTests(WorkflowBashTests):
    @staticmethod
    def guard_inputs(context: str, selected: str = "true") -> dict:
        return {"PRODUCER_RESULT": "success"} | {
            f"ROUTE_{name.upper()}": selected for name in GUARDS[context][2]
        }

    def test_selected_and_intentionally_unselected_routes_keep_the_gate(self) -> None:
        for context, (_, name, _) in GUARDS.items():
            for selected in ("true", "false"):
                with self.subTest(context=context, selected=selected):
                    self.assert_exit(workflow_step(CI, context, name), self.guard_inputs(context, selected), success=True)
        # Functional reuse can need a build without unit tests; a manifest can
        # need one security lane without the live scanner/contract lanes.
        for context, selected in {
            "backend-execution": ("backend",),
            "frontend-test": ("frontend", "frontend_build"),
            "security-scan": ("security", "security_dotnet"),
        }.items():
            with self.subTest(context=context, selected=selected):
                values = self.guard_inputs(context, "false") | {f"ROUTE_{flag.upper()}": "true" for flag in selected}
                self.assert_exit(workflow_step(CI, context, GUARDS[context][1]), values, success=True)

    def test_pr07_selection_requires_the_backend_and_test_producer_routes(self) -> None:
        step = workflow_step(CI, "backend-execution", GUARDS["backend-execution"][1])
        for flag in ("ROUTE_BACKEND_PR07B", "ROUTE_BACKEND_PR07C", "ROUTE_BACKEND_PR07D"):
            with self.subTest(flag=flag):
                values = self.guard_inputs("backend-execution", "false") | {
                    flag: "true", "ROUTE_BACKEND": "true", "ROUTE_BACKEND_TESTS": "true",
                }
                self.assert_exit(step, values, success=True)
                for required in ("ROUTE_BACKEND", "ROUTE_BACKEND_TESTS"):
                    self.assert_exit(step, values | {required: "false"}, success=False)

    def test_every_producer_rejects_failed_cancelled_skipped_missing_or_unknown_results(self) -> None:
        for context, (_, name, _) in GUARDS.items():
            for result in (*INVALID_STATES, None):
                with self.subTest(context=context, result=result):
                    self.assert_exit(workflow_step(CI, context, name),
                                     self.guard_inputs(context) | {"PRODUCER_RESULT": result}, success=False)

    def test_missing_or_malformed_route_flags_cannot_certify_an_exemption(self) -> None:
        for context, (_, name, flags) in GUARDS.items():
            for flag in flags:
                for value in INVALID_FLAGS:
                    with self.subTest(context=context, flag=flag, value=value):
                        self.assert_exit(workflow_step(CI, context, name),
                                         self.guard_inputs(context, "false") | {f"ROUTE_{flag.upper()}": value},
                                         success=False)

    def test_guards_validate_every_consumed_boolean_and_bind_real_producer_outputs(self) -> None:
        for context, (producer, name, flags) in GUARDS.items():
            with self.subTest(context=context):
                job = workflow_jobs(CI)[context]
                step = workflow_step(CI, context, name)
                expected = {"PRODUCER_RESULT": f"${{{{ needs.{producer}.result }}}}"} | {
                    f"ROUTE_{flag.upper()}": f"${{{{ needs.{producer}.outputs.{flag} }}}}" for flag in flags
                }
                self.assertEqual(expected, step["env"])
                self.assertNotIn("if", step)
                self.assertNotIn("continue-on-error", step)
                self.assertEqual(step, job["steps"][0])
                consumed = set(re.findall(rf"needs\.{re.escape(producer)}\.outputs\.([a-z0-9_]+)",
                                          json.dumps(job["steps"][1:])))
                consumed -= {"backend_test_scope", "backend_test_filter"}
                self.assertEqual(set(flags), consumed)


class BackendVerdictTests(WorkflowBashTests):
    def test_only_successful_execution_for_this_candidate_can_pass(self) -> None:
        step = workflow_step(CI, "build-test", "Require completed backend validation for this candidate")
        observed = {"EXECUTION_RESULT": "success", "COMPLETED_SHA": SHA}
        self.assert_exit(step, observed, success=True)
        for result in (*INVALID_STATES, None):
            with self.subTest(result=result):
                self.assert_exit(step, observed | {"EXECUTION_RESULT": result}, success=False)
        for completed_sha in ("b" * 40, "", None):
            with self.subTest(completed_sha=completed_sha):
                self.assert_exit(step, observed | {"COMPLETED_SHA": completed_sha}, success=False)

    def test_receipt_is_emitted_after_validation_and_bound_to_the_verdict(self) -> None:
        jobs = workflow_jobs(CI)
        execution = jobs["backend-execution"]
        self.assertEqual("dotnet-build", execution["needs"])
        receipt = execution["steps"][-1]
        self.assertEqual("complete", receipt["id"])
        self.assertNotIn("if", receipt)
        self.assertNotIn("continue-on-error", receipt)
        self.assert_exit(receipt, {}, success=True)
        self.assertEqual(f"sha={SHA}\n", (self.work / "outputs").read_text())
        self.assertEqual({"completed_sha": "${{ steps.complete.outputs.sha }}"}, execution["outputs"])
        self.assertEqual({"EXECUTION_RESULT": "${{ needs.backend-execution.result }}",
                          "COMPLETED_SHA": "${{ needs.backend-execution.outputs.completed_sha }}"},
                         jobs["build-test"]["steps"][0]["env"])


class FunctionalGateTests(WorkflowBashTests):
    @staticmethod
    def step() -> dict:
        return workflow_step(CI, "functional-fast", "Enforce selected Functional evidence or explicit exemption")

    @staticmethod
    def applicable() -> dict:
        return {"ROUTE_RESULT": "success", "REQUIRED": "true", "ROUTING_REASON": "runtime-or-unclassified-change",
                "GITHUB_EVENT_NAME": "merge_group", "RUNTIME_RESULT": "success", "FUNCTIONAL_RESULT": "skipped",
                "QUEUE_FULL_RESULT": "success", "ACTOR_RESULT": "success",
                "AQ_REQUIRED": "true", "AQ_PR_PROFILES": '["basic","cross-tenant","workspace-survey"]', "AQ_RESULT": "success",
                "SHARED_REQUIRED": "true", "SHARED_RESULT": "success", "PR_HEAD_SHA": SHA}

    def test_success_and_only_the_documentation_exemption_pass(self) -> None:
        self.assert_exit(self.step(), self.applicable(), success=True)
        exempt = self.applicable() | {"GITHUB_EVENT_NAME": "pull_request", "QUEUE_FULL_RESULT": "skipped", "ACTOR_RESULT": "skipped", "REQUIRED": "false", "ROUTING_REASON": "validated-documentation-only",
                                     "RUNTIME_RESULT": "skipped", "FUNCTIONAL_RESULT": "skipped",
                                     "AQ_REQUIRED": "false", "AQ_PR_PROFILES": "[]", "AQ_RESULT": "skipped",
                                     "SHARED_REQUIRED": "false", "SHARED_RESULT": "skipped"}
        self.assert_exit(self.step(), exempt, success=True)
        for key, values in {
            "ROUTING_REASON": ("", "unknown-diff-run-all", "runtime-or-unclassified-change"),
            "RUNTIME_RESULT": ("success", "failure", "cancelled", ""),
            "FUNCTIONAL_RESULT": ("success", "failure", "cancelled", ""),
            "AQ_REQUIRED": ("true", *INVALID_FLAGS),
            "AQ_RESULT": ("success", "failure", "cancelled", "", "unknown", None),
            "SHARED_REQUIRED": ("true", *INVALID_FLAGS),
            "SHARED_RESULT": ("success", "failure", "cancelled", "", "unknown", None),
        }.items():
            for value in values:
                with self.subTest(key=key, value=value):
                    self.assert_exit(self.step(), exempt | {key: value}, success=False)
        self.assert_exit(self.step(), exempt | {"AQ_REQUIRED": "true", "AQ_RESULT": "success"}, success=False)
        self.assert_exit(self.step(), exempt | {"SHARED_REQUIRED": "true", "SHARED_RESULT": "success"}, success=False)

    def test_applicable_route_requires_both_successful_children_and_a_valid_router(self) -> None:
        for key in ("ROUTE_RESULT", "RUNTIME_RESULT", "QUEUE_FULL_RESULT", "ACTOR_RESULT", "AQ_RESULT", "SHARED_RESULT"):
            for value in (*INVALID_STATES, None):
                with self.subTest(key=key, value=value):
                    self.assert_exit(self.step(), self.applicable() | {key: value}, success=False)
        for flag in ("REQUIRED", "AQ_REQUIRED", "SHARED_REQUIRED"):
            for value in INVALID_FLAGS:
                with self.subTest(flag=flag, value=value):
                    self.assert_exit(self.step(), self.applicable() | {flag: value}, success=False)

    def test_unselected_aq_matrix_may_skip_without_waiving_functional(self) -> None:
        unselected = self.applicable() | {"AQ_REQUIRED": "false", "AQ_PR_PROFILES": "[]", "AQ_RESULT": "skipped"}
        self.assert_exit(self.step(), unselected, success=True)
        for result in ("success", "failure", "cancelled", "", "unknown", None):
            with self.subTest(result=result):
                self.assert_exit(self.step(), unselected | {"AQ_RESULT": result}, success=False)
        self.assert_exit(self.step(), unselected | {"QUEUE_FULL_RESULT": "skipped"}, success=False)

    def test_unselected_shared_registration_may_skip_without_waiving_other_children(self) -> None:
        unselected = self.applicable() | {"SHARED_REQUIRED": "false", "SHARED_RESULT": "skipped"}
        self.assert_exit(self.step(), unselected, success=True)
        for result in ("success", "failure", "cancelled", "", "unknown", None):
            with self.subTest(result=result):
                self.assert_exit(self.step(), unselected | {"SHARED_RESULT": result}, success=False)
        self.assert_exit(self.step(), unselected | {"AQ_RESULT": "skipped"}, success=False)

    def test_pr_defers_only_queue_children_and_requires_fast(self) -> None:
        pr = self.applicable() | {"GITHUB_EVENT_NAME": "pull_request", "FUNCTIONAL_RESULT": "success",
                                  "QUEUE_FULL_RESULT": "skipped", "ACTOR_RESULT": "skipped",
                                  "AQ_PR_PROFILES": "[]", "AQ_RESULT": "skipped", "SHARED_RESULT": "skipped"}
        self.assert_exit(self.step(), pr, success=True)
        for child in ("QUEUE_FULL_RESULT", "ACTOR_RESULT", "AQ_RESULT", "SHARED_RESULT"):
            for result in ("success", "failure", "cancelled", None):
                self.assert_exit(self.step(), pr | {child: result}, success=False)
        self.assert_exit(self.step(), pr | {"FUNCTIONAL_RESULT": "skipped"}, success=False)
        for profiles in ('["basic"]', '["basic","workspace-survey"]', '["basic","cross-tenant","workspace-survey"]'):
            selected = pr | {"AQ_PR_PROFILES": profiles, "AQ_RESULT": "success"}
            self.assert_exit(self.step(), selected, success=True)
            for bad in (*INVALID_STATES, None):
                self.assert_exit(self.step(), selected | {"AQ_RESULT": bad}, success=False)
        for profiles in ("", "unknown", '["cross-tenant"]', None):
            self.assert_exit(self.step(), pr | {"AQ_PR_PROFILES": profiles}, success=False)

    def test_aq_reusable_profile_guard(self) -> None:
        step = workflow_step(AQ, "validate-profiles", "Enforce stage-specific finite AQ profiles")
        for event, profile, success in (
            ("pull_request", '["basic"]', True),
            ("pull_request", '["basic","workspace-survey"]', True),
            ("merge_group", '["basic","cross-tenant","workspace-survey"]', True),
            ("merge_group", '["basic"]', False),
            ("pull_request", '[]', False),
            ("workflow_dispatch", '["basic"]', False),
        ):
            self.assert_exit(step, {"GITHUB_EVENT_NAME": event, "PROFILES": profile}, success=success)

    def test_selected_shared_registration_runs_without_step_exemptions(self) -> None:
        job = workflow_jobs(CI)["shared-registration-browser"]
        self.assertEqual("github.event_name == 'merge_group' && needs.changes.outputs.shared_registration_browser == 'true'", job["if"])
        self.assertEqual(["changes", "functional-runtime"], job["needs"])
        self.assertNotIn("continue-on-error", job)
        for step in job["steps"]:
            self.assertNotIn("continue-on-error", step)
            if step.get("name") != "Publish only the finite shared registration receipt":
                self.assertNotIn("if", step)
        run = workflow_step(CI, "shared-registration-browser", "Execute shared registration real-browser journeys")
        self.assertEqual("node tests/ui/run-shared-registration-host.mjs", run["run"])
        receipt = workflow_step(CI, "shared-registration-browser", "Publish only the finite shared registration receipt")
        self.assertEqual("always()", receipt["if"])
        self.assertEqual("error", receipt["with"]["if-no-files-found"])

    def test_selected_aq_matrix_runs_each_profile_without_step_exemptions(self) -> None:
        caller = workflow_jobs(CI)["aq-basic-browser"]
        self.assertEqual(AQ_CONDITION, caller["if"])
        self.assertEqual(["changes", "functional-runtime"], caller["needs"])
        self.assertEqual("./" + AQ, caller["uses"])
        self.assertEqual("""${{ github.event_name == 'merge_group' && '["basic","cross-tenant","workspace-survey"]' || needs.changes.outputs.aq_pr_profiles }}""", caller["with"]["profiles"])
        job = workflow_jobs(AQ)["aq-browser"]
        self.assertEqual("validate-profiles", job["needs"])
        self.assertEqual("${{ fromJSON(inputs.profiles) }}", job["strategy"]["matrix"]["profile"])
        self.assertNotIn("continue-on-error", job)
        for step in job["steps"]:
            self.assertNotIn("continue-on-error", step)
            if step.get("name") != "Publish finite AQ browser receipt":
                self.assertNotIn("if", step)
        run = next(step for step in job["steps"] if step.get("id") == "run")
        self.assertEqual("node tests/aq-acceptance/run-basic-host.mjs", run["run"])
        receipt = workflow_step(AQ, "aq-browser", "Publish finite AQ browser receipt")
        self.assertEqual("always()", receipt["if"])
        self.assertEqual("error", receipt["with"]["if-no-files-found"])
        self.assertEqual(["changes", "functional-runtime", "functional-run", "aq-basic-browser", "shared-registration-browser", "queue-functional-full", "actor-replacement"],
                         workflow_jobs(CI)["functional-fast"]["needs"])

    def test_actual_gate_bindings_and_registered_child_conditions_remain_strict(self) -> None:
        self.assertNotIn("if", self.step())
        self.assertNotIn("continue-on-error", self.step())
        self.assertEqual({
            "ROUTE_RESULT": "${{ needs.changes.result }}",
            "REQUIRED": "${{ needs.changes.outputs.functional }}",
            "ROUTING_REASON": "${{ needs.changes.outputs.functional_reason }}",
            "RUNTIME_RESULT": "${{ needs.functional-runtime.result }}",
            "FUNCTIONAL_RESULT": "${{ needs.functional-run.result }}",
            "QUEUE_FULL_RESULT": "${{ needs.queue-functional-full.result }}",
            "ACTOR_RESULT": "${{ needs.actor-replacement.result }}",
            "AQ_REQUIRED": "${{ needs.changes.outputs.aq_browser }}",
            "AQ_PR_PROFILES": "${{ needs.changes.outputs.aq_pr_profiles }}",
            "AQ_RESULT": "${{ needs.aq-basic-browser.result }}",
            "SHARED_REQUIRED": "${{ needs.changes.outputs.shared_registration_browser }}",
            "SHARED_RESULT": "${{ needs.shared-registration-browser.result }}",
            "PR_HEAD_SHA": "${{ github.event.pull_request.head.sha || github.event.merge_group.head_sha }}",
        }, self.step()["env"])
        self.assertEqual("needs.changes.outputs.functional == 'true'", workflow_jobs(CI)["functional-runtime"]["if"])
        self.assertEqual("github.event_name == 'pull_request' && needs.changes.outputs.functional == 'true'", workflow_jobs(CI)["functional-run"]["if"])
        self.assertEqual("${{ needs.changes.outputs.functional_domains }}", workflow_jobs(CI)["functional-run"]["with"]["domains"])
        self.assertNotIn("domains", workflow_jobs(CI)["queue-functional-full"]["with"])
        self.assertEqual("${{ steps.route.outputs.functional_domains }}", workflow_jobs(CI)["changes"]["outputs"]["functional_domains"])
        for child in ("queue-functional-full", "actor-replacement"):
            self.assertEqual("github.event_name == 'merge_group' && needs.changes.outputs.functional == 'true'", workflow_jobs(CI)[child]["if"])
        self.assertEqual(AQ_CONDITION, workflow_jobs(CI)["aq-basic-browser"]["if"])
        self.assertEqual("${{ steps.route.outputs.aq_browser }}", workflow_jobs(CI)["changes"]["outputs"]["aq_browser"])
        self.assertEqual("github.event_name == 'merge_group' && needs.changes.outputs.shared_registration_browser == 'true'", workflow_jobs(CI)["shared-registration-browser"]["if"])
        self.assertEqual("${{ steps.route.outputs.shared_registration_browser }}",
                         workflow_jobs(CI)["changes"]["outputs"]["shared_registration_browser"])


    def test_actor_runtime_retry_uses_isolated_inputs_and_preserves_the_receipt_gate(self) -> None:
        job = workflow_jobs(CI)["actor-replacement"]
        steps = {step["name"]: step for step in job["steps"]}
        first = steps["Download same-run canonical PR runtime"]
        retry = steps["Retry same-run canonical PR runtime download"]
        select = steps["Select successful actor runtime download"]
        frontend = steps["Download same-run frontend provenance"]
        restore = steps["Restore exact producer runtime without rebuilding"]
        journey = steps["Require the fixed real-browser actor journey"]
        receipt = steps["Publish only the finite actor receipt"]
        self.assertEqual("actor-runtime-download", first["id"])
        self.assertEqual("true", first["continue-on-error"])
        self.assertEqual("steps.actor-runtime-download.outcome == 'failure'", retry["if"])
        self.assertNotIn("continue-on-error", job)
        for step in (retry, select, frontend, restore, journey, receipt):
            self.assertNotIn("continue-on-error", step)
        self.assertEqual("6", first["timeout-minutes"])
        self.assertEqual("6", retry["timeout-minutes"])
        self.assertEqual(first["uses"], retry["uses"])
        self.assertEqual("pr-functional-runtime", first["with"]["name"])
        self.assertEqual(first["with"]["name"], retry["with"]["name"])
        self.assertEqual("${{ runner.temp }}/actor-inputs", first["with"]["path"])
        self.assertEqual("${{ runner.temp }}/actor-retry-inputs", retry["with"]["path"])
        self.assertEqual("actor-runtime-retry", retry["id"])
        self.assertEqual(
            "${{ steps.actor-runtime-download.outcome == 'success' && 'actor-inputs' || "
            "steps.actor-runtime-retry.outcome == 'success' && 'actor-retry-inputs' || '' }}",
            select["env"]["ACTOR_INPUT_DIRECTORY"],
        )
        self.assertIn('test -n "$ACTOR_INPUT_DIRECTORY"', select["run"])
        self.assertEqual("${{ env.ACTOR_ARTIFACT_ROOT }}", frontend["with"]["path"])
        self.assertIn('"$ACTOR_ARTIFACT_ROOT" "$GITHUB_SHA"', restore["run"])
        self.assertNotIn("if", journey)
        self.assertEqual("error", receipt["with"]["if-no-files-found"])


class PerformanceGateTests(WorkflowBashTests):
    def setUp(self) -> None:
        super().setUp()
        self.link_performance_scripts()

    @staticmethod
    def step() -> dict:
        return workflow_step(PERFORMANCE, "gate", "Enforce policy and required child state")

    @staticmethod
    def suspended() -> dict:
        return {"ROUTING_RESULT": "success", "REQUIRED": "false", "APPLICABLE": "true",
                "ASSURANCE_MODE": "suspended", "BENCHMARK_RESULT": "skipped"}

    def test_applicable_and_inapplicable_routes_retain_explicit_suspension(self) -> None:
        for applicable in ("true", "false"):
            with self.subTest(applicable=applicable):
                self.assert_exit(self.step(), self.suspended() | {"APPLICABLE": applicable}, success=True)
                receipt = json.loads((self.work / "artifacts/performance/api-assurance/status.json").read_text())
                self.assertEqual("NOT_EVALUATED", receipt["numericalDecision"])
                self.assertFalse(receipt["numericalAcceptanceCredit"])
                self.assertFalse(receipt["baselineQualificationCredit"])

    def test_router_failure_unknown_flags_and_non_skipped_benchmark_cannot_pass(self) -> None:
        mutations = {
            "ROUTING_RESULT": (*INVALID_STATES, None),
            "REQUIRED": ("true", *INVALID_FLAGS),
            "APPLICABLE": INVALID_FLAGS,
            "ASSURANCE_MODE": ("active", "", "unknown", None),
            "BENCHMARK_RESULT": ("success", "failure", "cancelled", "", "unknown", None),
        }
        for key, values in mutations.items():
            for value in values:
                with self.subTest(key=key, value=value):
                    self.assert_exit(self.step(), self.suspended() | {key: value}, success=False)

    def test_actual_gate_bindings_and_benchmark_condition_remain_strict(self) -> None:
        self.assertNotIn("if", self.step())
        self.assertNotIn("continue-on-error", self.step())
        self.assertEqual({
            "ROUTING_RESULT": "${{ needs.route.result }}", "REQUIRED": "${{ needs.route.outputs.required }}",
            "APPLICABLE": "${{ needs.route.outputs.applicable }}", "ASSURANCE_MODE": "${{ needs.route.outputs.assurance_mode }}",
            "BENCHMARK_RESULT": "${{ needs.benchmark.result }}",
        }, self.step()["env"])
        self.assertEqual("needs.route.outputs.required == 'true'", workflow_jobs(PERFORMANCE)["benchmark"]["if"])


class PerformanceRoutingBoundaryTests(WorkflowBashTests):
    def setUp(self) -> None:
        super().setUp()
        self.base, self.first, self.head = self.group_history()
        self.link_performance_scripts()
        self.bin = self.work / "bin"
        self.bin.mkdir()
        wrapper = self.bin / "python3"
        # Governance has separate contract/history tests. All path routing and
        # policy calls delegate to the real CLI unless a harness fault is injected.
        wrapper.write_text(f"#!{sys.executable}\n" + '''import json, os, sys
from pathlib import Path
args = sys.argv[1:]
if args[:1] == ["scripts/performance/api_k6.py"]:
    with Path(os.environ["API_COMMANDS"]).open("a") as handle:
        handle.write(json.dumps(args) + "\\n")
    if args[1] == "governance":
        raise SystemExit(0)
    if args[1] == "harness-route" and "HARNESS_EXIT" in os.environ:
        print(os.environ.get("HARNESS_OUTPUT", ""))
        raise SystemExit(int(os.environ["HARNESS_EXIT"]))
os.execv(sys.executable, [sys.executable, *args])
''', encoding="utf-8")
        wrapper.chmod(0o755)

    @staticmethod
    def step() -> dict:
        return workflow_step(PERFORMANCE, "route", "Classify relevant changes")

    def inputs(self, event: str, base: str) -> dict:
        return {"EVENT_NAME": event, "PR_BASE_SHA": base if event == "pull_request" else "",
                "MERGE_GROUP_BASE_SHA": base if event == "merge_group" else "", "PUSH_BASE_SHA": "",
                "GITHUB_SHA": self.head, "HARNESS_EXIT": None,
                "HARNESS_OUTPUT": None, "API_COMMANDS": str(self.work / "commands.jsonl"),
                "PATH": str(self.bin) + os.pathsep + os.environ["PATH"]}

    def test_route_uses_the_real_event_provenance_inputs(self) -> None:
        self.assertEqual({
            "EVENT_NAME": "${{ github.event_name }}", "PR_BASE_SHA": "${{ github.event.pull_request.base.sha }}",
            "MERGE_GROUP_BASE_SHA": "${{ github.event.merge_group.base_sha }}", "PUSH_BASE_SHA": "${{ github.event.before }}",
        }, self.step()["env"])
        self.assertNotIn("if", self.step())
        self.assertNotIn("continue-on-error", self.step())

    def test_valid_pr_and_group_use_the_complete_base_range_and_real_suspension(self) -> None:
        for event in ("pull_request", "merge_group"):
            with self.subTest(event=event):
                (self.work / "outputs").write_text("")
                (self.work / "commands.jsonl").write_text("")
                self.assert_exit(self.step(), self.inputs(event, self.base), success=True)
                outputs = dict(line.split("=", 1) for line in (self.work / "outputs").read_text().splitlines())
                self.assertEqual("true", outputs["applicable"])
                self.assertEqual("false", outputs["required"])
                self.assertEqual("suspended", outputs["assurance_mode"])
                self.assertEqual('["fast"]', outputs["modes"])
                commands = [json.loads(line) for line in (self.work / "commands.jsonl").read_text().splitlines()]
                self.assertEqual(["governance", "route", "diagnostic-route", "harness-route"], [args[1] for args in commands])
                self.assertTrue(all(args[2:] == ["--base", self.base] for args in commands))

    def test_missing_zero_and_unavailable_bounds_cannot_emit_a_successful_route(self) -> None:
        for event in ("pull_request", "merge_group"):
            for base in ("", "0" * 40, "f" * 40):
                with self.subTest(event=event, base=base):
                    (self.work / "outputs").write_text("")
                    self.assert_exit(self.step(), self.inputs(event, base), success=False)
                    self.assertEqual("", (self.work / "outputs").read_text())

    def test_harness_failure_and_unknown_output_propagate_instead_of_selecting_fast_only(self) -> None:
        for exit_code, output in (("7", "false"), ("0", ""), ("0", "unknown"), ("0", "TRUE")):
            with self.subTest(exit_code=exit_code, output=output):
                self.assert_exit(self.step(), self.inputs("merge_group", self.base) |
                                 {"HARNESS_EXIT": exit_code, "HARNESS_OUTPUT": output}, success=False)
        self.assert_exit(self.step(), self.inputs("merge_group", self.base) |
                         {"HARNESS_EXIT": "0", "HARNESS_OUTPUT": "true"}, success=True)
        self.assertIn('modes=["fast","regression"]', (self.work / "outputs").read_text())


class PublicationScanBoundaryTests(WorkflowBashTests):
    def setUp(self) -> None:
        super().setUp()
        self.base, self.first, self.head = self.group_history()
        self.bin = self.work / "bin"
        self.bin.mkdir()
        docker = self.bin / "docker"
        docker.write_text(f"#!{sys.executable}\n" + '''import json, os, sys
from pathlib import Path
Path(os.environ["SCANNER_ARGUMENTS"]).write_text(json.dumps(sys.argv[1:]))
raise SystemExit(int(os.environ["SCANNER_EXIT"]))
''', encoding="utf-8")
        docker.chmod(0o755)

    def inputs(self, base: str) -> dict:
        return {"GITHUB_EVENT_NAME": "merge_group", "MERGE_GROUP_BASE_SHA": base,
                "PR_BASE_SHA": "", "PR_HEAD_SHA": "", "GITHUB_SHA": self.head,
                "SCANNER_EXIT": "0", "SCANNER_ARGUMENTS": str(self.work / "scanner.json"),
                "PATH": str(self.bin) + os.pathsep + os.environ["PATH"]}

    def scans(self):
        for workflow, job in ((PUBLICATION, "publication-readiness"), (CI, "security-scan")):
            yield workflow_step(workflow, job, "Scan PR diff or current ref history with Gitleaks")

    def test_both_scanners_cover_all_group_members_and_propagate_command_outcomes(self) -> None:
        self.assertEqual({self.first, self.head}, set(self.git("rev-list", f"{self.base}..{self.head}").splitlines()))
        for step in self.scans():
            for status in (0, 1, 127, 130):
                with self.subTest(report=step["run"].split("--report-path")[-1], status=status):
                    result = self.execute(step, self.inputs(self.base) | {"SCANNER_EXIT": str(status)})
                    self.assertEqual(status, result.returncode, result.stdout + result.stderr)
                    arguments = json.loads((self.work / "scanner.json").read_text())
                    self.assertIn(f"--log-opts={self.base}..{self.head}", arguments)

    def test_unknown_or_unrelated_queue_bounds_fail_before_the_scanner(self) -> None:
        self.git("checkout", "-q", "--orphan", "unrelated")
        self.git("rm", "-rfq", "--", ".")
        unrelated = self.commit_file("other.md", "Unrelated root\n")
        self.git("checkout", "-q", "main")
        for step in self.scans():
            for base in ("", "0" * 40, "f" * 40, unrelated):
                with self.subTest(base=base):
                    (self.work / "scanner.json").unlink(missing_ok=True)
                    self.assert_exit(step, self.inputs(base), success=False)
                    self.assertFalse((self.work / "scanner.json").exists())

    def test_pr_and_current_ref_scans_keep_their_own_revision_bounds(self) -> None:
        for step in self.scans():
            with self.subTest(event="pull_request"):
                self.assert_exit(step, self.inputs(self.base) | {
                    "GITHUB_EVENT_NAME": "pull_request", "PR_BASE_SHA": self.base, "PR_HEAD_SHA": self.first,
                }, success=True)
                arguments = json.loads((self.work / "scanner.json").read_text())
                self.assertIn(f"--log-opts={self.base}..{self.first}", arguments)
            for event in ("push", "workflow_dispatch"):
                with self.subTest(event=event):
                    self.assert_exit(step, self.inputs(self.base) | {"GITHUB_EVENT_NAME": event}, success=True)
                    arguments = json.loads((self.work / "scanner.json").read_text())
                    self.assertIn(f"--log-opts={self.head}", arguments)

    def test_missing_pr_provenance_fails_before_the_scanner(self) -> None:
        for step in self.scans():
            for missing in ("PR_BASE_SHA", "PR_HEAD_SHA"):
                with self.subTest(missing=missing):
                    (self.work / "scanner.json").unlink(missing_ok=True)
                    values = self.inputs(self.base) | {
                        "GITHUB_EVENT_NAME": "pull_request", "PR_BASE_SHA": self.base, "PR_HEAD_SHA": self.first,
                    }
                    values[missing] = ""
                    self.assert_exit(step, values, success=False)
                    self.assertFalse((self.work / "scanner.json").exists())

    def test_publication_has_no_routing_exemption_or_failure_mask_on_validation_steps(self) -> None:
        job = workflow_jobs(PUBLICATION)["publication-readiness"]
        self.assertNotIn("if", job)
        self.assertNotIn("needs", job)
        for step in job["steps"]:
            if "run" in step:
                self.assertNotIn("if", step)
                self.assertNotIn("continue-on-error", step)
        for step in self.scans():
            self.assertEqual({
                "PR_BASE_SHA": "${{ github.event.pull_request.base.sha }}",
                "PR_HEAD_SHA": "${{ github.event.pull_request.head.sha }}",
                "MERGE_GROUP_BASE_SHA": "${{ github.event.merge_group.base_sha }}",
            }, step["env"])
            self.assertNotIn("if", step)
            self.assertNotIn("continue-on-error", step)


class CanonicalArtifactOwnershipTests(unittest.TestCase):
    def test_canonical_artifacts_have_one_required_publisher(self) -> None:
        expected_owners = {
            "dotnet-release-build": "dotnet-build",
            "security-openapi-build": "dotnet-build",
            "frontend-build-artifacts": "frontend-build",
            "pr-functional-runtime": "functional-runtime",
            "sec06-zap-evidence": "security-scan",
        }
        uploads = {name: [] for name in expected_owners}
        for job_id, job in workflow_jobs(CI).items():
            for step in job.get("steps", []):
                if not step.get("uses", "").startswith("actions/upload-artifact@"):
                    continue
                name = step["with"]["name"]
                if name in uploads:
                    uploads[name].append((job_id, step))

        for name, owner in expected_owners.items():
            with self.subTest(artifact=name):
                self.assertEqual([owner], [job_id for job_id, _ in uploads[name]])
                step = uploads[name][0][1]
                self.assertEqual("error", step["with"]["if-no-files-found"])
                self.assertIs(step.get("continue-on-error", False), False)


class RequiredContextContractTests(unittest.TestCase):
    def test_all_six_registered_contexts_keep_unconditional_gates_and_dependency_topology(self) -> None:
        self.assertEqual([], contract.repository_errors())
        registry = contract.load_required_check_registry()
        self.assertEqual(6, len(registry["checks"]))
        for item in registry["checks"]:
            with self.subTest(context=item["context"]):
                job = workflow_jobs(item["workflow"])[item["job"]]
                self.assertEqual(item["context"], job["name"])
                self.assertNotIn("continue-on-error", job)
                if item["prerequisites"]:
                    self.assertIn(job.get("if"), ("always()", "${{ always() }}"))

    def test_ci_router_uses_event_base_and_whole_group_head(self) -> None:
        step = workflow_step(CI, "changes", "Route changed files once")
        self.assertEqual({
            "BASE_SHA": "${{ github.event.pull_request.base.sha || github.event.merge_group.base_sha }}",
            "HEAD_SHA": "${{ github.event.pull_request.head.sha || github.event.merge_group.head_sha }}",
            "BASE_REF": "${{ github.event.pull_request.base.ref || github.event.merge_group.base_ref }}",
            "HEAD_REF": "${{ github.event.pull_request.head.ref || github.event.merge_group.head_ref }}",
        }, step["env"])
        self.assertIn("git merge-base --is-ancestor", step["run"])
        self.assertIn("BASE_SHA=\'\' bash scripts/ci/route-main-ci-changes.sh", step["run"])
        self.assertIn('test "$HEAD_SHA" = "$GITHUB_SHA"', step["run"])

    def test_each_context_rejects_failed_cancelled_skipped_missing_and_unknown_check_evidence(self) -> None:
        registry = contract.load_required_check_registry()
        now = dt.datetime(2026, 12, 1, 12, tzinfo=dt.timezone.utc)
        checks = [{
            "id": index + 1, "name": item["context"], "head_sha": SHA, "status": "completed",
            "conclusion": "success", "completed_at": "2026-12-01T11:59:00Z",
            "app": {"id": item["producer"]["integration_id"], "slug": item["producer"]["app_slug"]},
            "workflow": item["workflow"], "workflow_event": "pull_request", "workflow_head_sha": SHA,
        } for index, item in enumerate(registry["checks"])]
        self.assertEqual("pass", contract.exact_head_report(registry, SHA, checks, [], now=now)["decision"])
        for index, item in enumerate(registry["checks"]):
            for conclusion in ("failure", "cancelled", "skipped", "unknown", None, "missing"):
                with self.subTest(context=item["context"], conclusion=conclusion):
                    candidate = copy.deepcopy(checks)
                    if conclusion == "missing":
                        candidate.pop(index)
                    else:
                        candidate[index]["conclusion"] = conclusion
                    report = contract.exact_head_report(registry, SHA, candidate, [], now=now)
                    self.assertEqual("fail", report["decision"])


if __name__ == "__main__":
    unittest.main()
