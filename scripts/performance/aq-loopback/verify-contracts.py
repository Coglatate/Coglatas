#!/usr/bin/env python3
"""Offline verification for the AQ loopback runner. Opens no sockets."""
from collections import Counter, defaultdict
from contextlib import redirect_stderr, redirect_stdout
from hashlib import sha256
import importlib.util
from io import StringIO
import json
import os
from pathlib import Path
import subprocess
import sys
from unittest.mock import call, patch
from uuid import UUID

module_path = Path(__file__).with_name("aq-loopback.py")
spec = importlib.util.spec_from_file_location("aq_loopback", module_path)
aq = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = aq
spec.loader.exec_module(aq)


def reject(callback, *args):
    try:
        callback(*args)
    except ValueError:
        return
    raise AssertionError(f"{callback.__name__} accepted an invalid input")


assert aq.loopback_port("http://127.0.0.1:5100") == 5100
for url in ("https://127.0.0.1:5100", "http://localhost:5100", "http://example.test:5100",
            "http://127.0.0.1:5100/api", "http://127.0.0.1:5100?value=1",
            "http://127.0.0.1:5100@192.0.2.1:5100", "http://127.0.0.1:80"):
    reject(aq.loopback_port, url)

packet = {"requestId": "synthetic-receipt", "data": {"accepted": True}, "warnings": []}
assert aq.receipt(201, packet) == "synthetic-receipt"
reject(aq.receipt, 200, packet)
reject(aq.receipt, 201, {**packet, "internal": True})
reject(aq.receipt, 201, {**packet, "data": {"accepted": True, "answers": []}})
reject(aq.receipt, 201, {**packet, "data": {"accepted": False}})

assert aq.summary({"responses": 0, "questions": []}) == 0
questions = [{"fieldKey": field, "denominator": 1} for field in aq.FIELD_KEYS]
assert aq.summary({"responses": 1, "questions": questions}) == 1
reject(aq.summary, {"responses": 2, "questions": questions})

clock = [0.0]
counts = Counter()
last = {}
def sleep(delay):
    clock[0] += delay

for kind, ordinal in aq.scheduled_slots(lambda: clock[0], sleep):
    assert ordinal == counts[kind]
    counts[kind] += 1
    if kind in last:
        assert clock[0] - last[kind] >= (0.05 if kind == "submission" else 0.25) - 1e-10
    last[kind] = clock[0]
assert counts == {"submission": 10_000, "summary": 2_000}
assert abs(last["submission"] - 499.95) < 1e-8
assert abs(last["summary"] - 499.75) < 1e-8

# A blocked generator stretches the schedule without issuing a catch-up burst.
clock[0] = 0.0
counts.clear()
last.clear()
for kind, ordinal in aq.scheduled_slots(lambda: clock[0], sleep):
    assert ordinal == counts[kind]
    counts[kind] += 1
    if kind in last:
        interval = 0.05 if kind == "submission" else 0.25
        assert clock[0] - last[kind] >= interval - 1e-10
    last[kind] = clock[0]
    if kind == "submission" and ordinal == 10:
        clock[0] += 1.0
assert counts == {"submission": 10_000, "summary": 2_000}
assert last["submission"] > 500.0
assert last["summary"] > 500.0

fixed_id = str(UUID(int=1))
synthetic_target = aq.Target(fixed_id, fixed_id, "/api/v1/public/surveys/" + "a" * 64, "a" * 64, "b" * 64)
assert {item["fieldKey"] for item in aq.payload(synthetic_target, 0)["answers"]} == aq.FIELD_KEYS

received_by_target = defaultdict(set, {0: {"receipt-1", "receipt-2"}})
durable_target = {"id": fixed_id, "counter": 2, "submissions": 2, "completeWrites": 2,
                  "receipts": ["receipt-2", "receipt-1"]}
snapshot = {"campaignCounter": 2, "targets": [durable_target]}
assert aq.durable_reconciliation(snapshot, [synthetic_target], Counter({0: 2}), received_by_target) == {
    "campaignCounter": 2, "targetCount": 1, "sameCounts": True, "sameReceipts": True,
}
for altered in ({"completeWrites": 1}, {"counter": 3}, {"submissions": 3}):
    broken = {**snapshot, "targets": [{**durable_target, **altered}]}
    assert not aq.durable_reconciliation(broken, [synthetic_target], Counter({0: 2}), received_by_target)["sameCounts"]
for wrong_receipts in (["receipt-2", "receipt-2"], ["receipt-2", "unknown"], []):
    broken = {**snapshot, "targets": [{**durable_target, "receipts": wrong_receipts}]}
    assert not aq.durable_reconciliation(broken, [synthetic_target], Counter({0: 2}), received_by_target)["sameReceipts"]
for wrong_targets in ([], [durable_target, durable_target]):
    broken = {**snapshot, "targets": wrong_targets}
    assert not aq.durable_reconciliation(broken, [synthetic_target], Counter({0: 2}), received_by_target)["sameCounts"]

with patch.object(aq.subprocess, "run", side_effect=AssertionError("Invalid readback opened a session")):
    reject(aq.read_durable_state, Path("psql"), "unrelated-database", 5432, fixed_id)
    reject(aq.read_durable_state, Path("psql"), "coglatas_aq_diagnostic_" + "a" * 32, 5432, "'; SELECT 1;--")


calls = []
def exchange(port, method, path, headers, payload=None):
    assert port == 5100
    calls.append(path)
    if path == "/api/security/csrf-token":
        return 200, {"headerName": "X-CSRF-Token", "token": "synthetic"}, ["csrf=present; HttpOnly"]
    assert headers["Cookie"] == "csrf=present"
    assert headers["X-CSRF-Token"] == "synthetic"
    return 200, {"synthetic": True}, ["actor=signed-in; HttpOnly"]

with patch.object(aq, "exchange", exchange):
    actor = aq.State(5100, "qr-browser-fixture")
    actor.prime_csrf()
    actor.call("POST", "/api/auth/login", 200, enveloped=False)
    assert "actor=signed-in" in actor.headers()["Cookie"]
assert calls == ["/api/security/csrf-token", "/api/auth/login"]
with patch.object(aq, "exchange", side_effect=AssertionError("Plan must never open a connection")):
    with patch.object(sys, "argv", ["aq-loopback.py"]), redirect_stdout(StringIO()) as plan_output:
        assert aq.main() == 0
assert json.loads(plan_output.getvalue()) == {
    "event": "plan", "arm": "control", "presentations": 100,
    "submissionOffers": 10_000, "submissionRatePerSecond": 20,
    "summaryOffers": 2_000, "summaryRatePerSecond": 4, "guestSessions": 20,
    "requestDeadlineSeconds": 30, "maximumPending": 128,
}

smoke_args = ["aq-loopback.py", "--functional-smoke-exclusive", "--product-sha", "a" * 40,
              "--product-tree", "b" * 40, "--psql", sys.executable, "--postgres-database",
              "coglatas_aq_diagnostic_" + "a" * 32, "--postgres-port", "5432"]
smoke_env = {
    "AQ_MEASUREMENT_FIXTURE": "fresh-exclusive-synthetic-loopback",
    "COGLATAS_AQ_SYNTHETIC_ORIGIN": "http://127.0.0.1:5100",
    "COGLATAS_AQ_SYNTHETIC_TENANT_SLUG": "qr-browser-fixture",
    "COGLATAS_AQ_SYNTHETIC_EMAIL": "aq-qr-operator@example.test",
    "COGLATAS_AQ_SYNTHETIC_PASSWORD": "synthetic",
    "COGLATAS_AQ_EVENT_ID": fixed_id,
    "COGLATAS_AQ_EVENT_PROJECT_ID": fixed_id,
}
empty = {"campaignCounter": 0, "targets": [
    {**durable_target, "counter": 0, "submissions": 0, "completeWrites": 0, "receipts": []}
]}
with (patch.object(sys, "argv", smoke_args), patch.dict(os.environ, smoke_env),
      patch.object(aq, "State") as state, patch.object(aq, "guest_headers", return_value=[{}]),
      patch.object(aq, "prepare", return_value=("/synthetic-campaigns/" + fixed_id, [synthetic_target])) as setup,
      patch.object(aq, "smoke", return_value=received_by_target[0]) as smoke,
      patch.object(aq, "read_durable_state", side_effect=[empty, snapshot]) as readback,
      patch.object(aq, "measure", side_effect=AssertionError("Smoke must never start timed workload"))):
    assert aq.main() == 0
    setup.assert_called_once_with(state.return_value, fixed_id, fixed_id, 1)
    smoke.assert_called_once_with(state.return_value, synthetic_target, {})
    assert readback.call_args_list == [call(Path(sys.executable), smoke_args[-3], 5432, fixed_id)] * 2
    readback.side_effect = [empty, {**snapshot, "campaignCounter": 1}]
    assert aq.main() == 1
    smoke.reset_mock()
    readback.side_effect = [snapshot]
    with redirect_stderr(StringIO()) as failure:
        assert aq.main() == 2
    assert "AQ fixture contract failed (ValueError)" in failure.getvalue()
    smoke.assert_not_called()

with (patch.object(aq, "scheduled_slots", return_value=iter(())),
      patch.object(aq, "exchange", side_effect=AssertionError("Empty schedule opened a connection"))):
    *_, phases = aq.measure(5100, [], [], {})
    assert list(phases) == ["offersStartedUtc", "offersCompletedUtc", "drainCompletedUtc"]
    assert list(phases.values()) == sorted(phases.values())

timed_args = ["aq-loopback.py", "--execute-exclusive-fixture", "--product-sha", "a" * 40,
              "--product-tree", "b" * 40, "--application-artifact-sha256", "c" * 64,
              "--fixture-artifact-sha256", "d" * 64]
timed_outcomes = {
    "submission": {"p95Ms": 1, "outcomes": {"201": aq.SUBMISSIONS}},
    "summary": {"p95Ms": 1, "outcomes": {"200": aq.SUMMARIES}},
}
with (patch.object(sys, "argv", timed_args), patch.dict(os.environ, smoke_env),
      patch.object(aq, "State"), patch.object(aq, "guest_headers"),
      patch.object(aq, "prepare", return_value=("/synthetic-campaigns/" + fixed_id, [synthetic_target])),
      patch.object(aq, "measure", return_value=(timed_outcomes, Counter(), {}, 0, 1, phases)),
      patch.object(aq, "reconcile", return_value={"sameCounts": True}),
      redirect_stdout(StringIO()) as output):
    assert aq.main() == 0
    measurement, reconciliation, completed = map(json.loads, output.getvalue().splitlines())
    assert measurement["productTree"] == "b" * 40
    assert measurement["provenance"] == {
        "driverSha256": sha256(module_path.read_bytes()).hexdigest(),
        "declaredApplicationArtifactSha256": "c" * 64,
        "declaredFixtureArtifactSha256": "d" * 64,
    }
    assert all(measurement["phases"][key] == value for key, value in phases.items())
    assert reconciliation == {"event": "api_reconciliation", "sameCounts": True}
    assert completed["event"] == "reconciliation_completed"
    assert completed["completedUtc"] >= measurement["phases"]["setupStartedUtc"]

with (patch.object(sys, "argv", timed_args[:-1] + ["fixture.zip"]),
      patch.object(aq, "State", side_effect=AssertionError("Invalid digest opened a connection")),
      redirect_stderr(StringIO())):
    try:
        aq.main()
        raise AssertionError("An artifact path was accepted as a digest")
    except SystemExit as error:
        assert error.code == 2

diagnostic_spec = importlib.util.spec_from_file_location("aq_diagnostic_offline", module_path.with_name("aq-diagnostic.py"))
diagnostic = importlib.util.module_from_spec(diagnostic_spec)
sys.modules[diagnostic_spec.name] = diagnostic
diagnostic_spec.loader.exec_module(diagnostic)
with patch.object(diagnostic, "activated", side_effect=AssertionError("Diagnostic plan attempted activation")):
    with patch.object(sys, "argv", ["aq-diagnostic.py"]):
        assert diagnostic.main() == 0
with patch.object(diagnostic.subprocess, "Popen", side_effect=AssertionError("Invalid observer opened a session")):
    reject(diagnostic.PgObserver, Path("psql"), "unrelated-database", 5432)
    reject(diagnostic.PgObserver, Path("psql"), "coglatas_aq_diagnostic_" + "a" * 32, 80)

# A coalesced write reproduces psql command tags and the result sharing one
# buffered read. Quiet mode suppresses those tags before they reach the pipe.
observer_fixture = r"""
import os
import sys

quiet = "-q" in sys.argv[1:]
setup = sys.stdin.readline()
assert "statement_timeout" in setup and "default_transaction_read_only" in setup
for line in sys.stdin:
    if line.rstrip().endswith("client backend';"):
        tags = b"" if quiet else b"SET\nSET\n"
        os.write(1, tags + b'{"backends":1}\n')
        quiet = True
"""
open_process = subprocess.Popen


def open_observer_fixture(args, **kwargs):
    return open_process([sys.executable, "-c", observer_fixture, *args[1:]], **kwargs)


with patch.object(diagnostic.subprocess, "Popen", open_observer_fixture):
    observer = diagnostic.PgObserver(Path("psql"), "coglatas_aq_diagnostic_" + "a" * 32, 5432)
    try:
        assert observer.sample()["postgres"] == {"backends": 1}
        assert observer.sample()["postgres"] == {"backends": 1}
    finally:
        observer.close()

window = diagnostic.Window()
window.add_timing(0, "submission.dispatch", .002)
window.add_timing(2.1, "submission.total", 31)
window.add_count(2.1, "submission", "201")
window.add_count(2.2, "submission", "client_not_started")
packet = window.packet()
assert packet["outcomes"] == [{"window": 1, "kind": "submission", "counts": {"201": 1, "client_not_started": 1}}]
assert packet["timings"][0]["buckets"][:3] == [0, 1, 0]
assert packet["timings"][1]["buckets"][-1] == 1
assert "query" not in diagnostic.PG_QUERY and "current_database()" in diagnostic.PG_QUERY

print("Offline loopback, bounded diagnostics, response shape, scheduling and closed telemetry checks passed.")
