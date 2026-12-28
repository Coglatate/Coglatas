"""Bind temporary Main CI scanner exceptions to the verified runtime image."""

import json
import sys
from datetime import date, datetime, timezone
from pathlib import Path

EXPIRES = date(2026, 12, 24)


def prepare(policy, digest, today):
    if today > EXPIRES:
        return policy

    # USN-9867-1. Accepted risk cannot waive a reported fix or Critical severity.
    for package in ("login.defs", "passwd"):
        policy["exceptions"].append({
            "advisoryId": "CVE-2026-150246",
            "package": {"name": package, "version": "1:4.17.4-2ubuntu3.2"},
            "imageDigest": digest,
            "scope": "runtime-image",
            "kind": "accepted-risk",
            "rationale": "Scanners still report no fix for the Ubuntu shadow security build.",
            "compensatingControl": "Dockerfile enforces the passwd security floor and a non-root runtime.",
            "owner": "NYGsatoshi",
            "expiresOn": EXPIRES.isoformat(),
            "evidence": "https://ubuntu.com/security/notices/USN-9867-1",
        })
    return policy


if __name__ == "__main__":
    source, digest = sys.argv[1:]
    policy = json.loads(Path(source).read_text(encoding="utf-8"))
    print(json.dumps(prepare(policy, digest, datetime.now(timezone.utc).date()), indent=2))
