#!/usr/bin/env python3
"""Inspect a separately pinned PyYAML sdist without building or importing it.

Declared build requirements are not a resolved or approved build closure.
The existing native candidate remains on hold.
"""
from __future__ import annotations

from email import policy as email_policy
from email.parser import BytesParser
import gzip
import hashlib
import io
import os
from pathlib import Path
import re
import tarfile
import tomllib
from urllib.request import Request, build_opener

from pip import __version__ as pip_version
from pip._vendor import packaging
from pip._vendor.packaging.markers import default_environment
from pip._vendor.packaging.requirements import Requirement
from pip._vendor.packaging.utils import canonicalize_name, parse_wheel_filename

from inspect_python_sast_wheel import git_blob_sha1
from inventory_changed_csharp_coverage import git
from inventory_python_sast_closure import NoRedirect, fetch_release, verify_release
from inventory_python_sast_review import native_kind, write_receipt
from verify_native_coverage_evidence import digest, load_json, owned_file, validate_identity

ROOT = Path(__file__).resolve().parents[2]
POLICY = "governance/python-sast-native-free-source-candidate.json"
FROZEN = "governance/python-sast-closure-candidate.json"
REVIEW_POLICY = "governance/python-sast-review-candidate.json"
HOLD = "artifacts/python-sast-wheel/native-candidate-hold.json"
OUTPUT = "artifacts/python-sast-wheel/pyyaml-source-candidate.json"
SOURCE_LIMIT = 8 * 1024 * 1024
EXPANDED_LIMIT = 32 * 1024 * 1024
MEMBER_LIMIT = 2000
REQUIRED_FILES = frozenset(("LICENSE", "setup.py", "pyproject.toml",
                            "packaging/_pyyaml_pep517.py", "lib/yaml/__init__.py"))


def validate_policy(policy: dict) -> None:
    if (policy.get("schemaVersion") != 1
            or policy.get("status") != "SOURCE_INSPECTION_ONLY_NOT_APPROVED"
            or policy.get("activationAllowed") is not False
            or (policy.get("name"), policy.get("version"), policy.get("filename")) != (
                "pyyaml", "6.0.4", "pyyaml-6.0.4.tar.gz")
            or set(policy.get("sourceFiles", {})) != REQUIRED_FILES
            or any(not re.fullmatch(r"[0-9a-f]{40}", value)
                   for value in policy["sourceFiles"].values())
            or not re.fullmatch(r"[0-9a-f]{40}", policy.get("publisherSourceCommit", ""))
            or type(policy.get("exactBytes")) is not int
            or not 0 < policy["exactBytes"] <= SOURCE_LIMIT
            or not re.fullmatch(r"[0-9a-f]{64}", policy.get("sha256", ""))
            or not re.fullmatch(r"[0-9a-f]{64}", policy.get("heldNativeWheelSha256", ""))
            or not re.fullmatch(r"https://files\.pythonhosted\.org/packages/(?:[a-f0-9]+/)+"
                                r"pyyaml-6\.0\.4\.tar\.gz", policy.get("url", ""))):
        raise ValueError("Unexpected inspection-only source policy")


def select_distribution(policy: dict, held_wheel: dict, release: dict) -> dict:
    validate_policy(policy)
    if ((held_wheel["name"], held_wheel["version"], held_wheel["sha256"]) !=
            (policy["name"], policy["version"], policy["heldNativeWheelSha256"])
            or verify_release(held_wheel, release) != held_wheel["url"]):
        raise ValueError("Held native wheel release identity differs")
    files = release["urls"]
    if not isinstance(files, list) or not 1 <= len(files) <= 256:
        raise ValueError("Release file inventory exceeds inspection budget")
    sources = [item for item in files if item.get("packagetype") == "sdist"]
    if len(sources) != 1:
        raise ValueError("Missing or ambiguous PyYAML source distribution")
    item = sources[0]
    size = item.get("size")
    if (item.get("filename") != policy["filename"] or item.get("url") != policy["url"]
            or item.get("digests", {}).get("sha256") != policy["sha256"]
            or item.get("yanked") is not False
            or type(size) is not int or size != policy["exactBytes"]):
        raise ValueError("PyYAML source publisher identity differs from pin")
    pure_tag_names = []
    for file in files:
        if file.get("packagetype") != "bdist_wheel":
            continue
        name, version, _, tags = parse_wheel_filename(file["filename"])
        if name != policy["name"] or str(version) != policy["version"]:
            raise ValueError("Unexpected wheel identity in release inventory")
        if file.get("yanked") is False and any(
                tag.abi == "none" and tag.platform == "any" for tag in tags):
            pure_tag_names.append(file["filename"])
    if len(pure_tag_names) != len(set(pure_tag_names)):
        raise ValueError("Duplicate pure-tagged release wheel")
    return {"filename": policy["filename"], "url": policy["url"],
            "sha256": policy["sha256"], "bytes": size,
            "releaseFileCount": len(files),
            "publishedPureTagWheelNames": sorted(pure_tag_names),
            "pureTagIsNotNativeFreeProof": True}


def inspect_build_system(raw: bytes, policy: dict, environment: dict) -> dict:
    project = tomllib.loads(raw.decode("utf-8"))
    build = project.get("build-system")
    if build != policy["buildSystem"]:
        raise ValueError("Source build-system declaration differs")
    if any(environment.get(key) != value for key, value in policy["environment"].items()):
        raise ValueError("Unexpected source review environment")
    declared = []
    for text in build["requires"]:
        req = Requirement(text)
        if req.url or req.extras:
            raise ValueError("Unexpected direct or extra build requirement")
        declared.append({"requirement": text, "name": canonicalize_name(req.name),
                         "specifier": str(req.specifier),
                         "active": req.marker is None or req.marker.evaluate(
                             environment={**environment, "extra": ""})})
    return {"backend": build["build-backend"], "backendPath": build["backend-path"],
            "declaredRequirements": declared,
            "activeBuildRequirements": [row["requirement"] for row in declared if row["active"]],
            "dynamicBackendRequirements": "NOT_EVALUATED",
            "buildDependencyClosure": "NOT_RESOLVED_NOT_APPROVED"}


def inspect_source(raw: bytes, distribution: dict, policy: dict, environment: dict) -> dict:
    validate_policy(policy)
    if (distribution.get("filename") != policy["filename"]
            or distribution.get("url") != policy["url"]
            or distribution.get("sha256") != policy["sha256"]
            or len(raw) != policy["exactBytes"] or len(raw) != distribution["bytes"]
            or hashlib.sha256(raw).hexdigest() != policy["sha256"]):
        raise ValueError("Pinned source archive bytes differ")
    with gzip.GzipFile(fileobj=io.BytesIO(raw)) as stream:
        unpacked = stream.read(EXPANDED_LIMIT + 1)
    if len(unpacked) > EXPANDED_LIMIT:
        raise ValueError("Source archive exceeds expanded budget")
    prefix = policy["filename"].removesuffix(".tar.gz")
    required = REQUIRED_FILES | {"PKG-INFO"}
    seen, selected, binaries = set(), {}, []
    regular_count = 0
    with tarfile.open(fileobj=io.BytesIO(unpacked), mode="r:") as archive:
        for member in archive:
            path = member.name.rstrip("/")
            parts = path.split("/")
            if (parts[0] != prefix or any(part in ("", ".", "..") for part in parts)
                    or "\\" in path or ":" in path or path in seen
                    or not (member.isfile() or member.isdir()) or member.issparse()
                    or (len(parts) == 1 and not member.isdir())):
                raise ValueError("Unsafe or duplicate source archive member")
            seen.add(path)
            if len(seen) > MEMBER_LIMIT:
                raise ValueError("Source archive exceeds member budget")
            if member.isdir():
                continue
            regular_count += 1
            if not 0 <= member.size <= EXPANDED_LIMIT:
                raise ValueError("Source member size outside inspection budget")
            stream = archive.extractfile(member)
            if stream is None:
                raise ValueError("Missing source member data")
            relative = "/".join(parts[1:])
            first = stream.read(8)
            if len(first) != min(member.size, 8):
                raise ValueError("Truncated source member")
            kind = native_kind(relative, first)
            if kind:
                binaries.append({"path": relative, "kind": kind, "bytes": member.size})
            if relative in required:
                if not 0 < member.size <= SOURCE_LIMIT:
                    raise ValueError("Required source member size differs")
                data = first + stream.read(member.size + 1 - len(first))
                if len(data) != member.size:
                    raise ValueError("Truncated required source member")
                selected[relative] = data
    if set(selected) != required:
        raise ValueError("Missing required source metadata or file")
    metadata = BytesParser(policy=email_policy.default).parsebytes(selected["PKG-INFO"])
    names = metadata.get_all("Name", [])
    if (metadata.defects or len(names) != 1 or canonicalize_name(names[0]) != policy["name"]
            or metadata.get_all("Version") != [policy["version"]]):
        raise ValueError("Source package identity differs")
    verified_files = []
    for relative, expected in sorted(policy["sourceFiles"].items()):
        data = selected[relative]
        observed = git_blob_sha1(data)
        if observed != expected:
            raise ValueError("Source file differs from reviewed upstream Git blob: " + relative)
        verified_files.append({"path": relative, "gitBlobSha1": observed,
                               "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()})
    license_bytes = selected["LICENSE"]
    if (policy["license"]["expression"] != "MIT"
            or len(license_bytes) != policy["license"]["bytes"]
            or hashlib.sha256(license_bytes).hexdigest() != policy["license"]["sha256"]):
        raise ValueError("Source license bytes differ")
    return {"sourceDistribution": distribution, "publisherSourceCommit": policy["publisherSourceCommit"],
            "verifiedSourceFiles": verified_files, "sourceLicense": policy["license"],
            "regularMemberCount": regular_count, "archiveMemberCount": len(seen),
            "expandedArchiveBytes": len(unpacked), "nativeBinaryCandidates": binaries,
            "buildSystem": inspect_build_system(selected["pyproject.toml"], policy, environment),
            "status": "SOURCE_METADATA_INSPECTED_BUILD_NOT_APPROVED",
            "sourceToWheelBuildProvenance": "NOT_EVALUATED",
            "nativeFreeBuiltWheel": "NOT_EVALUATED",
            "built": False, "installed": False, "executed": False,
            "activationAllowed": False, "licenseApproval": "NOT_EVALUATED",
            "releaseAdmission": "NOT_EVALUATED"}


def bind_current_hold(hold: dict, identity: dict, policy: dict, review_digest: str,
                      closure_digest: str) -> None:
    if (any(hold.get(key) != value for key, value in identity.items())
            or hold.get("status") != "CANDIDATE_ADOPTION_HOLD"
            or hold.get("activationAllowed") is not False
            or hold.get("installed") is not False or hold.get("executed") is not False
            or hold.get("releaseAdmission") != "NOT_EVALUATED"
            or hold.get("policySha256") != review_digest
            or hold.get("closureSha256") != closure_digest
            or hold.get("wheelSha256") != policy["heldNativeWheelSha256"]
            or policy["unresolvedHistoricalSourceAdvisory"] not in
                hold.get("unresolvedSourceAdvisoryIds", [])):
        raise ValueError("Missing current exact native candidate hold")


def main() -> None:
    root = ROOT.resolve()
    sha, run, attempt = (os.environ[key] for key in
                         ("GITHUB_SHA", "GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT"))
    tree = git(root, "rev-parse", "HEAD^{tree}").decode().strip()
    validate_identity(sha, tree, run, attempt)
    if git(root, "rev-parse", "HEAD").decode().strip() != sha:
        raise ValueError("Wrong checkout")
    identity = {"sourceSha": sha, "treeSha": tree, "runId": run, "attempt": attempt}
    files = {name: owned_file(root, name) for name in (POLICY, FROZEN, REVIEW_POLICY)}
    for name, path in files.items():
        if path.read_bytes() != git(root, "show", sha + ":" + name):
            raise ValueError("Source or held-candidate policy differs from Git")
    policy = load_json(files[POLICY])
    validate_policy(policy)
    frozen = load_json(files[FROZEN])
    if frozen.get("status") != "FROZEN_METADATA_ONLY_NOT_APPROVED":
        raise ValueError("Unexpected held dependency policy")
    wheel = [entry for entry in frozen["frozenWheels"] if entry["name"] == policy["name"]]
    if len(wheel) != 1:
        raise ValueError("Missing unique held PyYAML wheel")
    hold_file = owned_file(root, HOLD)
    closure_file = owned_file(root, "artifacts/python-sast-wheel/closure.json")
    bind_current_hold(load_json(hold_file), identity, policy, digest(files[REVIEW_POLICY]),
                      digest(closure_file))
    environment = default_environment()
    distribution = select_distribution(policy, wheel[0],
                                       fetch_release(policy["name"], policy["version"]))
    request = Request(distribution["url"], headers={"User-Agent": "Coglatas-pyyaml-source-review"})
    with build_opener(NoRedirect()).open(request, timeout=30) as response:
        raw = response.read(distribution["bytes"] + 1)
    result = inspect_source(raw, distribution, policy, environment)
    output = root / OUTPUT
    write_receipt(output, {"schemaVersion": 1, **identity, **result,
                           "policySha256": digest(files[POLICY]),
                           "heldCandidatePolicySha256": digest(files[REVIEW_POLICY]),
                           "heldClosurePolicySha256": digest(files[FROZEN]),
                           "heldCandidateReceiptSha256": digest(hold_file),
                           "environment": environment,
                           "pipVersion": pip_version, "packagingVersion": packaging.__version__})
    print("PyYAML source candidate inspected; build and activation NOT_APPROVED")


if __name__ == "__main__":
    main()
