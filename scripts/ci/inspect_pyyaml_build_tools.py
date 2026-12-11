#!/usr/bin/env python3
"""Observe pinned PyYAML build-tool wheels without installing or executing them."""
from __future__ import annotations

from email import policy as email_policy
from email.parser import BytesParser
import hashlib
import os
from pathlib import Path
import re
import tempfile
from urllib.parse import urlsplit
from urllib.request import Request, build_opener
import zipfile

from pip._vendor.packaging.markers import default_environment
from pip._vendor.packaging.tags import sys_tags
from pip._vendor.packaging.utils import canonicalize_name, parse_wheel_filename
from pip._vendor.packaging.version import Version

from inspect_python_sast_wheel import single_header, validate_archive_names
from inventory_changed_csharp_coverage import git
from inventory_python_sast_closure import NoRedirect, fetch_release, inspect_wheel, verify_graph, verify_release
from inventory_python_sast_review import archive_inventory, observe_advisories, write_receipt
from inspect_pyyaml_source_candidate import POLICY as SOURCE_POLICY, OUTPUT as SOURCE_RECEIPT, HOLD
from verify_native_coverage_evidence import digest, load_json, owned_file, validate_identity

ROOT = Path(__file__).resolve().parents[2]
POLICY = "governance/python-sast-native-free-build-tools-candidate.json"
OUTPUT = "artifacts/python-sast-wheel/pyyaml-build-tools-candidate.json"
LIMIT = 8 * 1024 * 1024
EXPECTED_NAMES = {"setuptools", "cython"}


def validate_policy(policy: dict) -> dict:
    if (policy.get("schemaVersion") != 1
            or policy.get("status") != "BUILD_TOOL_METADATA_ONLY_NOT_APPROVED"
            or policy.get("activationAllowed") is not False
            or not re.fullmatch(r"[0-9a-f]{64}", policy.get("sourceDistributionSha256", ""))
            or type(policy.get("sourceDistributionBytes")) is not int
            or not 0 < policy["sourceDistributionBytes"] <= LIMIT
            or policy.get("activeRequirements") != [
                "setuptools", "Cython>=3.0; python_version >= '3.13'"]):
        raise ValueError("Unexpected inspection-only build policy")
    wheels = policy["wheels"]
    if not isinstance(wheels, list) or len(wheels) != 2:
        raise ValueError("Unexpected build tool candidate count")
    records = {}
    for pin in wheels:
        name, version, _, tags = parse_wheel_filename(pin["filename"])
        if (name not in EXPECTED_NAMES or name in records
                or name != pin["name"] or str(version) != pin["version"]
                or not all(tag.abi == "none" and tag.platform == "any" for tag in tags)
                or not re.fullmatch(r"[0-9a-f]{64}", pin["sha256"])):
            raise ValueError("Invalid build tool candidate identity")
        records[name] = pin
    return records


def select_wheel(pin: dict, release: dict) -> dict:
    files = release["urls"]
    if not isinstance(files, list) or not 1 <= len(files) <= 256:
        raise ValueError("Unexpected publisher file count")
    matches = [item for item in files if item.get("filename") == pin["filename"]]
    if len(matches) != 1:
        raise ValueError("Missing or ambiguous pinned build wheel")
    item = matches[0]
    size, url = item.get("size"), item.get("url", "")
    parts = urlsplit(url)
    if (type(size) is not int or not 0 < size <= LIMIT
            or parts.scheme != "https" or parts.netloc != "files.pythonhosted.org"
            or parts.query or parts.fragment
            or not re.fullmatch(r"/packages/(?:[a-f0-9]+/)+" + re.escape(pin["filename"]), parts.path)):
        raise ValueError("Invalid build wheel origin or size")
    observed = {**pin, "bytes": size, "url": url}
    if verify_release(observed, release) != url:
        raise ValueError("Build wheel identity differs")
    return observed


def inspect_bundled_metadata(path: Path) -> dict:
    """Include notice-like files outside the outer dist-info (e.g. vendored code)."""
    notices, nested, vendor_paths = [], [], []
    with zipfile.ZipFile(path) as archive:
        validate_archive_names(archive)
        members = [info for info in archive.infolist() if not info.is_dir()]
        if len(members) > 20000:
            raise ValueError("Build wheel member count exceeds budget")
        for info in members:
            parts = info.filename.split("/")
            leaf = parts[-1].upper()
            is_notice = leaf.startswith(("LICENSE", "LICENCE", "COPYING", "NOTICE", "AUTHORS"))
            is_nested = len(parts) > 2 and parts[-2].endswith(".dist-info") and parts[-1] == "METADATA"
            if "_vendor" in parts or "vendor" in parts or "vendored" in parts:
                vendor_paths.append(info.filename)
            if not (is_notice or is_nested):
                continue
            if not 0 < info.file_size <= 1024 * 1024:
                raise ValueError("Build wheel notice or metadata exceeds budget")
            data = archive.read(info)
            item = {"path": info.filename, "bytes": len(data),
                    "sha256": hashlib.sha256(data).hexdigest()}
            if is_notice:
                notices.append(item)
            if is_nested:
                metadata = BytesParser(policy=email_policy.default).parsebytes(data)
                if metadata.defects:
                    raise ValueError("Malformed vendored distribution metadata")
                nested.append({**item, "name": canonicalize_name(single_header(metadata, "Name")),
                               "version": str(Version(single_header(metadata, "Version"))),
                               "licenseExpressions": [str(v) for v in metadata.get_all("License-Expression", [])],
                               "legacyLicenseDeclarationCount": len(metadata.get_all("License", []))})
    return {"noticeLikeMembers": sorted(notices, key=lambda row: row["path"]),
            "nestedDistributionMetadata": sorted(nested, key=lambda row: row["path"]),
            "vendorPathMemberCount": len(vendor_paths),
            "vendorPathInventorySha256": hashlib.sha256(
                "\n".join(sorted(vendor_paths)).encode("utf-8")).hexdigest(),
            "vendoredComponentReview": "PENDING"}


def static_graph(records: dict, requirements: list, environment: dict) -> dict:
    if set(records) != EXPECTED_NAMES:
        raise ValueError("Build tool record set differs")
    root = "pyyaml-build-source"
    synthetic = {"name": root, "version": "6.0.4", "requiresDist": requirements, "providesExtra": []}
    try:
        graph = verify_graph({**records, root: synthetic}, root, environment)
    except ValueError as error:
        # Missing transitive requirements are a review result, never silently resolved.
        if str(error).startswith(("Missing active runtime dependency: ", "Unsatisfied active runtime dependency: ")):
            return {"status": "STATIC_BUILD_REQUIREMENTS_UNRESOLVED",
                    "reason": str(error), "dynamicBackendRequirements": "NOT_EVALUATED"}
        raise
    return {"status": "STATIC_DECLARED_REQUIREMENTS_RECONCILED_REVIEW_PENDING",
            **graph, "dynamicBackendRequirements": "NOT_EVALUATED"}


def bind_source_receipt(receipt: dict, identity: dict, policy: dict,
                        source_policy_digest: str, hold_digest: str) -> None:
    if (any(receipt.get(key) != value for key, value in identity.items())
            or receipt.get("status") != "SOURCE_METADATA_INSPECTED_BUILD_NOT_APPROVED"
            or receipt.get("policySha256") != source_policy_digest
            or receipt.get("heldCandidateReceiptSha256") != hold_digest
            or receipt.get("sourceDistribution", {}).get("sha256") != policy["sourceDistributionSha256"]
            or receipt.get("sourceDistribution", {}).get("bytes") != policy["sourceDistributionBytes"]
            or receipt.get("buildSystem", {}).get("activeBuildRequirements") != policy["activeRequirements"]
            or receipt.get("buildSystem", {}).get("dynamicBackendRequirements") != "NOT_EVALUATED"
            or any(receipt.get(key) is not False for key in ("built", "installed", "executed", "activationAllowed"))
            or receipt.get("releaseAdmission") != "NOT_EVALUATED"):
        raise ValueError("Missing exact unapproved source receipt")


def main() -> None:
    root = ROOT.resolve()
    sha, run, attempt = (os.environ[key] for key in ("GITHUB_SHA", "GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT"))
    tree = git(root, "rev-parse", "HEAD^{tree}").decode().strip()
    validate_identity(sha, tree, run, attempt)
    if git(root, "rev-parse", "HEAD").decode().strip() != sha:
        raise ValueError("Wrong checkout")
    identity = {"sourceSha": sha, "treeSha": tree, "runId": run, "attempt": attempt}
    policy_file = owned_file(root, POLICY)
    source_policy_file = owned_file(root, SOURCE_POLICY)
    for name, path in ((POLICY, policy_file), (SOURCE_POLICY, source_policy_file)):
        if path.read_bytes() != git(root, "show", sha + ":" + name):
            raise ValueError("Build/source policy differs from Git")
    policy = load_json(policy_file)
    pins = validate_policy(policy)
    source_file, hold_file = (owned_file(root, name) for name in (SOURCE_RECEIPT, HOLD))
    bind_source_receipt(load_json(source_file), identity, policy, digest(source_policy_file), digest(hold_file))
    environment = default_environment()
    if any(environment.get(key) != value for key, value in policy["environment"].items()):
        raise ValueError("Build review environment differs")
    supported = set(sys_tags())
    records, inventory = {}, []
    with tempfile.TemporaryDirectory(prefix="qsec-build-metadata-", dir=os.environ["RUNNER_TEMP"]) as folder:
        for name, pin in sorted(pins.items()):
            observed = select_wheel(pin, fetch_release(name, pin["version"]))
            request = Request(observed["url"], headers={"User-Agent": "Coglatas-build-wheel-review"})
            with build_opener(NoRedirect()).open(request, timeout=30) as response:
                raw = response.read(observed["bytes"] + 1)
            if len(raw) != observed["bytes"] or hashlib.sha256(raw).hexdigest() != pin["sha256"]:
                raise ValueError("Pinned build wheel bytes differ")
            path = Path(folder) / pin["filename"]
            with path.open("xb") as handle:
                handle.write(raw)
            record = inspect_wheel(path, supported, environment["python_full_version"])
            if any(record[key] != observed[key] for key in ("name", "version", "filename", "sha256", "bytes")):
                raise ValueError("Inspected build wheel identity differs")
            records[name] = record
            inventory.append({**record, "url": observed["url"],
                              **archive_inventory(path), **inspect_bundled_metadata(path)})
    graph = static_graph(records, policy["activeRequirements"], environment)
    observation = observe_advisories(records)
    write_receipt(root / OUTPUT, {"schemaVersion": 1, **identity,
        "status": "BUILD_TOOL_METADATA_INSPECTED_NOT_APPROVED",
        "policySha256": digest(policy_file), "sourceReceiptSha256": digest(source_file),
        "heldCandidateReceiptSha256": digest(hold_file), "environment": environment,
        "wheels": inventory, "staticGraph": graph, "packageAdvisories": observation,
        "buildDependencyClosure": "NOT_APPROVED_DYNAMIC_AND_VENDORED_REVIEW_PENDING",
        "built": False, "installed": False, "executed": False, "activationAllowed": False,
        "licenseApproval": "NOT_EVALUATED", "releaseAdmission": "NOT_EVALUATED"})
    print("Build-tool metadata inspected; build and activation NOT_APPROVED")


if __name__ == "__main__":
    main()
