#!/usr/bin/env python3
"""Inspect the exact candidate Bandit wheel without importing or executing it.

Public upstream package metadata is retained, not any scanned repository
source. This does not resolve the dependency closure, verify attestations,
approve a license, or qualify an analyzer.
"""
from __future__ import annotations

import argparse
import configparser
from email import policy as email_policy
from email.parser import BytesParser
import hashlib
import json
import os
from pathlib import Path
import stat
import zipfile

from inventory_changed_csharp_coverage import git
from verify_native_coverage_evidence import digest, load_json, owned_file, validate_identity

ROOT = Path(__file__).resolve().parents[2]
POLICY = "governance/python-sast-wheel-candidate.json"
LIMIT = 16 * 1024 * 1024


def validate_archive_names(archive: zipfile.ZipFile) -> set[str]:
    names = set()
    total = 0
    for info in archive.infolist():
        name = info.filename.rstrip("/")
        if (not name or "\\" in name or ":" in name or name.startswith("/")
                or any(part in ("", ".", "..") for part in name.split("/"))
                or name in names or stat.S_ISLNK(info.external_attr >> 16)
                or info.flag_bits & 1):
            raise ValueError("Unsafe or duplicate wheel archive member")
        total += info.file_size
        if total > LIMIT:
            raise ValueError("Wheel exceeds metadata inspection budget")
        names.add(name)
    return names


def single_header(message, name: str) -> str:
    values = message.get_all(name, [])
    if len(values) != 1 or not values[0].strip():
        raise ValueError("Missing or ambiguous wheel metadata field: " + name)
    return str(values[0]).strip()


def inspect(path: Path, policy: dict) -> dict:
    spec = policy["wheel"]
    if path.name != spec["filename"] or path.is_symlink() or not path.is_file():
        raise ValueError("Unexpected wheel input")
    if not 0 < path.stat().st_size <= LIMIT or digest(path) != spec["sha256"]:
        raise ValueError("Wheel digest or size mismatch")
    if (policy.get("state") != "INSPECTION_ONLY_NOT_APPROVED"
            or policy.get("schemaVersion") != 1):
        raise ValueError("Unexpected candidate policy")
    dist = f"{policy['name']}-{policy['version']}.dist-info"
    with zipfile.ZipFile(path) as archive:
        names = validate_archive_names(archive)
        expected = {dist + "/METADATA", dist + "/WHEEL", dist + "/entry_points.txt"}
        if not expected <= names:
            raise ValueError("Missing expected wheel metadata")
        if {name.split("/", 1)[0] for name in names
                if name.split("/", 1)[0].endswith(".dist-info")} != {dist}:
            raise ValueError("Ambiguous wheel distribution metadata")
        metadata_bytes = archive.read(dist + "/METADATA")
        metadata = BytesParser(policy=email_policy.default).parsebytes(metadata_bytes)
        for field, value in (("Name", policy["name"]), ("Version", policy["version"]),
                             ("Requires-Python", policy["requiresPython"])):
            if single_header(metadata, field) != value:
                raise ValueError("Wheel metadata identity mismatch: " + field)
        expression = single_header(metadata, "License-Expression")
        if expression != policy["licenseExpression"]:
            raise ValueError("Unexpected wheel license expression")
        wheel = BytesParser(policy=email_policy.default).parsebytes(archive.read(dist + "/WHEEL"))
        if single_header(wheel, "Root-Is-Purelib").lower() != "true" or wheel.get_all("Tag") != ["py3-none-any"]:
            raise ValueError("Unexpected wheel platform or interpreter tag")
        notices = {}
        for entry in metadata.get_all("License-File", []):
            relative = str(entry)
            if (not relative or "\\" in relative or ":" in relative
                    or any(part in ("", ".", "..") for part in relative.split("/"))):
                raise ValueError("Unsafe wheel notice path")
            member = dist + "/licenses/" + relative
            if member not in names or relative in notices:
                raise ValueError("Missing or duplicate declared license notice")
            data = archive.read(member)
            if not data:
                raise ValueError("Empty declared license notice")
            notices[relative] = {"sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)}
        if "LICENSE" not in notices:
            raise ValueError("Expected bundled Apache license notice")
        license_text = archive.read(dist + "/licenses/LICENSE").decode("utf-8")
        if "Apache License" not in license_text or "Version 2.0" not in license_text:
            raise ValueError("Bundled license does not identify Apache 2.0")
        entry_points = configparser.ConfigParser(interpolation=None, strict=True)
        entry_points.read_string(archive.read(dist + "/entry_points.txt").decode("utf-8"))
        groups = {name: len(entry_points[name]) for name in entry_points.sections()}
        if not groups.get("bandit.plugins") or not groups.get("bandit.blacklists"):
            raise ValueError("Missing declared analyzer plugin inventory")
        requires = sorted(str(item) for item in metadata.get_all("Requires-Dist", []))
        extras = sorted(str(item) for item in metadata.get_all("Provides-Extra", []))
        if not requires or any(not item.strip() for item in requires):
            raise ValueError("Missing declared dependency metadata")
    return {"schemaVersion": 1, "status": "WHEEL_METADATA_INSPECTED",
            "name": policy["name"], "version": policy["version"],
            "wheelSha256": digest(path), "licenseExpression": expression,
            "requiresPython": policy["requiresPython"], "licenseNotices": notices,
            "declaredRequiresDist": requires, "declaredExtras": extras,
            "entryPointGroups": groups, "pluginLicensesReview": "PENDING",
            "dependencyClosureReview": "PENDING", "attestationReview": "PENDING",
            "installed": False, "executed": False, "productSastStatus": "NOT_EVALUATED",
            "licenseApproval": "NOT_EVALUATED", "releaseAdmission": "NOT_EVALUATED"}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--wheel", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    root = ROOT.resolve()
    sha, run, attempt = (os.environ[key] for key in ("GITHUB_SHA", "GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT"))
    tree = git(root, "rev-parse", "HEAD^{tree}").decode().strip()
    validate_identity(sha, tree, run, attempt)
    if git(root, "rev-parse", "HEAD").decode().strip() != sha:
        raise ValueError("Wrong checkout")
    policy_path = owned_file(root, POLICY)
    if policy_path.read_bytes() != git(root, "show", sha + ":" + POLICY):
        raise ValueError("Candidate policy differs from Git")
    result = inspect(args.wheel, load_json(policy_path))
    result.update({"sourceSha": sha, "treeSha": tree, "runId": run, "attempt": attempt,
                   "policySha256": digest(policy_path)})
    output = args.output.resolve()
    output.relative_to(root / "artifacts")
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("x", encoding="utf-8") as handle:
        json.dump(result, handle, indent=2, sort_keys=True)
        handle.write("\n")
    print("Pinned Bandit wheel metadata inspected; installation, license approval and SAST NOT_EVALUATED")


if __name__ == "__main__":
    main()
