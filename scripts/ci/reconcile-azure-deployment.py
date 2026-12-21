"""Report sanitized AQ deployment evidence without contacting Azure."""

import json
import re
import sys
from datetime import datetime


def utc(value):
    if not isinstance(value, str) or not value.endswith("Z"):
        raise ValueError("Expected a UTC timestamp")
    return datetime.fromisoformat(value[:-1] + "+00:00")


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
    acknowledgements = capture["acknowledgements"]
    if request not in ("recorded", "not-sent", "unknown"):
        raise ValueError("Invalid deployment request status")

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
