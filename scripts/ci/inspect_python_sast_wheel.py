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


def license_declaration(metadata, expected: str) -> tuple[str, str]:
    """Support the exact upstream legacy declaration and modern SPDX metadata."""
    expression = metadata.get_all("License-Expression", [])
    legacy = metadata.get_all("License", [])
    if expression and legacy:
        raise ValueError("Ambiguous wheel license declaration")
    field = "License-Expression" if expression else "License"
    value = single_header(metadata, field)
    if value != expected:
        raise ValueError("Unexpected wheel license expression or legacy declaration")
    return field, value


def git_blob_sha1(data: bytes) -> str:
    return hashlib.sha1(b"blob " + str(len(data)).encode("ascii") + b"\0" + data,
                        usedforsecurity=False).hexdigest()


def inspect_notices(archive: zipfile.ZipFile, names: set[str], dist: str,
                    metadata, source_license: dict) -> dict:
    """Allow either wheel notice layout, not missing or ambiguous license bytes."""
    declared = [str(value) for value in metadata.get_all("License-File", [])]
    if len(set(declared)) != len(declared):
        raise ValueError("Duplicate declared license notice")
    if "LICENSE" not in declared:
        # Legacy wheels may bundle notices without declaring License-File.
        declared.append("LICENSE")
    # Retain evidence of other bundled notice-like files, even in legacy wheels.
    prefix = dist + "/"
    for member in sorted(names):
        if not member.startswith(prefix):
            continue
        relative = member[len(prefix):]
        if relative.startswith("licenses/"):
            relative = relative[len("licenses/"):]
        if (relative and "/" not in relative
                and relative.upper().startswith(("LICENSE", "NOTICE", "COPYING", "AUTHORS"))
                and relative not in declared):
            declared.append(relative)
    notices = {}
    for relative in sorted(declared):
        if (not relative or "\\" in relative or ":" in relative
                or any(part in ("", ".", "..") for part in relative.split("/"))):
            raise ValueError("Unsafe wheel notice path")
        candidates = [member for member in (dist + "/licenses/" + relative, dist + "/" + relative)
                      if member in names]
        if len(candidates) != 1:
            raise ValueError("Missing or ambiguous bundled license notice")
        data = archive.read(candidates[0])
        if not data:
            raise ValueError("Empty bundled license notice")
        notices[relative] = {"archivePath": candidates[0],
                             "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data),
                             "gitBlobSha1": git_blob_sha1(data)}
        if relative == "LICENSE":
            if git_blob_sha1(data) != source_license["gitBlobSha1"]:
                raise ValueError("Bundled LICENSE differs from publisher source")
            license_text = data.decode("utf-8")
            if "Apache License" not in license_text or "Version 2.0" not in license_text:
                raise ValueError("Bundled license does not identify Apache 2.0")
    return notices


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
        metadata_version = single_header(metadata, "Metadata-Version")
        declaration_field, expression = license_declaration(metadata, policy["licenseExpression"])
        wheel = BytesParser(policy=email_policy.default).parsebytes(archive.read(dist + "/WHEEL"))
        if single_header(wheel, "Root-Is-Purelib").lower() != "true" or wheel.get_all("Tag") != ["py3-none-any"]:
            raise ValueError("Unexpected wheel platform or interpreter tag")
        notices = inspect_notices(archive, names, dist, metadata, policy["sourceLicense"])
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
            "metadataVersion": metadata_version, "licenseDeclarationField": declaration_field,
            "publisherLicenseBlobMatched": True,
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
