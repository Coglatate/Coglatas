#!/usr/bin/env python3
"""Offline verification for the AQ loopback runner. Opens no sockets."""
from collections import Counter
import importlib.util
from pathlib import Path
import sys
from unittest.mock import patch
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

fixed_id = str(UUID(int=1))
synthetic_target = aq.Target(fixed_id, fixed_id, "/api/v1/public/surveys/" + "a" * 64, "a" * 64, "b" * 64)
assert {item["fieldKey"] for item in aq.payload(synthetic_target, 0)["answers"]} == aq.FIELD_KEYS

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
    with patch.object(sys, "argv", ["aq-loopback.py"]):
        assert aq.main() == 0

print("Offline URL, receipt, summary, payload, scheduler, authentication and network-free plan checks passed.")
