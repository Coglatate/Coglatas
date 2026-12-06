#!/usr/bin/env python3
"""Opt-in AQ timing aggregates against a fresh disposable loopback fixture."""

import argparse
from bisect import bisect_left
from collections import Counter, defaultdict
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from datetime import datetime, timezone
import http.client
import importlib.util
import json
import os
from pathlib import Path
import re
import selectors
import subprocess
import sys
import time
import threading
from uuid import uuid5

HERE = Path(__file__).resolve().parent
MAX_SECONDS = 60
LIMITS_MS = (1, 5, 10, 25, 50, 100, 250, 500, 1_000, 2_000, 3_000, 5_000, 10_000, 20_000, 30_000)


def import_file(module, path):
    spec = importlib.util.spec_from_file_location(module, path)
    result = importlib.util.module_from_spec(spec)
    sys.modules[module] = result
    spec.loader.exec_module(result)
    return result


aq = import_file("aq_loopback_diagnostic_base", HERE / "aq-loopback.py")


def now():
    return datetime.now(timezone.utc).isoformat()


class Window:
    def __init__(self):
        self.origin = now()
        self.clock = time.monotonic()
        self.counts = defaultdict(Counter)
        self.timings = defaultdict(lambda: [0] * (len(LIMITS_MS) + 1))
        self.max_pending = Counter()

    def add_timing(self, elapsed_from_origin, name, duration_seconds):
        slot = int(elapsed_from_origin / 2)
        self.timings[(slot, name)][bisect_left(LIMITS_MS, duration_seconds * 1_000)] += 1

    def add_count(self, elapsed_from_origin, name, state):
        self.counts[(int(elapsed_from_origin / 2), name)][state] += 1

    def packet(self):
        return {
            "event": "client_timing_windows", "startUtc": self.origin, "windowSeconds": 2,
            "durationBucketUpperMs": LIMITS_MS,
            "outcomes": [{"window": time_slot, "kind": kind, "counts": counts}
                         for (time_slot, kind), counts in sorted(self.counts.items())],
            "timings": [{"window": time_slot, "metric": metric, "buckets": values}
                        for (time_slot, metric), values in sorted(self.timings.items())],
            "maxPending": dict(self.max_pending),
        }


def request(port, kind, ordinal, target, headers, queued):
    began = time.monotonic()
    arrival = None
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=aq.DEADLINE_SECONDS)
    try:
        if kind == "submission":
            body = json.dumps(aq.payload(target, ordinal)).encode()
            fields = {**headers, "Idempotency-Key": str(uuid5(aq.NAMESPACE, f"diagnostic:{ordinal}")),
                      "Content-Type": "application/json", "Accept": "application/json"}
            connection.request("POST", target.path + "/submissions", body, fields)
        else:
            connection.request("GET", aq.summary_path(target.presentation), headers={**headers, "Accept": "application/json"})
        with connection.getresponse() as response:
            arrival = time.monotonic()
            data = response.read(aq.MAX_RESPONSE_BYTES + 1)
            if len(data) > aq.MAX_RESPONSE_BYTES:
                raise ValueError("Sequence exceeded the harness response limit")
            state = str(response.status)
            value = None
            if kind == "submission" and state == "201":
                value = aq.receipt(response.status, json.loads(data))
            elif kind == "summary" and state == "200":
                value = aq.summary(aq.envelope(response.status, json.loads(data), 200))
    except (TimeoutError, OSError, http.client.HTTPException) as error:
        state = "timeout" if isinstance(error, TimeoutError) else "transport_error"
        value = None
    except (KeyError, TypeError, ValueError):
        state, value = "contract_error", None
    finally:
        connection.close()
    return kind, state, value, queued, began, arrival, time.monotonic()


def drive(port, targets, guest, owner):
    limits = {"submission": aq.SUBMISSIONS_PER_SECOND * MAX_SECONDS, "summary": aq.SUMMARIES_PER_SECOND * MAX_SECONDS}
    rates = {"submission": aq.SUBMISSIONS_PER_SECOND, "summary": aq.SUMMARIES_PER_SECOND}
    window = Window()
    next_offer = dict.fromkeys(limits, window.clock)
    ordinals = Counter()
    pending = {}
    accepted = Counter()
    receipts = set()
    duplicate = 0

    def record(jobs):
        nonlocal duplicate
        for job in jobs:
            target_index = pending.pop(job)
            kind, state, value, queued, began, arrival, ended = job.result()
            slot = queued - window.clock
            window.add_count(slot, kind, state)
            window.add_timing(slot, kind + ".dispatch", began - queued)
            window.add_timing(slot, kind + ".total", ended - began)
            if arrival is not None:
                window.add_timing(slot, kind + ".headers", arrival - began)
                window.add_timing(slot, kind + ".after_headers", ended - arrival)
            if kind == "submission" and state == "201":
                duplicate += int(value in receipts)
                receipts.add(value)
                accepted[target_index] += 1

    with ThreadPoolExecutor(max_workers=aq.MAX_PENDING) as pool:
        while next_offer:
            kind = min(next_offer, key=next_offer.get)
            expected = next_offer[kind]
            delay = expected - time.monotonic()
            if delay > 0:
                time.sleep(delay)
            completed = {job for job in pending if job.done()}
            record(completed)
            actual = time.monotonic()
            slot = actual - window.clock
            window.add_timing(slot, kind + ".pacing", actual - expected)
            window.max_pending[int(slot / 2)] = max(window.max_pending[int(slot / 2)], len(pending))
            ordinal = ordinals[kind]
            index = ordinal % len(targets)
            if len(pending) >= aq.MAX_PENDING:
                window.add_count(slot, kind, "client_not_started")
            else:
                creds = guest[ordinal % len(guest)] if kind == "submission" else owner
                pending[pool.submit(request, port, kind, ordinal, targets[index], creds, time.monotonic())] = index
            ordinals[kind] += 1
            if ordinals[kind] == limits[kind]:
                del next_offer[kind]
            else:
                next_offer[kind] = actual + 1 / rates[kind]
        while pending:
            done, _ = wait(pending, return_when=FIRST_COMPLETED)
            record(done)

    packet = window.packet()
    packet.update({"durationSeconds": time.monotonic() - window.clock, "offers": limits, "duplicateReceipts": duplicate})
    print(json.dumps(packet), flush=True)
    return accepted, duplicate


PG_QUERY = """
SELECT jsonb_build_object(
  'backends', count(*),
  'active', count(*) FILTER (WHERE state = 'active'),
  'idle', count(*) FILTER (WHERE state = 'idle'),
  'idleInTransaction', count(*) FILTER (WHERE state LIKE 'idle in transaction%'),
  'lockWaiters', count(*) FILTER (WHERE wait_event_type = 'Lock'),
  'ioWaiters', count(*) FILTER (WHERE wait_event_type = 'IO'),
  'ipcWaiters', count(*) FILTER (WHERE wait_event_type = 'IPC'),
  'clientWaiters', count(*) FILTER (WHERE wait_event_type = 'Client'),
  'lwlockWaiters', count(*) FILTER (WHERE wait_event_type = 'LWLock'),
  'transactionAgeP95Ms', percentile_cont(.95) WITHIN GROUP
    (ORDER BY EXTRACT(EPOCH FROM (clock_timestamp() - xact_start)) * 1000),
  'transactionAgeMaxMs', max(EXTRACT(EPOCH FROM (clock_timestamp() - xact_start)) * 1000)
)
FROM pg_stat_activity
WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend';
"""


def validate_observer_target(database, port):
    if not re.fullmatch(r"coglatas_aq_diagnostic_[0-9a-f]{32}", database):
        raise ValueError("Expected a disposable AQ database name")
    if not 1024 <= port <= 65535:
        raise ValueError("Expected an explicit unprivileged PostgreSQL port")


class PgObserver:
    def __init__(self, executable, database, port):
        validate_observer_target(database, port)
        environment = os.environ.copy()
        for option in ("PGHOSTADDR", "PGSERVICE", "PGOPTIONS"):
            environment.pop(option, None)
        environment["PGCONNECT_TIMEOUT"] = "2"
        self.process = subprocess.Popen(
            [str(executable.resolve()), "-AtXw", "-v", "ON_ERROR_STOP=1",
             "-h", "127.0.0.1", "-p", str(port), "-d", database],
            env=environment, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        )
        self.selector = selectors.DefaultSelector()
        self.selector.register(self.process.stdout, selectors.EVENT_READ)
        self.process.stdin.write(b"SET statement_timeout = '500ms'; SET default_transaction_read_only = on;\n")
        self.process.stdin.flush()

    def sample(self):
        began = time.monotonic()
        self.process.stdin.write(PG_QUERY.encode() + b"\n")
        self.process.stdin.flush()
        if not self.selector.select(1.0):
            raise TimeoutError("PostgreSQL observer did not return in the sampling budget")
        line = self.process.stdout.readline()
        while line.startswith(b"SET"):
            if not self.selector.select(1.0):
                raise TimeoutError("PostgreSQL observer did not return after session setup")
            line = self.process.stdout.readline()
        data = json.loads(line)
        return {"at": now(), "elapsedMs": (time.monotonic() - began) * 1000, "postgres": data}

    def close(self):
        self.selector.close()
        self.process.stdin.close()
        try:
            self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()


def sample_postgres(observer, stream, stop, errors):
    try:
        while not stop.is_set():
            stream.write(json.dumps(observer.sample()) + "\n")
            stream.flush()
            stop.wait(2)
    except (KeyError, TypeError, ValueError, OSError):
        errors.append("observer_sampling_failed")


def activated(args):
    if not all(re.fullmatch(r"[0-9a-f]{40}", item or "") for item in (args.product_sha, args.product_tree)):
        raise ValueError("Supply the exact built Product SHA and tree")
    if os.environ.get("AQ_MEASUREMENT_FIXTURE") != "fresh-exclusive-synthetic-loopback":
        raise ValueError("An exclusive fresh synthetic fixture is required")

    tenant = os.environ["COGLATAS_AQ_SYNTHETIC_TENANT_SLUG"]
    email = os.environ["COGLATAS_AQ_SYNTHETIC_EMAIL"]
    if tenant != "qr-browser-fixture" or email != "aq-qr-operator@example.test":
        raise ValueError("The configured identity does not match the known disposable fixture")
    if args.psql is not None:
        validate_observer_target(args.postgres_database, args.postgres_port)
        if not args.psql.is_file() or args.postgres_output.exists():
            raise ValueError("Require an existing psql executable and a new sample file")
    port = aq.loopback_port(os.environ["COGLATAS_AQ_SYNTHETIC_ORIGIN"])
    actor = aq.State(port, tenant)
    actor.prime_csrf()
    actor.call("POST", "/api/auth/login", 200, {
        "email": email, "password": os.environ["COGLATAS_AQ_SYNTHETIC_PASSWORD"],
    }, enveloped=False)
    actor.prime_csrf()
    campaign, targets = aq.prepare(actor, aq.guid(os.environ["COGLATAS_AQ_EVENT_ID"]),
                                   aq.guid(os.environ["COGLATAS_AQ_EVENT_PROJECT_ID"]), aq.PRESENTATIONS)
    guests = aq.guest_headers(port, aq.GUEST_SESSIONS)
    print(json.dumps({"event": "diagnostic_configuration", "productSha": args.product_sha,
                      "productTree": args.product_tree, "postgresObserverAttached": args.psql is not None}), flush=True)
    if args.psql is None:
        accepted, duplicates = drive(port, targets, guests, actor.headers())
    else:
        stop = threading.Event()
        errors = []
        with args.postgres_output.open("x", encoding="utf-8") as stream:
            observer = PgObserver(args.psql, args.postgres_database, args.postgres_port)
            try:
                # Validate the database sampler before load. Its connection consumes a slot.
                observer.sample()
                sensor = threading.Thread(target=sample_postgres, args=(observer, stream, stop, errors))
                sensor.start()
                try:
                    accepted, duplicates = drive(port, targets, guests, actor.headers())
                finally:
                    stop.set()
                    sensor.join()
            finally:
                observer.close()
        print(json.dumps({"event": "postgres_observer", "samplingErrors": errors}))
    result = aq.reconcile(actor, campaign, targets, accepted)
    print(json.dumps({"event": "api_reconciliation", **result}), flush=True)
    return int(not result["sameCounts"] or duplicates != 0)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run-bounded-exclusive", action="store_true")
    parser.add_argument("--product-sha")
    parser.add_argument("--product-tree")
    parser.add_argument("--psql", type=Path, help="Optional psql executable for a read-only loopback observer")
    parser.add_argument("--postgres-database")
    parser.add_argument("--postgres-port", type=int)
    parser.add_argument("--postgres-output", type=Path)
    args = parser.parse_args()
    if not args.run_bounded_exclusive:
        print(json.dumps({"mode": "offline_plan", "seconds": MAX_SECONDS,
                          "submitMaximum": aq.SUBMISSIONS_PER_SECOND * MAX_SECONDS,
                          "summaryMaximum": aq.SUMMARIES_PER_SECOND * MAX_SECONDS}))
        return 0
    observer_options = (args.psql, args.postgres_database, args.postgres_port, args.postgres_output)
    if any(value is not None for value in observer_options) and any(value is None for value in observer_options):
        parser.error("Specify all four PostgreSQL observer options or omit all four")
    try:
        return activated(args)
    except (KeyError, TypeError, ValueError, OSError, http.client.HTTPException) as error:
        print(f"AQ diagnostic failed ({type(error).__name__}). Inspect the disposable loopback fixture.", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
