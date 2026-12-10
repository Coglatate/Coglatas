#!/usr/bin/env python3
"""Replay and inspect the frozen Bandit candidate wheel closure, without install.

The existing runner pip's vendored packaging parser checks the frozen graph.
No resolver or installer runs; the exact pip and packaging versions are recorded. No candidate wheel is imported, executed or extracted.
"""
from __future__ import annotations

import argparse
from collections import deque
from email import policy as email_policy
from email.parser import BytesParser
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import sys
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
import zipfile

from pip import __version__ as pip_version
from pip._vendor import packaging
from pip._vendor.packaging.markers import default_environment
from pip._vendor.packaging.requirements import Requirement
from pip._vendor.packaging.specifiers import SpecifierSet
from pip._vendor.packaging.tags import sys_tags
from pip._vendor.packaging.utils import canonicalize_name, parse_wheel_filename
from pip._vendor.packaging.version import Version

from inspect_python_sast_wheel import single_header, validate_archive_names
from inventory_changed_csharp_coverage import git
from verify_native_coverage_evidence import digest, load_json, owned_file, validate_identity

ROOT = Path(__file__).resolve().parents[2]
POLICY = "governance/python-sast-closure-candidate.json"
ROOT_POLICY = "governance/python-sast-wheel-candidate.json"
ROOT_RECEIPT = "artifacts/python-sast-wheel/receipt.json"
LIMIT = 8 * 1024 * 1024


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise ValueError("Unexpected release metadata redirect")


def fetch_release(name: str, version: str) -> dict:
    if canonicalize_name(name) != name or not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", name):
        raise ValueError("Invalid canonical PyPI project")
    if str(Version(version)) != version:
        raise ValueError("Noncanonical release version")
    url = f"https://pypi.org/pypi/{name}/{version}/json"
    request = Request(url, headers={"Accept": "application/json",
                                    "User-Agent": "Coglatas-wheel-metadata-qualification"})
    with build_opener(NoRedirect()).open(request, timeout=30) as response:
        raw = response.read(LIMIT + 1)
    if len(raw) > LIMIT:
        raise ValueError("PyPI release metadata exceeds budget")
    def unique_pairs(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError("Duplicate PyPI release JSON key")
            result[key] = value
        return result
    result = json.loads(raw, object_pairs_hook=unique_pairs)
    if not isinstance(result, dict):
        raise ValueError("Invalid PyPI release metadata")
    return result


def verify_release(record: dict, release: dict) -> str:
    info = release["info"]
    if canonicalize_name(info["name"]) != record["name"] or Version(info["version"]) != Version(record["version"]):
        raise ValueError("PyPI release identity mismatch")
    matches = [item for item in release["urls"] if item["filename"] == record["filename"]]
    if len(matches) != 1:
        raise ValueError("Missing or ambiguous PyPI wheel")
    item = matches[0]
    url = urlsplit(item["url"])
    if (item.get("packagetype") != "bdist_wheel" or item.get("yanked") is not False
            or item.get("digests", {}).get("sha256") != record["sha256"]
            or item.get("size") != record["bytes"]
            or url.scheme != "https" or url.netloc != "files.pythonhosted.org"
            or url.query or url.fragment or url.path.split("/")[-1] != record["filename"]):
        raise ValueError("PyPI wheel digest, size, URL or availability mismatch")
    return item["url"]


def license_metadata(metadata, archive: zipfile.ZipFile, dist: str) -> dict:
    expressions = metadata.get_all("License-Expression", [])
    legacy = metadata.get_all("License", [])
    # Long legacy license text is not copied into the receipt.
    declarations = {}
    for field, values in (("License-Expression", expressions), ("License", legacy)):
        declarations[field] = [
            {"value": text if len(text) <= 160 and "\n" not in text else None,
             "sha256": hashlib.sha256(text.encode("utf-8")).hexdigest()}
            for value in values for text in [str(value).strip()]
        ]
    candidates = set()
    files = {info.filename for info in archive.infolist() if not info.is_dir()}
    declared = [str(value) for value in metadata.get_all("License-File", [])]
    if len(declared) != len(set(declared)):
        raise ValueError("Duplicate declared notice path")
    for relative in declared:
        if (not relative or "\\" in relative or ":" in relative
                or any(part in ("", ".", "..") for part in relative.split("/"))):
            raise ValueError("Unsafe declared notice path")
        matches = {dist + "/licenses/" + relative, dist + "/" + relative} & files
        if len(matches) != 1:
            raise ValueError("Missing or ambiguous declared notice")
        candidates |= matches
    for member in files:
        relative = member.removeprefix(dist + "/")
        if member.startswith(dist + "/") and (
            relative.startswith("licenses/") or
            relative.upper().startswith(("LICENSE", "NOTICE", "COPYING", "AUTHORS"))
        ):
            candidates.add(member)
        elif len(member.split("/")) == 1 and member.upper().startswith(("LICENSE", "NOTICE", "COPYING")):
            candidates.add(member)
    notices = []
    for member in sorted(candidates):
        data = archive.read(member)
        if not data:
            raise ValueError("Empty bundled notice")
        notices.append({"path": member, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()})
    classifiers = [str(value) for value in metadata.get_all("Classifier", [])
                   if str(value).startswith("License ::")]
    return {"declarations": declarations, "classifiers": classifiers,
            "notices": notices, "state": "REVIEW_PENDING",
            "missingDeclarationAndClassifier": not bool(expressions or legacy or classifiers),
            "ambiguousDeclaration": bool(expressions and legacy) or len(expressions) > 1 or len(legacy) > 1,
            "missingRecognizedNotice": not bool(notices)}


def inspect_wheel(path: Path, supported: set, python_version: str) -> dict:
    if path.is_symlink() or not path.is_file():
        raise ValueError("Unexpected downloaded file")
    name, version, _, tags = parse_wheel_filename(path.name)
    if not tags & supported:
        raise ValueError("Incompatible candidate wheel")
    with zipfile.ZipFile(path) as archive:
        names = validate_archive_names(archive)
        dists = {item.split("/", 1)[0] for item in names if item.split("/", 1)[0].endswith(".dist-info")}
        if len(dists) != 1:
            raise ValueError("Ambiguous distribution metadata")
        dist = dists.pop()
        for suffix in ("/METADATA", "/WHEEL"):
            if dist + suffix not in names:
                raise ValueError("Missing candidate wheel metadata")
        raw = archive.read(dist + "/METADATA")
        metadata = BytesParser(policy=email_policy.default).parsebytes(raw)
        if canonicalize_name(single_header(metadata, "Name")) != name or Version(single_header(metadata, "Version")) != version:
            raise ValueError("Wheel filename and metadata identities differ")
        requires_python = metadata.get_all("Requires-Python", [])
        if len(requires_python) > 1 or (requires_python and not SpecifierSet(str(requires_python[0])).contains(python_version, prereleases=True)):
            raise ValueError("Incompatible Requires-Python")
        requires = sorted(str(value) for value in metadata.get_all("Requires-Dist", []))
        extras = sorted({canonicalize_name(str(value)) for value in metadata.get_all("Provides-Extra", [])})
        for text in requires:
            requirement = Requirement(text)
            if requirement.url:
                raise ValueError("Direct-reference dependencies not admitted")
        record = {"name": name, "version": str(version), "filename": path.name,
                  "sha256": digest(path), "bytes": path.stat().st_size,
                  "metadataSha256": hashlib.sha256(raw).hexdigest(),
                  "metadataVersion": single_header(metadata, "Metadata-Version"),
                  "requiresPython": str(requires_python[0]) if requires_python else None,
                  "requiresDist": requires, "providesExtra": extras,
                  "licenseEvidence": license_metadata(metadata, archive, dist)}
    return record


def verify_graph(records: dict, root: str, environment: dict) -> dict:
    if root not in records:
        raise ValueError("Root wheel missing")
    active_extras = {root: set()}
    checked = set()
    queue = deque([(root, "")])
    edges = set()
    while queue:
        name, extra = queue.popleft()
        if (name, extra) in checked:
            continue
        checked.add((name, extra))
        record = records[name]
        if extra and extra not in record["providesExtra"]:
            raise ValueError("Requested extra absent in resolved wheel")
        for text in record["requiresDist"]:
            req = Requirement(text)
            if req.url:
                raise ValueError("Direct-reference dependencies not admitted")
            if req.marker and not req.marker.evaluate(environment={**environment, "extra": extra}):
                continue
            target = canonicalize_name(req.name)
            if target not in records:
                raise ValueError("Missing active runtime dependency: " + target)
            if not req.specifier.contains(records[target]["version"], prereleases=True):
                raise ValueError("Unsatisfied active runtime dependency: " + target)
            edges.add((name, extra, target, text))
            if target not in active_extras:
                active_extras[target] = set()
                queue.append((target, ""))
            for selected in sorted(canonicalize_name(value) for value in req.extras):
                if selected not in active_extras[target]:
                    active_extras[target].add(selected)
                    queue.append((target, selected))
    if set(active_extras) != set(records):
        raise ValueError("Unexpected unreachable wheel in closure")
    return {"activeExtras": {name: sorted(values) for name, values in sorted(active_extras.items())},
            "edges": [{"from": a, "fromExtra": extra, "to": b, "requiresDist": req}
                      for a, extra, b, req in sorted(edges)]}


def validate_frozen(policy: dict, supported: set) -> dict:
    entries = policy["frozenWheels"]
    if not isinstance(entries, list) or not 1 <= len(entries) <= policy["maxWheels"]:
        raise ValueError("Missing or excessive frozen wheel set")
    by_name = {}
    for entry in entries:
        name, version, _, tags = parse_wheel_filename(entry["filename"])
        url = urlsplit(entry["url"])
        if (name != entry["name"] or str(version) != entry["version"]
                or name in by_name or not tags & supported
                or type(entry["bytes"]) is not int or not 0 < entry["bytes"] <= policy["maxDownloadBytes"]
                or any(not re.fullmatch(r"[0-9a-f]{64}", entry[key])
                       for key in ("sha256", "metadataSha256"))
                or url.scheme != "https" or url.netloc != "files.pythonhosted.org"
                or not url.path.startswith("/packages/") or url.path.split("/")[-1] != entry["filename"]
                or url.query or url.fragment):
            raise ValueError("Invalid or duplicate frozen wheel identity")
        by_name[name] = entry
    root = by_name.get(policy["root"]["name"], {})
    if (root.get("version") != policy["root"]["version"]
            or root.get("sha256") != policy["root"]["wheelSha256"]):
        raise ValueError("Frozen root differs from candidate policy")
    if sum(entry["bytes"] for entry in entries) > policy["maxDownloadBytes"]:
        raise ValueError("Frozen wheel set exceeds byte budget")
    return by_name


def verify_frozen_bytes(raw: bytes, entry: dict) -> None:
    if len(raw) != entry["bytes"] or hashlib.sha256(raw).hexdigest() != entry["sha256"]:
        raise ValueError("Frozen wheel bytes differ")


def download_frozen(wheel: Path, folder: Path, frozen: dict, root_name: str) -> None:
    folder.mkdir(mode=0o700, parents=False, exist_ok=False)
    opener = build_opener(NoRedirect())
    # Verify every exact release before acquiring any additional wheel.
    for entry in frozen.values():
        if verify_release(entry, fetch_release(entry["name"], entry["version"])) != entry["url"]:
            raise ValueError("Frozen PyPI wheel URL differs")
    for name, entry in sorted(frozen.items()):
        if name == root_name:
            if wheel.name != entry["filename"]:
                raise ValueError("Root wheel filename differs")
            with wheel.open("rb") as handle:
                raw = handle.read(entry["bytes"] + 1)
        else:
            request = Request(entry["url"], headers={"User-Agent": "Coglatas-wheel-metadata-qualification"})
            with opener.open(request, timeout=30) as response:
                raw = response.read(entry["bytes"] + 1)
        verify_frozen_bytes(raw, entry)
        with (folder / entry["filename"]).open("xb") as handle:
            handle.write(raw)


def require_frozen_record(record: dict, frozen: dict) -> dict:
    entry = frozen.get(record["name"])
    if entry is None or any(record.get(key) != entry[key] for key in
                            ("name", "version", "filename", "bytes", "sha256", "metadataSha256")):
        raise ValueError("Inspected wheel differs from frozen metadata")
    return entry


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--wheel", type=Path, required=True)
    parser.add_argument("--download-dir", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    root = ROOT.resolve()
    sha, run, attempt = (os.environ[key] for key in ("GITHUB_SHA", "GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT"))
    tree = git(root, "rev-parse", "HEAD^{tree}").decode().strip()
    validate_identity(sha, tree, run, attempt)
    if git(root, "rev-parse", "HEAD").decode().strip() != sha:
        raise ValueError("Wrong checkout")
    policy_file = owned_file(root, POLICY)
    root_policy_file = owned_file(root, ROOT_POLICY)
    for relative, path in ((POLICY, policy_file), (ROOT_POLICY, root_policy_file)):
        if path.read_bytes() != git(root, "show", sha + ":" + relative):
            raise ValueError("Candidate policy differs from Git")
    policy = load_json(policy_file)
    root_policy = load_json(root_policy_file)
    if (policy["schemaVersion"] != 1 or policy["status"] != "FROZEN_METADATA_ONLY_NOT_APPROVED"
            or policy["root"] != {"name": "bandit", "version": "1.9.4",
                                 "wheelSha256": root_policy["wheel"]["sha256"], "extras": []}
            or policy["environment"] != {"implementation": "CPython", "pythonMajorMinor": "3.13",
                                         "system": "Linux", "machine": "x86_64"}
            or policy["index"] != "https://pypi.org/simple"):
        raise ValueError("Unexpected closure policy")
    if (platform.python_implementation(), sys.version_info[:2], platform.system(), platform.machine()) != (
            "CPython", (3, 13), "Linux", "x86_64"):
        raise ValueError("Unexpected resolver environment")
    root_receipt_file = owned_file(root, ROOT_RECEIPT)
    root_receipt = load_json(root_receipt_file)
    if (any(root_receipt.get(key) != value for key, value in
            (("sourceSha", sha), ("treeSha", tree), ("runId", run), ("attempt", attempt),
             ("wheelSha256", policy["root"]["wheelSha256"]), ("status", "WHEEL_METADATA_INSPECTED"),
             ("policySha256", digest(root_policy_file))))
            or root_receipt.get("executed") is not False
            or root_receipt.get("installed") is not False
            or root_receipt.get("publisherLicenseBlobMatched") is not True
            or root_receipt.get("licenseApproval") != "NOT_EVALUATED"):
        raise ValueError("Missing current-run root wheel inspection")
    wheel = args.wheel.resolve(strict=True)
    if args.wheel.is_symlink() or digest(wheel) != policy["root"]["wheelSha256"]:
        raise ValueError("Root wheel differs")
    folder = args.download_dir.resolve()
    folder.relative_to(Path(os.environ["RUNNER_TEMP"]).resolve())
    environment = default_environment()
    supported = set(sys_tags())
    frozen = validate_frozen(policy, supported)
    download_frozen(wheel, folder, frozen, policy["root"]["name"])
    paths = sorted(folder.iterdir())
    if {path.name for path in paths} != {entry["filename"] for entry in frozen.values()}:
        raise ValueError("Downloaded wheel set differs from frozen candidate")
    if not 1 <= len(paths) <= policy["maxWheels"] or any(
            path.suffix != ".whl" or path.is_symlink() or not path.is_file() for path in paths):
        raise ValueError("Non-wheel or excessive candidate closure")
    if sum(path.stat().st_size for path in paths) > policy["maxDownloadBytes"]:
        raise ValueError("Candidate closure exceeds download budget")
    records = {}
    for path in paths:
        record = inspect_wheel(path, supported, environment["python_full_version"])
        if record["name"] in records:
            raise ValueError("Duplicate distribution in candidate closure")
        entry = require_frozen_record(record, frozen)
        record["url"] = entry["url"]
        records[record["name"]] = record
    bandit = records.get("bandit", {})
    if bandit.get("sha256") != policy["root"]["wheelSha256"] or bandit.get("version") != "1.9.4":
        raise ValueError("Resolved root differs from inspected root")
    if bandit["requiresDist"] != root_receipt["declaredRequiresDist"]:
        raise ValueError("Root dependency declarations differ")
    graph = verify_graph(records, "bandit", environment)
    result = {"schemaVersion": 1, "status": "CANDIDATE_WHEEL_CLOSURE_INSPECTED",
              "sourceSha": sha, "treeSha": tree, "runId": run, "attempt": attempt,
              "policySha256": digest(policy_file), "rootReceiptSha256": digest(root_receipt_file),
              "environment": environment, "pipVersion": pip_version, "packagingVersion": packaging.__version__,
              "rootExtras": [], "wheelCount": len(records),
              "acquisitionMode": "EXACT_FROZEN_WHEEL_REPLAY",
              "sourceClosureSha256": policy["sourceEvidence"]["closureSha256"],
              "wheels": [records[name] for name in sorted(records)], **graph,
              "candidatePins": [f"{row['name']}=={row['version']} --hash=sha256:{row['sha256']}"
                                for row in (records[name] for name in sorted(records))],
              "installed": False, "executed": False, "licenseApproval": "NOT_EVALUATED",
              "dependencyVulnerabilityReview": "PENDING", "pluginLicensesReview": "PENDING",
              "attestationReview": "PENDING", "productSastStatus": "NOT_EVALUATED",
              "releaseAdmission": "NOT_EVALUATED"}
    output = args.output.resolve()
    output.relative_to(root / "artifacts")
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("x", encoding="utf-8") as handle:
        json.dump(result, handle, indent=2, sort_keys=True)
        handle.write("\n")
    print(f"Candidate closure inspected: {len(records)} wheels; no installation or admission")


if __name__ == "__main__":
    main()
