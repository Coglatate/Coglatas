#!/usr/bin/env python3
"""Observe pinned PyYAML build-tool wheels without installing or executing them."""
from __future__ import annotations

from email import policy as email_policy
from email.parser import BytesParser
import hashlib
import json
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

from inspect_python_sast_wheel import git_blob_sha1, single_header, validate_archive_names
from inventory_changed_csharp_coverage import git
from inventory_python_sast_closure import NoRedirect, fetch_release, inspect_wheel, verify_graph, verify_release
from inventory_python_sast_review import (
    advisory_queries, archive_inventory, fetch_advisory_response, observe_advisories,
    parse_advisories, source_advisory_identities, write_receipt,
)
from inspect_pyyaml_source_candidate import POLICY as SOURCE_POLICY, OUTPUT as SOURCE_RECEIPT, HOLD
from verify_native_coverage_evidence import digest, load_json, owned_file, validate_identity

ROOT = Path(__file__).resolve().parents[2]
POLICY = "governance/python-sast-native-free-build-tools-candidate.json"
OUTPUT = "artifacts/python-sast-wheel/pyyaml-build-tools-candidate.json"
COMPONENT_OUTPUT = "artifacts/python-sast-wheel/pyyaml-build-tool-components.json"
NOTICE_LIMIT = 16 * 1024
SOURCE_NOTICE_PATHS = {"setuptools": ("pypa/setuptools", "LICENSE"),
                       "cython": ("cython/cython", "LICENSE.txt")}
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
        source = pin["sourceNotice"]
        if (type(pin.get("bytes")) is not int or not 0 < pin["bytes"] <= LIMIT
                or any(not re.fullmatch(r"[0-9a-f]{64}", pin.get(key, ""))
                       for key in ("metadataSha256", "componentInventorySha256"))
                or not re.fullmatch(r"https://files\.pythonhosted\.org/packages/(?:[a-f0-9]+/)+"
                                    + re.escape(pin["filename"]), pin.get("url", ""))
                or (source["repository"], source["path"]) != SOURCE_NOTICE_PATHS[name]
                or not re.fullmatch(r"[0-9a-f]{40}", source["commit"])
                or not re.fullmatch(r"[0-9a-f]{40}", source["gitBlobSha1"])
                or type(source["bytes"]) is not int or not 0 < source["bytes"] <= NOTICE_LIMIT):
            raise ValueError("Invalid build tool replay or source notice pin")
        launchers = pin["launcherGitBlobs"]
        if not isinstance(launchers, dict) or len(launchers) > 16:
            raise ValueError("Invalid launcher pin set")
        for path, entry in launchers.items():
            if (name != "setuptools" or not re.fullmatch(r"setuptools/(?:cli|gui)(?:-32|-64|-arm64)?\.exe", path)
                    or not re.fullmatch(r"[0-9a-f]{40}", entry.get("gitBlobSha1", ""))
                    or type(entry.get("bytes")) is not int or not 0 < entry["bytes"] <= LIMIT):
                raise ValueError("Invalid launcher source blob pin")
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
            or size != pin["bytes"] or url != pin["url"]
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


def component_inventory_digest(record: dict) -> str:
    snapshot = {key: sorted(record[key], key=lambda row: row["path"])
                for key in ("nativeMembers", "noticeLikeMembers", "nestedDistributionMetadata")}
    snapshot.update({key: record[key] for key in
                     ("vendorPathMemberCount", "vendorPathInventorySha256",
                      "archiveFileCount", "pythonSourceFileCount")})
    data = json.dumps(snapshot, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha256(data.encode("utf-8")).hexdigest()


def require_replay(pin: dict, record: dict) -> None:
    if (any(record.get(key) != pin[key] for key in
            ("name", "version", "filename", "sha256", "bytes", "url", "metadataSha256"))
            or component_inventory_digest(record) != pin["componentInventorySha256"]):
        raise ValueError("Frozen build tool metadata or component inventory differs")


def compare_source_notice(path: Path, pin: dict, notice: bytes) -> dict:
    source = pin["sourceNotice"]
    if (len(notice) != source["bytes"] or not 0 < len(notice) <= NOTICE_LIMIT
            or git_blob_sha1(notice) != source["gitBlobSha1"]):
        raise ValueError("Build tool source notice bytes differ")
    if path.is_symlink() or not path.is_file() or digest(path) != pin["sha256"]:
        raise ValueError("Build tool notice wheel identity differs")
    crlf = notice.replace(b"\n", b"\r\n") if b"\r" not in notice else notice
    matches = []
    count = 0
    with zipfile.ZipFile(path) as archive:
        validate_archive_names(archive)
        for info in archive.infolist():
            if info.is_dir():
                continue
            count += 1
            with archive.open(info) as stream:
                data = stream.read(info.file_size + 1)
            if len(data) != info.file_size:
                raise ValueError("Truncated build wheel member")
            match = ("EXACT_COMPLETE_MEMBER" if data == notice else
                     "EXACT_EMBEDDED_BYTES" if notice in data else
                     "CRLF_VARIATION" if crlf != notice and crlf in data else None)
            if match:
                matches.append({"path": info.filename, "match": match,
                                "sha256": hashlib.sha256(data).hexdigest()})
    return {"sourceNotice": source, "sourceNoticeSha256": hashlib.sha256(notice).hexdigest(),
            "inspectedRegularMemberCount": count,
            "matches": sorted(matches, key=lambda row: row["path"]),
            "exactMatchCount": sum(row["match"].startswith("EXACT_") for row in matches),
            "lineEndingVariationCount": sum(row["match"] == "CRLF_VARIATION" for row in matches),
            "noticeTermsReview": "PENDING", "licenseApproval": "NOT_EVALUATED"}


def observe_source_notice(path: Path, pin: dict) -> dict:
    source = pin["sourceNotice"]
    if ((source["repository"], source["path"]) != SOURCE_NOTICE_PATHS[pin["name"]]
            or not re.fullmatch(r"[0-9a-f]{40}", source["commit"])
            or type(source["bytes"]) is not int or not 0 < source["bytes"] <= NOTICE_LIMIT):
        raise ValueError("Unexpected upstream source notice coordinate")
    url = ("https://raw.githubusercontent.com/" + source["repository"] + "/"
           + source["commit"] + "/" + source["path"])
    request = Request(url, headers={"User-Agent": "Coglatas-build-tool-notice-review"})
    with build_opener(NoRedirect()).open(request, timeout=30) as response:
        notice = response.read(source["bytes"] + 1)
    return {**compare_source_notice(path, pin, notice), "sourceUrl": url}


def compare_launcher_blobs(path: Path, pin: dict, record: dict) -> list:
    expected = pin["launcherGitBlobs"]
    members = {row["path"]: row for row in record["nativeMembers"]}
    if len(members) != len(record["nativeMembers"]) or set(members) != set(expected):
        raise ValueError("Native build tool member set differs from reviewed Git paths")
    if path.is_symlink() or not path.is_file() or digest(path) != pin["sha256"]:
        raise ValueError("Build tool launcher wheel identity differs")
    observations = []
    with zipfile.ZipFile(path) as archive:
        validate_archive_names(archive)
        for name, entry in sorted(expected.items()):
            member = members[name]
            info = archive.getinfo(name)
            if (info.file_size != entry["bytes"] or info.file_size != member["bytes"]
                    or not 0 < info.file_size <= LIMIT):
                raise ValueError("Build tool launcher member size differs")
            with archive.open(info) as stream:
                raw = stream.read(info.file_size + 1)
            if len(raw) != info.file_size or hashlib.sha256(raw).hexdigest() != member["sha256"]:
                raise ValueError("Build tool launcher member digest differs")
            actual = git_blob_sha1(raw)
            observations.append({"path": name, "bytes": len(raw), "wheelMemberSha256": member["sha256"],
                                 "observedGitBlobSha1": actual, "tagGitBlobSha1": entry["gitBlobSha1"],
                                 "matchesTaggedBlob": actual == entry["gitBlobSha1"],
                                 "binaryBuildProvenance": "NOT_EVALUATED"})
    return observations


def vendored_coordinates(inventory: list) -> tuple[dict, list]:
    coordinates, associations = {}, []
    for wheel in inventory:
        for row in wheel["nestedDistributionMetadata"]:
            name, version = row["name"], row["version"]
            if (not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", name)
                    or canonicalize_name(name) != name or str(Version(version)) != version
                    or name in coordinates):
                raise ValueError("Invalid or duplicate vendored package coordinate")
            coordinates[name] = {"version": version}
            prefix = row["path"].rsplit("/", 1)[0] + "/"
            notices = [entry["path"] for entry in wheel["noticeLikeMembers"]
                       if entry["path"].startswith(prefix)]
            associations.append({"parentWheel": wheel["name"], "name": name, "version": version,
                                 "metadataPath": row["path"], "metadataSha256": row["sha256"],
                                 "associatedNoticePaths": sorted(notices),
                                 "noticeTermsReview": "PENDING", "sourceCodeEquivalence": "NOT_EVALUATED"})
    if not 1 <= len(coordinates) <= 128:
        raise ValueError("Unexpected vendored coordinate count")
    return coordinates, sorted(associations, key=lambda row: row["name"])


def observe_vendored_advisories(coordinates: dict) -> dict:
    queries = advisory_queries(coordinates)
    payload, transport = fetch_advisory_response(queries)
    result = parse_advisories(payload, queries)
    rows = []
    for query, response in zip(queries, payload["results"]):
        identities = source_advisory_identities({"results": [response]})
        rows.append({"name": query["package"]["name"], "version": query["version"],
                     "matchedAdvisories": identities, "matchedAdvisoryCount": len(identities)})
    return {**transport, "packages": rows,
            "queriedVendoredPackageCount": len(queries),
            "distinctMatchedAdvisoryCount": result["distinctMatchedAdvisoryCount"],
            "status": "VENDORED_PACKAGE_ADVISORY_METADATA_OBSERVED",
            "vendoredCodeAdvisoryDisposition": "PENDING",
            "releaseAdmission": "NOT_EVALUATED"}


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
    records, inventory, source_reviews = {}, [], []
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
            item = {**record, "url": observed["url"],
                    **archive_inventory(path), **inspect_bundled_metadata(path)}
            require_replay(pin, item)
            inventory.append(item)
            source_reviews.append({"name": name, "version": pin["version"],
                                   "componentInventorySha256": component_inventory_digest(item),
                                   "sourceNoticeReview": observe_source_notice(path, pin),
                                   "launcherBlobReview": compare_launcher_blobs(path, pin, item)})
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
    coordinates, associations = vendored_coordinates(inventory)
    vendor_advisories = observe_vendored_advisories(coordinates)
    write_receipt(root / COMPONENT_OUTPUT, {"schemaVersion": 1, **identity,
        "status": "BUILD_TOOL_COMPONENT_EVIDENCE_OBSERVED_NOT_APPROVED",
        "policySha256": digest(policy_file), "buildToolsReceiptSha256": digest(root / OUTPUT),
        "sourceReceiptSha256": digest(source_file), "heldCandidateReceiptSha256": digest(hold_file),
        "sourceReviews": source_reviews, "vendoredNoticeAssociations": associations,
        "vendoredAdvisories": vendor_advisories,
        "buildDependencyClosure": "NOT_APPROVED_DYNAMIC_AND_VENDORED_REVIEW_PENDING",
        "built": False, "installed": False, "executed": False, "activationAllowed": False,
        "licenseApproval": "NOT_EVALUATED", "releaseAdmission": "NOT_EVALUATED"})
    print("Build-tool metadata and component evidence inspected; build and activation NOT_APPROVED")


if __name__ == "__main__":
    main()
