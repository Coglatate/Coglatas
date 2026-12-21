"""Report sanitized AQ deployment evidence without contacting Azure."""

import json
import re
import sys
from datetime import datetime


def utc(value):
    if not isinstance(value, str) or not value.endswith("Z"):
        raise ValueError("Expected a UTC timestamp")
    return datetime.fromisoformat(value[:-1] + "+00:00")


def attempt_identity(record):
    run_id, attempt = record.get("runId"), record.get("attempt")
    if run_id is None and attempt is None:
        return None
    if type(run_id) is not int or run_id < 1 or type(attempt) is not int or attempt < 1:
        raise ValueError("Invalid native run or attempt")
    return run_id, attempt


def reconcile(capture):
    sha = capture["sha"]
    digest = capture["bundleDigest"]
    image = capture["imageId"]
    if (not re.fullmatch(r"[a-f0-9]{40}", sha)
            or not re.fullmatch(r"[a-f0-9]{64}", digest)
            or not re.fullmatch(r"sha256:[a-f0-9]{64}", image)):
        raise ValueError("Invalid candidate identity")
    observed_at = utc(capture["asOf"])
    deadline = utc(capture["acknowledgementDeadline"])
    request = capture["request"]
    expected_attempt = attempt_identity(capture)
    requested_at = utc(capture["requestedAt"]) if capture.get("requestedAt") is not None else None
    acknowledgements = capture["acknowledgements"]
    if request not in ("recorded", "not-sent", "unknown"):
        raise ValueError("Invalid deployment request status")
    if requested_at is not None and (request != "recorded" or requested_at > min(deadline, observed_at)):
        raise ValueError("Request timing is inconsistent with the capture")

    received = []
    for item in acknowledgements:
        timestamp = utc(item["observedAt"])
        if timestamp <= observed_at:
            received.append((timestamp, item))
    if not received:
        acknowledgement = "missing" if observed_at >= deadline else "awaiting"
    elif len(received) != 1:
        acknowledgement = "duplicate"
    else:
        timestamp, item = received[0]
        if item["sha"] != sha or item["bundleDigest"] != digest:
            acknowledgement = "identity-mismatch"
        elif (received_attempt := attempt_identity(item)) is None or expected_attempt is None or requested_at is None:
            acknowledgement = "unattributed"
        elif received_attempt != expected_attempt:
            acknowledgement = "attempt-mismatch"
        elif timestamp < requested_at:
            acknowledgement = "stale"
        else:
            acknowledgement = "late" if timestamp > deadline else "matched"

    revision = capture["observedRevision"]
    observed_image = capture["observedImageId"]
    if revision is None or observed_image is None:
        revision_status = "unknown"
    else:
        revision_status = "matched" if (revision, observed_image) == (sha, image) else "mismatch"
    readiness = capture["readiness"]
    restore = capture["restore"]
    if readiness not in ("pass", "fail", "unknown") or restore not in ("pass", "fail", "unknown"):
        raise ValueError("Invalid verification status")
    ready = revision_status == "matched" and readiness == "pass"
    delivery_verified = request == "recorded" and acknowledgement == "matched"
    return {
        "sha": sha,
        "bundleDigest": digest,
        "imageId": image,
        "request": request,
        "acknowledgement": acknowledgement,
        "observedRevision": revision_status,
        "readiness": readiness,
        "restore": restore,
        "readOnlyReconciliationRequired": (request != "not-sent" or bool(received))
        and not (delivery_verified and ready),
        "evidenceComplete": delivery_verified and ready and restore == "pass",
    }


if __name__ == "__main__":
    try:
        print(json.dumps(reconcile(json.load(sys.stdin)), indent=2))
    except (KeyError, TypeError, ValueError):
        sys.exit("Invalid deployment evidence capture")
