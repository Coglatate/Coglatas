#!/usr/bin/env python3
"""Drive the product's AQ API against an exclusive, fresh loopback fixture."""

import argparse
from collections import Counter, defaultdict
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import http.client
from http.cookies import SimpleCookie
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import time
from urllib.parse import urlsplit
from uuid import UUID, uuid5

CORE = "/api/v1/core"
PUBLIC = "/api/v1/public/surveys"
NAMESPACE = UUID("d4be46c7-5965-40ad-9ecd-0ce1b4035b40")
SUBMISSIONS_PER_SECOND = 20
SUMMARIES_PER_SECOND = 4
PRESENTATIONS = 100
SUBMISSIONS = 10_000
SUMMARIES = 2_000
GUEST_SESSIONS = 20
MAX_RESPONSE_BYTES = 1_000_000
DEADLINE_SECONDS = 30
MAX_PENDING = 128

DURABLE_READBACK = """
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '5s';
SELECT jsonb_build_object(
  'campaignCounter', campaign."AcceptedResponseCount",
  'targets', coalesce(jsonb_agg(jsonb_build_object(
    'id', target."Id",
    'counter', target."AcceptedResponseCount",
    'submissions', durable.submissions,
    'completeWrites', durable.complete_writes,
    'receipts', durable.receipts
  ) ORDER BY target."Id") FILTER (WHERE target."Id" IS NOT NULL), '[]'::jsonb)
)
FROM survey_campaigns AS campaign
LEFT JOIN survey_targets AS target
  ON target."CampaignId" = campaign."Id" AND target."TenantId" = campaign."TenantId"
LEFT JOIN LATERAL (
  SELECT count(*) AS submissions,
    count(*) FILTER (WHERE
      submission."ResponseCapacityAccounted" AND submission."Status" = 'Submitted'
      AND evidence.audit_count = 1 AND evidence.receipt_count = 1
    ) AS complete_writes,
    coalesce(jsonb_agg(evidence.receipt_id) FILTER (WHERE evidence.receipt_count = 1), '[]'::jsonb) AS receipts
  FROM form_submissions AS submission
  CROSS JOIN LATERAL (
    SELECT
      (SELECT count(*) FROM audit_logs AS audit
       WHERE audit."TenantId" = submission."TenantId" AND audit."EntityId" = submission."Id"
         AND audit."EntityType" = 'FormSubmission' AND audit."Action" = 'AqPublicSurveySubmitted') AS audit_count,
      count(*) AS receipt_count,
      min(receipt."ReceiptJson"::jsonb ->> 'RequestId') AS receipt_id
    FROM submission_idempotency AS receipt
    WHERE receipt."TenantId" = submission."TenantId" AND receipt."SurveyTargetId" = target."Id"
      AND receipt."FormSubmissionId" = submission."Id"
  ) AS evidence
  WHERE submission."TenantId" = target."TenantId" AND submission."SurveyTargetId" = target."Id"
) AS durable ON true
WHERE campaign."Id" = :'campaign'::uuid
GROUP BY campaign."Id";
COMMIT;
"""

FIELDS = [
    {"fieldKey": "comment", "label": "Synthetic comment", "type": "text", "required": True},
    {"fieldKey": "rating", "label": "Synthetic rating", "type": "number", "required": True},
    {"fieldKey": "confirmed", "label": "Synthetic confirmation", "type": "boolean", "required": True},
    {"fieldKey": "choice", "label": "Synthetic choice", "type": "singleChoice", "required": True,
     "options": [{"optionKey": "yes", "label": "Yes"}, {"optionKey": "no", "label": "No"}]},
]
FIELD_KEYS = {field["fieldKey"] for field in FIELDS}


def loopback_port(origin):
    parsed = urlsplit(origin)
    if (parsed.scheme != "http" or parsed.hostname != "127.0.0.1" or parsed.port is None
            or parsed.username is not None or parsed.password is not None
            or parsed.path not in ("", "/") or parsed.query or parsed.fragment
            or not 1024 <= parsed.port <= 65535):
        raise ValueError("Expected http://127.0.0.1:<explicit unprivileged port>")
    return parsed.port


def guid(value):
    if not isinstance(value, str) or str(UUID(value)) != value:
        raise ValueError("Expected a canonical synthetic fixture UUID")
    return value


def opaque(value):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9a-f]{64}", value):
        raise ValueError("Expected a canonical opaque survey entry")
    return value


def exchange(port, method, path, headers, payload=None):
    if not path.startswith("/api/") or not path.isascii():
        raise ValueError("Expected a fixed product API route")
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=DEADLINE_SECONDS)
    try:
        body = json.dumps(payload).encode() if payload is not None else None
        connection.request(method, path, body, headers={
            "Accept": "application/json",
            **({"Content-Type": "application/json"} if body is not None else {}),
            **headers,
        })
        with connection.getresponse() as response:
            data = response.read(MAX_RESPONSE_BYTES + 1)
            if len(data) > MAX_RESPONSE_BYTES:
                raise ValueError("Response exceeded the harness limit")
            try:
                packet = json.loads(data)
            except (UnicodeError, ValueError):
                packet = None
            return response.status, packet, response.headers.get_all("Set-Cookie", [])
    finally:
        connection.close()


def envelope(status, packet, expected):
    if status != expected or not isinstance(packet, dict) or not isinstance(packet.get("data"), dict):
        raise ValueError(f"Expected HTTP {expected} with a data envelope, received HTTP {status}")
    return packet["data"]


class State:
    def __init__(self, port, tenant=None):
        self.port = port
        self.tenant = tenant
        self.cookies = SimpleCookie()
        self.csrf = {}

    def headers(self):
        headers = {"X-Tenant-Slug": self.tenant} if self.tenant else {}
        if self.cookies:
            headers["Cookie"] = "; ".join(f"{key}={entry.coded_value}" for key, entry in self.cookies.items())
        return headers

    def call(self, method, path, expected, payload=None, *, enveloped=True):
        headers = self.headers()
        if method != "GET":
            headers.update(self.csrf)
        status, packet, cookies = exchange(self.port, method, path, headers, payload)
        for cookie in cookies:
            self.cookies.load(cookie)
        if enveloped:
            return envelope(status, packet, expected)
        if status != expected or not isinstance(packet, dict):
            raise ValueError(f"Expected HTTP {expected} with a JSON object, received HTTP {status}")
        return packet

    def prime_csrf(self):
        status, packet, cookies = exchange(self.port, "GET", "/api/security/csrf-token", self.headers())
        if status != 200 or not isinstance(packet, dict) or packet.get("headerName", "").lower() != "x-csrf-token":
            raise ValueError("Expected the AQ CSRF bootstrap contract")
        token = packet.get("token")
        if not isinstance(token, str) or not token or not token.isascii() or any(ch.isspace() for ch in token):
            raise ValueError("Expected an opaque CSRF token")
        for cookie in cookies:
            self.cookies.load(cookie)
        self.csrf = {packet["headerName"]: token}


@dataclass(frozen=True)
class Target:
    presentation: str
    target: str
    path: str
    version: str
    digest: str


def summary(data):
    responses = data["responses"]
    questions = data["questions"]
    if type(responses) is not int or not isinstance(questions, list) or not 0 <= responses <= SUBMISSIONS:
        raise ValueError("Invalid summary response shape")
    if responses == 0:
        if questions:
            raise ValueError("Empty summary had questions")
    elif (len(questions) != len(FIELD_KEYS) or {item["fieldKey"] for item in questions} != FIELD_KEYS
          or any(item["denominator"] != responses for item in questions)):
        raise ValueError("Summary denominators did not match its response count")
    return responses


def prepare(actor, event_id, project_id, count):
    event = f"{CORE}/events/{event_id}"
    current = actor.call("GET", event + "/presentations?pageSize=1", 200)
    if current.get("items") != []:
        raise ValueError("The synthetic Event must have no presentations before setup")
    now = datetime.now(timezone.utc)
    start = (now - timedelta(seconds=60)).isoformat()
    end = (now + timedelta(minutes=45)).isoformat()
    actor.call("PATCH", event + "/feedback-settings", 200, {
        "expectedVersionNo": 1, "startAt": start, "endAt": end, "timeZone": "UTC",
    })
    form = actor.call("POST", CORE + "/forms", 201, {
        "owner": {"scopeType": "project", "scopeId": project_id}, "purpose": "survey",
        "title": "Synthetic AQ measurement",
    })
    version = actor.call("POST", f"{CORE}/forms/{guid(form['id'])}/versions", 201, {
        "expectedVersionNo": form["versionNo"], "action": "publish", "fields": FIELDS,
    })
    campaign = actor.call("POST", event + "/survey-campaigns", 201, {"formDefinitionId": form["id"]})
    campaign_path = f"{CORE}/survey-campaigns/{guid(campaign['id'])}"
    guest = State(actor.port)
    targets = []
    for index in range(count):
        row = actor.call("POST", event + "/presentations", 201, {
            "schedule": {"title": f"Synthetic presentation {index + 1:03d}", "startAt": start, "endAt": end},
        })
        presentation = guid(row["presentation"]["id"])
        target = actor.call("POST", campaign_path + "/targets", 201, {
            "presentationId": presentation, "commonVersionId": guid(version["id"]),
            "settings": {"enabled": True, "resultsStopped": False},
        })
        targets.append((presentation, guid(target["id"]), f"{PUBLIC}/{opaque(target['surveyEntryRef'])}"))
    actor.call("PATCH", campaign_path, 200, {
        "expectedVersionNo": campaign["versionNo"], "enabled": True, "published": True,
    })
    prepared = []
    for presentation, target, route in targets:
        form = guest.call("GET", route, 200)
        if (form["nameMode"] != "anonymous" or form["receptionState"] != "open"
                or {field["fieldKey"] for field in form["fields"]} != FIELD_KEYS):
            raise ValueError("The synthetic public form differs from the fixture contract")
        data = actor.call("GET", summary_path(presentation), 200)
        if summary(data) != 0:
            raise ValueError("A fresh measurement fixture already has responses")
        prepared.append(Target(presentation, target, route, opaque(form["versionRef"]), opaque(form["schemaDigest"])))
    return campaign_path, prepared


def summary_path(presentation):
    return f"{CORE}/presentations/{presentation}/feedback-summary"


def receipt(status, packet):
    data = envelope(status, packet, 201)
    request_id = packet.get("requestId")
    if (set(packet) - {"requestId", "data", "warnings", "meta"} or data != {"accepted": True}
            or packet.get("warnings") != [] or not isinstance(request_id, str) or not request_id.strip()):
        raise ValueError("Submission receipt was not minimal")
    return request_id


def payload(target, ordinal):
    return {
        "versionRef": target.version, "schemaDigest": target.digest,
        "answers": [
            {"fieldKey": "comment", "value": "Synthetic answer " + str(ordinal) + " " + "x" * 256},
            {"fieldKey": "rating", "value": ordinal % 5 + 1},
            {"fieldKey": "confirmed", "value": ordinal % 2 == 0},
            {"fieldKey": "choice", "value": "yes" if ordinal % 2 == 0 else "no"},
        ],
    }


def guest_headers(port, count):
    result = []
    for _ in range(count):
        guest = State(port)
        guest.prime_csrf()
        result.append({**guest.headers(), **guest.csrf})
    return result


def scheduled_slots(clock=time.monotonic, sleep=time.sleep):
    next_due = {}
    lengths = {}
    rates = {}
    ordinals = {}
    start = clock()
    for kind, length, rate in (("submission", SUBMISSIONS, SUBMISSIONS_PER_SECOND),
                               ("summary", SUMMARIES, SUMMARIES_PER_SECOND)):
        next_due[kind] = start
        lengths[kind] = length
        rates[kind] = rate
        ordinals[kind] = 0
    while next_due:
        kind = min(next_due, key=next_due.get)
        delay = next_due[kind] - clock()
        if delay > 0:
            sleep(delay)
        offered = clock()
        yield kind, ordinals[kind]
        ordinals[kind] += 1
        if ordinals[kind] >= lengths[kind]:
            del next_due[kind]
        else:
            next_due[kind] = offered + 1 / rates[kind]


def measure(port, targets, guests, reviewer):
    counts = defaultdict(Counter)
    accepted = Counter()
    receipts = set()
    received_by_target = defaultdict(set)
    elapsed = defaultdict(list)
    pending = set()
    duplicate_receipts = 0

    def record(completed):
        nonlocal duplicate_receipts
        for job in completed:
            kind, index, state, duration, value = job.result()
            counts[kind][state] += 1
            elapsed[kind].append(duration)
            if kind == "submission" and state == "201":
                duplicate_receipts += int(value in receipts)
                receipts.add(value)
                received_by_target[index].add(value)
                accepted[index] += 1

    def request(kind, ordinal):
        index = ordinal % len(targets)
        target = targets[index]
        began = time.monotonic()
        try:
            if kind == "submission":
                headers = {**guests[ordinal % len(guests)], "Idempotency-Key": str(uuid5(NAMESPACE, f"submission:{ordinal}"))}
                status, packet, _ = exchange(port, "POST", target.path + "/submissions", headers, payload(target, ordinal))
                value = receipt(status, packet) if status == 201 else None
            else:
                status, packet, _ = exchange(port, "GET", summary_path(target.presentation), reviewer)
                value = summary(envelope(status, packet, 200)) if status == 200 else None
            state = str(status)
        except (TimeoutError, OSError, http.client.HTTPException) as error:
            state = "timeout" if isinstance(error, TimeoutError) else "transport_error"
            value = None
        except (KeyError, TypeError, ValueError):
            state, value = "contract_error", None
        return kind, index, state, (time.monotonic() - began) * 1000, value

    with ThreadPoolExecutor(max_workers=MAX_PENDING) as executor:
        offers_started_utc = datetime.now(timezone.utc).isoformat()
        offered = time.monotonic()
        for kind, ordinal in scheduled_slots():
            completed = {job for job in pending if job.done()}
            pending -= completed
            record(completed)
            if len(pending) >= MAX_PENDING:
                counts[kind]["client_not_started"] += 1
            else:
                pending.add(executor.submit(request, kind, ordinal))
        offers_completed_utc = datetime.now(timezone.utc).isoformat()
        while pending:
            completed, pending = wait(pending, return_when=FIRST_COMPLETED)
            record(completed)
        drain_completed_utc = datetime.now(timezone.utc).isoformat()
    outcomes = {}
    for kind in ("submission", "summary"):
        timings = sorted(elapsed[kind])
        def percentile(p):
            return round(timings[math.ceil(len(timings) * p) - 1], 3) if timings else None
        outcomes[kind] = {"outcomes": dict(counts[kind]), "p95Ms": percentile(.95), "p99Ms": percentile(.99)}
    phases = {"offersStartedUtc": offers_started_utc, "offersCompletedUtc": offers_completed_utc,
              "drainCompletedUtc": drain_completed_utc}
    return outcomes, accepted, received_by_target, duplicate_receipts, round(time.monotonic() - offered, 3), phases


def reconcile(actor, campaign, targets, accepted):
    capacity = actor.call("GET", campaign, 200)["responseCapacity"]
    campaign_counter = capacity["cumulativeAcceptedCount"]
    if capacity["historyReconciled"] is not True or not isinstance(campaign_counter, str) or not campaign_counter.isdecimal():
        raise ValueError("Expected a reconciled, precision-safe campaign acceptance counter")
    checks = []
    for index, target in enumerate(targets):
        path = f"{CORE}/survey-targets/{target.target}"
        capacity = actor.call("GET", path, 200)["responseCapacity"]
        count = capacity["cumulativeAcceptedCount"]
        if capacity["historyReconciled"] is not True or not isinstance(count, str) or not count.isdecimal():
            raise ValueError("Expected a reconciled, precision-safe target acceptance counter")
        observed = summary(actor.call("GET", summary_path(target.presentation), 200))
        checks.append({"position": index + 1, "acknowledged": accepted[index], "summary": observed, "counter": int(count)})
    return {"campaignCounter": int(campaign_counter), "targets": checks,
            "sameCounts": int(campaign_counter) == sum(accepted.values())
            and all(row["acknowledged"] == row["summary"] == row["counter"] for row in checks)}


def validate_observer_target(database, port):
    if not re.fullmatch(r"coglatas_aq_diagnostic_[0-9a-f]{32}", database):
        raise ValueError("Expected a disposable AQ database name")
    if not 1024 <= port <= 65535:
        raise ValueError("Expected an explicit unprivileged PostgreSQL port")


def postgres_connection(executable, database, port):
    validate_observer_target(database, port)
    environment = os.environ.copy()
    for option in ("PGHOSTADDR", "PGSERVICE", "PGOPTIONS"):
        environment.pop(option, None)
    environment["PGCONNECT_TIMEOUT"] = "2"
    command = [str(executable.resolve()), "-AtXw", "-q", "-v", "ON_ERROR_STOP=1",
               "-h", "127.0.0.1", "-p", str(port), "-d", database]
    return command, environment


def read_durable_state(executable, database, port, campaign):
    command, environment = postgres_connection(executable, database, port)
    completed = subprocess.run(
        [*command, "-v", "campaign=" + guid(campaign)], env=environment,
        input=DURABLE_READBACK, text=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        check=True, timeout=10,
    )
    return json.loads(completed.stdout)


def durable_reconciliation(snapshot, targets, accepted, received_by_target):
    by_id = {row["id"]: row for row in snapshot["targets"]}
    counts_match = set(by_id) == {target.target for target in targets} and len(by_id) == len(snapshot["targets"])
    receipts_match = counts_match
    if counts_match:
        for index, target in enumerate(targets):
            row = by_id[target.target]
            count = accepted[index]
            counts_match &= row["counter"] == row["submissions"] == row["completeWrites"] == count
            receipts_match &= len(row["receipts"]) == count and set(row["receipts"]) == received_by_target[index]
    return {"campaignCounter": snapshot["campaignCounter"], "targetCount": len(by_id),
            "sameCounts": counts_match and snapshot["campaignCounter"] == sum(accepted.values()),
            "sameReceipts": receipts_match}


def report_durable_reconciliation(snapshot, targets, accepted, received_by_target):
    durable = durable_reconciliation(snapshot, targets, accepted, received_by_target)
    print(json.dumps({"event": "postgres_reconciliation", **durable}))
    return durable["sameCounts"] and durable["sameReceipts"]


def smoke(actor, target, guest):
    receipts = set()
    observations = []
    for index in range(2):
        headers = {**guest, "Idempotency-Key": str(uuid5(NAMESPACE, f"smoke:{index}"))}
        status, packet, _ = exchange(actor.port, "POST", target.path + "/submissions", headers, payload(target, index))
        receipts.add(receipt(status, packet))
        status, packet, _ = exchange(actor.port, "GET", summary_path(target.presentation), actor.headers())
        observations.append(summary(envelope(status, packet, 200)))
    if len(receipts) != 2 or observations != [1, 2]:
        raise ValueError("The functional fixture did not reconcile two receipts and summaries")
    print(json.dumps({"event": "functional_smoke", "submissions": 2, "summaryReadbacks": observations}))
    return receipts


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--arm", choices=("control", "2394", "2525", "2430"), default="control")
    parser.add_argument("--product-sha")
    parser.add_argument("--product-tree")
    parser.add_argument("--application-artifact-sha256")
    parser.add_argument("--fixture-artifact-sha256")
    parser.add_argument("--psql", type=Path)
    parser.add_argument("--postgres-database")
    parser.add_argument("--postgres-port", type=int)
    execution = parser.add_mutually_exclusive_group()
    execution.add_argument("--execute-exclusive-fixture", action="store_true")
    execution.add_argument("--functional-smoke-exclusive", action="store_true")
    args = parser.parse_args()
    artifact_hashes = (args.application_artifact_sha256, args.fixture_artifact_sha256)
    if any(value is not None for value in artifact_hashes):
        if not args.execute_exclusive_fixture or not all(
                re.fullmatch(r"[0-9a-f]{64}", value or "") for value in artifact_hashes):
            parser.error("Supply both lowercase artifact SHA-256 digests together with --execute-exclusive-fixture")
    database_options = (args.psql, args.postgres_database, args.postgres_port)
    if any(option is not None for option in database_options):
        if not (args.execute_exclusive_fixture or args.functional_smoke_exclusive) or not all(
                option is not None for option in database_options):
            parser.error("Supply all three PostgreSQL options together with an explicit fixture execution mode")
    plan = {
        "arm": args.arm, "presentations": PRESENTATIONS,
        "submissionOffers": SUBMISSIONS, "submissionRatePerSecond": SUBMISSIONS_PER_SECOND,
        "summaryOffers": SUMMARIES, "summaryRatePerSecond": SUMMARIES_PER_SECOND,
        "guestSessions": GUEST_SESSIONS, "requestDeadlineSeconds": DEADLINE_SECONDS,
        "maximumPending": MAX_PENDING,
    }
    if not (args.execute_exclusive_fixture or args.functional_smoke_exclusive):
        print(json.dumps({"event": "plan", **plan}))
        return 0
    try:
        if not all(re.fullmatch(r"[0-9a-f]{40}", item or "") for item in (args.product_sha, args.product_tree)):
            raise ValueError("Supply the exact built Product SHA and tree")
        if os.environ.get("AQ_MEASUREMENT_FIXTURE") != "fresh-exclusive-synthetic-loopback":
            raise ValueError("An exclusive fresh synthetic fixture is required")
        if args.psql is not None:
            validate_observer_target(args.postgres_database, args.postgres_port)
            if not args.psql.is_file():
                raise ValueError("Expected an existing psql executable")
        port = loopback_port(os.environ["COGLATAS_AQ_SYNTHETIC_ORIGIN"])
        tenant = os.environ["COGLATAS_AQ_SYNTHETIC_TENANT_SLUG"]
        email = os.environ["COGLATAS_AQ_SYNTHETIC_EMAIL"]
        if tenant != "qr-browser-fixture" or email != "aq-qr-operator@example.test":
            raise ValueError("The configured identity does not match the known disposable fixture")
        if args.execute_exclusive_fixture:
            driver_sha256 = sha256(Path(__file__).read_bytes()).hexdigest()
            setup_started_utc = datetime.now(timezone.utc).isoformat()
        actor = State(port, tenant)
        actor.prime_csrf()
        actor.call("POST", "/api/auth/login", 200, {
            "email": email, "password": os.environ["COGLATAS_AQ_SYNTHETIC_PASSWORD"],
        }, enveloped=False)
        actor.prime_csrf()
        count = 1 if args.functional_smoke_exclusive else PRESENTATIONS
        campaign, targets = prepare(actor, guid(os.environ["COGLATAS_AQ_EVENT_ID"]),
                                    guid(os.environ["COGLATAS_AQ_EVENT_PROJECT_ID"]), count)
        campaign_id = campaign.rsplit("/", 1)[1]
        if args.psql is not None:
            initial = durable_reconciliation(read_durable_state(*database_options, campaign_id), targets,
                                             Counter(), defaultdict(set))
            if not (initial["sameCounts"] and initial["sameReceipts"]):
                raise ValueError("PostgreSQL campaign did not match the empty synthetic fixture")
        if args.functional_smoke_exclusive:
            receipts = smoke(actor, targets[0], guest_headers(port, 1)[0])
            if args.psql is None:
                return 0
            return int(not report_durable_reconciliation(
                read_durable_state(*database_options, campaign_id), targets, Counter({0: len(receipts)}), {0: receipts}))
        guests = guest_headers(port, GUEST_SESSIONS)
        outcomes, accepted, received_by_target, duplicate_receipts, duration, phases = measure(
            port, targets, guests, actor.headers())
        criteria = {"submission": 2_000, "summary": 3_000}
        meets_latency = all(outcomes[kind]["p95Ms"] is not None and outcomes[kind]["p95Ms"] <= limit
                            for kind, limit in criteria.items())
        print(json.dumps({"event": "measurement", **plan, "productSha": args.product_sha,
                          "productTree": args.product_tree, "durationSeconds": duration,
                          "provenance": {"driverSha256": driver_sha256,
                                         "declaredApplicationArtifactSha256": args.application_artifact_sha256,
                                         "declaredFixtureArtifactSha256": args.fixture_artifact_sha256},
                          "phases": {"setupStartedUtc": setup_started_utc, **phases},
                          "postgresReconciliationEnabled": args.psql is not None, "outcomes": outcomes, "duplicateReceipts": duplicate_receipts,
                          "provisionalP95LimitsMs": criteria, "withinP95Limits": meets_latency}))
        comparison = reconcile(actor, campaign, targets, accepted)
        print(json.dumps({"event": "api_reconciliation", **comparison}))
        durable_passed = True
        if args.psql is not None:
            durable_passed = report_durable_reconciliation(
                read_durable_state(*database_options, campaign_id), targets, accepted, received_by_target)
        print(json.dumps({"event": "reconciliation_completed",
                          "completedUtc": datetime.now(timezone.utc).isoformat()}))
        return int(not (comparison["sameCounts"] and durable_passed and duplicate_receipts == 0 and meets_latency
                        and outcomes["submission"]["outcomes"].get("201") == SUBMISSIONS
                        and outcomes["summary"]["outcomes"].get("200") == SUMMARIES))
    except (KeyError, TypeError, ValueError, OSError, http.client.HTTPException, subprocess.SubprocessError) as error:
        print(f"AQ fixture contract failed ({type(error).__name__}). Inspect local synthetic host diagnostics.", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
