#!/usr/bin/env python3
"""Inventory notice bytes, native members and advisory metadata without execution.

Only public upstream distribution metadata and package coordinates are handled.
No repository source is transmitted, and no candidate package is installed.
A successful inventory never constitutes license, security or release approval.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
from email import policy as email_policy
from email.parser import BytesParser
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import re
import tarfile
import zipfile
from urllib.parse import urlsplit
from urllib.request import Request, build_opener

from pip._vendor.packaging.tags import sys_tags

from inspect_native_libyaml import ELF_LIMIT, inspect_elf_metadata
from inspect_python_sast_wheel import git_blob_sha1, validate_archive_names
from inventory_changed_csharp_coverage import git
from inventory_python_sast_closure import (
    NoRedirect, fetch_release, inspect_wheel, require_frozen_record, validate_frozen,
    verify_release,
)
from verify_native_coverage_evidence import digest, load_json, owned_file, validate_identity

ROOT = Path(__file__).resolve().parents[2]
POLICY = "governance/python-sast-review-candidate.json"
FROZEN = "governance/python-sast-closure-candidate.json"
CLOSURE = "artifacts/python-sast-wheel/closure.json"
REVIEW = "artifacts/python-sast-wheel/component-review.json"
OSV = "https://api.osv.dev/v1/querybatch"
LIMIT = 1024 * 1024
NATIVE_SUFFIX = re.compile(r"(?i)(?:\.so(?:\.\d+)*|\.pyd|\.dll|\.dylib|\.a|\.lib|\.exe|\.o)$")


def check_notices(actual: list, expected: list) -> None:
    if not expected or not isinstance(actual, list) or actual != expected:
        raise ValueError("Frozen bundled notice inventory differs")


def native_kind(name: str, prefix: bytes) -> str | None:
    if prefix.startswith(b"\x7fELF"):
        return "ELF"
    if prefix.startswith(b"MZ"):
        return "PE_CANDIDATE"
    if prefix[:4] in (b"\xfe\xed\xfa\xce", b"\xce\xfa\xed\xfe",
                      b"\xfe\xed\xfa\xcf", b"\xcf\xfa\xed\xfe"):
        return "MACH_O"
    if prefix.startswith(b"!<arch>\n"):
        return "STATIC_ARCHIVE"
    if NATIVE_SUFFIX.search(name):
        return "NATIVE_SUFFIX_REVIEW"
    return None


def archive_inventory(path: Path) -> dict:
    native = []
    python_members = 0
    with zipfile.ZipFile(path) as archive:
        validate_archive_names(archive)
        members = [info for info in archive.infolist() if not info.is_dir()]
        for info in members:
            with archive.open(info) as handle:
                prefix = handle.read(8)
                kind = native_kind(info.filename, prefix)
                if kind:
                    hasher = hashlib.sha256(prefix)
                    for chunk in iter(lambda: handle.read(65536), b""):
                        hasher.update(chunk)
                    native.append({"path": info.filename, "bytes": info.file_size,
                                   "sha256": hasher.hexdigest(), "kind": kind})
            python_members += info.filename.endswith(".py")
    return {"archiveFileCount": len(members), "pythonSourceFileCount": python_members,
            "nativeMembers": sorted(native, key=lambda entry: entry["path"]),
            "nativeComponentReview": "PENDING" if native else "NO_NATIVE_MEMBER_IDENTIFIED",
            "noticeTermsReview": "PENDING", "wholeWheelLicenseApproval": "NOT_EVALUATED"}


def advisory_queries(frozen: dict) -> list[dict]:
    return [{"package": {"ecosystem": "PyPI", "name": name},
             "version": entry["version"]} for name, entry in sorted(frozen.items())]


def parse_advisories(payload: dict, queries: list[dict]) -> dict:
    if not isinstance(payload, dict) or set(payload) != {"results"}:
        raise ValueError("Unexpected OSV response shape")
    results = payload["results"]
    if not isinstance(results, list) or len(results) != len(queries):
        raise ValueError("OSV response count differs from queries")
    counts = []
    combined = set()
    for result, query in zip(results, queries):
        if not isinstance(result, dict) or set(result) - {"vulns", "next_page_token"}:
            raise ValueError("Unexpected OSV result shape")
        # Never treat a truncated response as a complete observation.
        if "next_page_token" in result and result["next_page_token"] != "":
            raise ValueError("Incomplete or invalid paginated OSV result; manual review required")
        records = result.get("vulns", [])
        if not isinstance(records, list):
            raise ValueError("Invalid OSV advisory list")
        identities = set()
        for record in records:
            if (not isinstance(record, dict) or not isinstance(record.get("id"), str)
                    or not re.fullmatch(r"[A-Za-z0-9_.:-]{1,160}", record["id"])
                    or not isinstance(record.get("modified"), str) or not record["modified"]):
                raise ValueError("Invalid OSV advisory identity")
            if record["id"] in identities:
                raise ValueError("Duplicate OSV advisory identity in package result")
            identities.add(record["id"])
        combined.update(identities)
        coordinate = ({"commit": query["commit"]} if "commit" in query else
                      {"name": query["package"]["name"], "version": query["version"]})
        counts.append({**coordinate, "matchedAdvisoryCount": len(identities)})
    return {"queriedPackageCount": len(queries), "packages": counts,
            "distinctMatchedAdvisoryCount": len(combined),
            "status": "PACKAGE_ADVISORY_METADATA_OBSERVED",
            "dependencyVulnerabilityReview": "PENDING",
            "releaseAdmission": "NOT_EVALUATED"}


def fetch_advisory_response(queries: list) -> tuple[dict, dict]:
    body = json.dumps({"queries": queries}, sort_keys=True).encode("utf-8")
    request = Request(OSV, data=body, method="POST",
                      headers={"Content-Type": "application/json", "Accept": "application/json",
                               "User-Agent": "Coglatas-public-wheel-advisory-qualification"})
    with build_opener(NoRedirect()).open(request, timeout=30) as response:
        raw = response.read(LIMIT + 1)
    if len(raw) > LIMIT:
        raise ValueError("OSV response exceeds inspection budget")
    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError("Duplicate OSV JSON key")
            result[key] = value
        return result
    return json.loads(raw, object_pairs_hook=unique), {
        "service": OSV, "observedAtUtc": datetime.now(timezone.utc).isoformat(),
        "requestSha256": hashlib.sha256(body).hexdigest(),
        "responseSha256": hashlib.sha256(raw).hexdigest()}


def observe_advisories(frozen: dict) -> dict:
    queries = advisory_queries(frozen)
    payload, transport = fetch_advisory_response(queries)
    return {**parse_advisories(payload, queries), **transport}


SOURCE_LIMIT = 8 * 1024 * 1024
SOURCE_EXPANDED_LIMIT = 32 * 1024 * 1024
SOURCE_MEMBER_LIMIT = 2000
STEVEDORE_VERSION = "5.10.0"


def select_stevedore_source(entry: dict, release: dict) -> dict:
    """Observe one source archive from the exact release containing the frozen wheel."""
    if (entry.get("name"), entry.get("version")) != ("stevedore", STEVEDORE_VERSION):
        raise ValueError("Unexpected stevedore candidate identity")
    if verify_release(entry, release) != entry["url"]:
        raise ValueError("Frozen stevedore wheel URL differs")
    filename = "stevedore-" + STEVEDORE_VERSION + ".tar.gz"
    sources = [item for item in release["urls"] if item.get("packagetype") == "sdist"]
    if len(sources) != 1:
        raise ValueError("Missing or ambiguous stevedore source archive")
    source = sources[0]
    url = urlsplit(source["url"])
    sha256 = source.get("digests", {}).get("sha256")
    size = source.get("size")
    if (source.get("filename") != filename or source.get("yanked") is not False
            or type(size) is not int or not 0 < size <= SOURCE_LIMIT
            or not isinstance(sha256, str) or not re.fullmatch(r"[0-9a-f]{64}", sha256)
            or url.scheme != "https" or url.netloc != "files.pythonhosted.org"
            or url.query or url.fragment
            or not re.fullmatch(r"/packages/(?:[a-f0-9]+/)+" + re.escape(filename), url.path)):
        raise ValueError("Unexpected stevedore source archive metadata")
    return {"filename": filename, "url": source["url"], "bytes": size,
            "sha256": sha256, "identityStatus": "PUBLISHER_METADATA_OBSERVED_NOT_FROZEN"}


def inspect_stevedore_source(raw: bytes, source: dict, wheel_notices: list) -> dict:
    """Compare source notice bytes without extracting or building the archive."""
    if (len(raw) != source["bytes"] or len(raw) > SOURCE_LIMIT
            or hashlib.sha256(raw).hexdigest() != source["sha256"]):
        raise ValueError("Stevedore source archive bytes differ")
    with gzip.GzipFile(fileobj=io.BytesIO(raw)) as stream:
        unpacked = stream.read(SOURCE_EXPANDED_LIMIT + 1)
    if len(unpacked) > SOURCE_EXPANDED_LIMIT:
        raise ValueError("Stevedore source archive exceeds expanded budget")
    prefix = "stevedore-" + STEVEDORE_VERSION
    names = ("AUTHORS", "LICENSE")
    required = {prefix + "/" + name for name in (*names, "PKG-INFO")}
    seen, contents = set(), {}
    with tarfile.open(fileobj=io.BytesIO(unpacked), mode="r:") as archive:
        for member in archive:
            path = member.name.rstrip("/")
            parts = path.split("/")
            if (parts[0] != prefix or any(part in ("", ".", "..") for part in parts)
                    or "\\" in path or ":" in path or path in seen
                    or not (member.isfile() or member.isdir())
                    or (len(parts) == 1 and not member.isdir())):
                raise ValueError("Unexpected stevedore source archive member")
            seen.add(path)
            if len(seen) > SOURCE_MEMBER_LIMIT:
                raise ValueError("Stevedore source archive exceeds member budget")
            if path not in required:
                continue
            if not member.isfile() or not 0 < member.size <= LIMIT:
                raise ValueError("Invalid stevedore source notice or metadata")
            stream = archive.extractfile(member)
            if stream is None:
                raise ValueError("Missing stevedore source member bytes")
            contents[path] = stream.read(LIMIT + 1)
            if len(contents[path]) != member.size:
                raise ValueError("Truncated stevedore source member")
    if set(contents) != required:
        raise ValueError("Missing stevedore source notice or metadata")
    metadata = BytesParser(policy=email_policy.default).parsebytes(contents[prefix + "/PKG-INFO"])
    if (metadata.defects or metadata.get_all("Name") != ["stevedore"]
            or metadata.get_all("Version") != [STEVEDORE_VERSION]):
        raise ValueError("Stevedore source metadata identity differs")
    wheel_prefix = prefix + ".dist-info/licenses/"
    expected = {entry["path"]: entry for entry in wheel_notices}
    if len(wheel_notices) != 2 or set(expected) != {wheel_prefix + name for name in names}:
        raise ValueError("Unexpected frozen stevedore notice set")
    observations = []
    for name in names:
        path = prefix + "/" + name
        data = contents[path]
        digest_value = hashlib.sha256(data).hexdigest()
        wheel = expected[wheel_prefix + name]
        observations.append({"sourcePath": path, "bytes": len(data), "sha256": digest_value,
                             "wheelNoticePath": wheel["path"], "wheelNoticeSha256": wheel["sha256"],
                             "matchesFrozenWheelNotice": len(data) == wheel["bytes"]
                             and digest_value == wheel["sha256"]})
    return {"sourceDistribution": source, "notices": observations,
            "matchedNoticeCount": sum(row["matchesFrozenWheelNotice"] for row in observations),
            "sourceArchiveMemberCount": len(seen),
            "status": "SOURCE_NOTICE_COMPARISON_COMPLETE_REVIEW_PENDING",
            "sourceBuildProvenance": "NOT_EVALUATED"}


def bind_stevedore_source(source: dict, expected: dict) -> dict:
    fields = ("filename", "url", "bytes", "sha256")
    if set(expected) != set(fields) or any(source.get(key) != expected[key] for key in fields):
        raise ValueError("Stevedore source distribution differs from frozen identity")
    return {**source, "identityStatus": "EXACT_FROZEN_SOURCE_REPLAY"}


def observe_stevedore_source(entry: dict, wheel_notices: list, expected: dict) -> dict:
    source = bind_stevedore_source(
        select_stevedore_source(entry, fetch_release(entry["name"], entry["version"])), expected)
    request = Request(source["url"], headers={"User-Agent": "Coglatas-source-notice-review"})
    with build_opener(NoRedirect()).open(request, timeout=30) as response:
        raw = response.read(source["bytes"] + 1)
    return {**inspect_stevedore_source(raw, source, wheel_notices),
            "observedAtUtc": datetime.now(timezone.utc).isoformat(),
            "wheelSha256": entry["sha256"]}


def observe_native_libyaml(path: Path, package: dict, candidate: dict) -> dict:
    """Bind static ELF observations to a previously frozen wheel and member."""
    if (candidate.get("name") != "libyaml" or candidate.get("candidateVersion") != "0.2.6"
            or candidate.get("candidateCommit") != "fc96aa689026e314f2177e69a2903ef045aec571"
            or candidate.get("binaryProvenance") != "NOT_EVALUATED"
            or package.get("name") != "pyyaml"
            or package.get("version") != candidate.get("pyyamlVersion")
            or package.get("wheelSha256") != candidate.get("wheelSha256")
            or package.get("nativeMembers") != [candidate["nativeMember"]]
            or path.is_symlink() or not path.is_file()
            or digest(path) != candidate["wheelSha256"]):
        raise ValueError("Native review candidate identity differs")
    member = candidate["nativeMember"]
    if type(member["bytes"]) is not int or not 0 < member["bytes"] <= ELF_LIMIT:
        raise ValueError("Unexpected native member size")
    with zipfile.ZipFile(path) as archive:
        validate_archive_names(archive)
        info = archive.getinfo(member["path"])
        if info.file_size != member["bytes"]:
            raise ValueError("Native member size differs")
        with archive.open(info) as stream:
            raw = stream.read(member["bytes"] + 1)
        if len(raw) != member["bytes"] or hashlib.sha256(raw).hexdigest() != member["sha256"]:
            raise ValueError("Native member digest differs")
    return {"candidate": candidate, "nativeMember": member,
            "staticElf": inspect_elf_metadata(raw),
            "status": "NATIVE_METADATA_OBSERVED_PROVENANCE_PENDING",
            "noticeReconciliation": "PENDING", "actualLinkedVersion": "NOT_EVALUATED"}


LIBYAML_NOTICE_URL = (
    "https://raw.githubusercontent.com/yaml/libyaml/"
    "fc96aa689026e314f2177e69a2903ef045aec571/License"
)
LIBYAML_NOTICE_LIMIT = 16 * 1024


def inspect_libyaml_notice(path: Path, candidate: dict, notice: bytes) -> dict:
    """Search the frozen wheel in memory for the exact separate upstream notice."""
    if (type(candidate["noticeBytes"]) is not int
            or not 0 < candidate["noticeBytes"] <= LIBYAML_NOTICE_LIMIT
            or len(notice) != candidate["noticeBytes"]
            or hashlib.sha256(notice).hexdigest() != candidate["noticeSha256"]
            or git_blob_sha1(notice) != candidate["noticeGitBlobSha1"]):
        raise ValueError("Native source notice identity differs")
    if (path.is_symlink() or not path.is_file()
            or not 0 < path.stat().st_size <= ELF_LIMIT
            or digest(path) != candidate["wheelSha256"]):
        raise ValueError("Native notice wheel identity differs")
    # A line-ending-only variation is recorded separately; no partial or
    # whitespace-stripped text is accepted as an exact complete notice.
    crlf = notice.replace(b"\n", b"\r\n") if b"\r" not in notice else notice
    matches = []
    count = 0
    expanded = 0
    with zipfile.ZipFile(path) as archive:
        validate_archive_names(archive)
        for info in archive.infolist():
            if info.is_dir():
                continue
            with archive.open(info) as stream:
                data = stream.read(info.file_size + 1)
            if len(data) != info.file_size:
                raise ValueError("Native notice member size differs")
            count += 1
            expanded += len(data)
            match = None
            if data == notice:
                match = "EXACT_COMPLETE_MEMBER"
            elif notice in data:
                match = "EXACT_EMBEDDED_BYTES"
            elif crlf != notice and crlf in data:
                match = "CRLF_VARIATION"
            if match is not None:
                matches.append({"path": info.filename, "match": match,
                                "bytes": len(data),
                                "sha256": hashlib.sha256(data).hexdigest()})
    return {"sourceNoticeSha256": candidate["noticeSha256"],
            "sourceNoticeGitBlobSha1": candidate["noticeGitBlobSha1"],
            "sourceNoticeBytes": len(notice), "wheelSha256": candidate["wheelSha256"],
            "inspectedRegularMemberCount": count, "inspectedExpandedBytes": expanded,
            "matches": sorted(matches, key=lambda entry: entry["path"]),
            "exactMatchCount": sum(row["match"].startswith("EXACT_") for row in matches),
            "lineEndingVariationCount": sum(row["match"] == "CRLF_VARIATION" for row in matches),
            "status": "NATIVE_NOTICE_BYTES_COMPARED_REVIEW_PENDING",
            "noticeReconciliation": "PENDING", "licenseApproval": "NOT_EVALUATED"}


def observe_libyaml_notice(path: Path, candidate: dict) -> dict:
    if (candidate.get("name") != "libyaml"
            or candidate.get("candidateCommit") != "fc96aa689026e314f2177e69a2903ef045aec571"
            or candidate.get("noticeSourceUrl") != LIBYAML_NOTICE_URL
            or candidate.get("noticeBytes") != 1101
            or candidate.get("noticeSha256") != "c40112449f254b9753045925248313e9270efa36d226b22d82d4cc6c43c57f29"
            or candidate.get("noticeGitBlobSha1") != "3d82c281ee8ceb45368153139f5935bd8d39c816"):
        raise ValueError("Unexpected upstream libyaml notice pin")
    request = Request(LIBYAML_NOTICE_URL, headers={"User-Agent": "Coglatas-native-notice-review"})
    with build_opener(NoRedirect()).open(request, timeout=30) as response:
        notice = response.read(candidate["noticeBytes"] + 1)
    return {**inspect_libyaml_notice(path, candidate, notice),
            "sourceNoticeUrl": LIBYAML_NOTICE_URL,
            "observedAtUtc": datetime.now(timezone.utc).isoformat()}


def source_advisory_identities(payload: dict) -> list:
    """Called only after complete querybatch response validation."""
    records = payload["results"][0].get("vulns", [])
    if len(records) > 128:
        raise ValueError("Native source advisory identities exceed inspection budget")
    rows = []
    for record in records:
        modified = record["modified"]
        if (len(modified) > 64 or not re.fullmatch(
                r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})",
                modified)):
            raise ValueError("Unexpected native source advisory timestamp")
        date = datetime.fromisoformat(modified.replace("Z", "+00:00"))
        if date.tzinfo is None:
            raise ValueError("Missing native source advisory timezone")
        rows.append({"id": record["id"], "modified": modified})
    return sorted(rows, key=lambda row: row["id"])


def observe_libyaml_source_advisories(candidate: dict) -> dict:
    """Query the proposed upstream revision, not an inferred binary version."""
    commit = candidate["candidateCommit"]
    if (candidate.get("name"), candidate.get("candidateVersion"), commit) != (
            "libyaml", "0.2.6", "fc96aa689026e314f2177e69a2903ef045aec571"):
        raise ValueError("Unexpected public libyaml source coordinate")
    queries = [{"commit": commit}]
    payload, transport = fetch_advisory_response(queries)
    result = parse_advisories(payload, queries)
    identities = source_advisory_identities(payload)
    if len(identities) != result["distinctMatchedAdvisoryCount"]:
        raise ValueError("Native source advisory identity count differs")
    return {**transport, "sourceCommit": commit,
            "matchedSourceAdvisories": identities,
            "sourceAdvisoryDisposition": (
                "MATCHED_SOURCE_ADVISORIES_REVIEW_REQUIRED" if identities
                else "NO_MATCH_OBSERVED_REVIEW_PENDING"),
            "queriedSourceCommitCount": result["queriedPackageCount"],
            "distinctMatchedAdvisoryCount": result["distinctMatchedAdvisoryCount"],
            "status": "CANDIDATE_SOURCE_COMMIT_ADVISORY_METADATA_OBSERVED",
            "binaryVersionAdvisoryReview": "NOT_EVALUATED",
            "releaseAdmission": "NOT_EVALUATED"}


def native_candidate_hold(policy: dict, native: dict, advisory: dict, notice: dict) -> dict:
    """Diagnostic-only disposition for the exact unapproved native candidate.

    A successful collection job cannot grant permission to install or activate.
    Retain unresolved historical matches even if a later query returns none.
    """
    candidate = policy["nativeLibyamlCandidate"]
    historical = policy["unresolvedNativeSourceAdvisories"]
    commit = candidate["candidateCommit"]
    if (native.get("candidate") != candidate
            or native.get("nativeMember") != candidate["nativeMember"]
            or native.get("status") != "NATIVE_METADATA_OBSERVED_PROVENANCE_PENDING"
            or native.get("actualLinkedVersion") != "NOT_EVALUATED"
            or advisory.get("sourceCommit") != commit
            or advisory.get("status") != "CANDIDATE_SOURCE_COMMIT_ADVISORY_METADATA_OBSERVED"
            or advisory.get("binaryVersionAdvisoryReview") != "NOT_EVALUATED"
            or notice.get("wheelSha256") != candidate["wheelSha256"]
            or notice.get("sourceNoticeSha256") != candidate["noticeSha256"]
            or notice.get("status") != "NATIVE_NOTICE_BYTES_COMPARED_REVIEW_PENDING"
            or notice.get("noticeReconciliation") != "PENDING"):
        raise ValueError("Native candidate review identity or state differs")
    if not isinstance(historical, list) or not 1 <= len(historical) <= 128:
        raise ValueError("Missing historical native advisory hold")
    past = set()
    for item in historical:
        if (item.get("sourceCommit") != commit or item.get("disposition") != "UNRESOLVED"
                or not isinstance(item.get("id"), str)
                or not re.fullmatch(r"[A-Za-z0-9_.:-]{1,160}", item["id"])
                or item["id"] in past
                or type(item.get("artifactId")) is not int or item["artifactId"] <= 0
                or any(not re.fullmatch(r"[0-9a-f]{64}", item.get(key, ""))
                       for key in ("archiveSha256", "advisoryReceiptSha256"))):
            raise ValueError("Invalid historical native advisory hold")
        past.add(item["id"])
    current = source_advisory_identities({"results": [
        {"vulns": advisory["matchedSourceAdvisories"]}]})
    current_ids = {item["id"] for item in current}
    if (len(current_ids) != len(current)
            or any(not re.fullmatch(r"[A-Za-z0-9_.:-]{1,160}", value) for value in current_ids)
            or type(advisory.get("distinctMatchedAdvisoryCount")) is not int
            or advisory["distinctMatchedAdvisoryCount"] != len(current_ids)):
        raise ValueError("Native source advisory identities differ")
    exact, crlf = notice["exactMatchCount"], notice["lineEndingVariationCount"]
    if (type(exact) is not int or type(crlf) is not int or min(exact, crlf) < 0
            or not isinstance(notice.get("matches"), list)
            or len(notice["matches"]) != exact + crlf):
        raise ValueError("Native notice observation counts differ")
    blockers = ["NATIVE_SOURCE_ADVISORY_DISPOSITION_REQUIRED",
                "NATIVE_BINARY_PROVENANCE_UNRESOLVED",
                "NATIVE_NOTICE_TERMS_REVIEW_REQUIRED",
                "PLUGIN_LICENSE_AND_ATTESTATION_REVIEW_PENDING",
                "OWNER_ACTIVATION_APPROVAL_PENDING"]
    if exact == 0 and crlf == 0:
        blockers.append("EXACT_NATIVE_NOTICE_NOT_FOUND")
    return {"status": "CANDIDATE_ADOPTION_HOLD",
            "activationAllowed": False,
            "wheelSha256": candidate["wheelSha256"],
            "sourceCommit": commit,
            "historicalUnresolvedSourceAdvisoryIds": sorted(past),
            "currentObservedSourceAdvisoryIds": sorted(current_ids),
            "unresolvedSourceAdvisoryIds": sorted(past | current_ids),
            "exactNativeNoticeMatches": exact,
            "nativeNoticeLineEndingVariations": crlf,
            "blockers": sorted(blockers),
            "binaryVersionAdvisoryReview": "NOT_EVALUATED",
            "licenseApproval": "NOT_EVALUATED",
            "releaseAdmission": "NOT_EVALUATED"}


def write_receipt(path: Path, data: dict) -> None:
    with path.open("x", encoding="utf-8") as handle:
        json.dump(data, handle, indent=2, sort_keys=True)
        handle.write("\n")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--wheel-dir", required=True, type=Path)
    parser.add_argument("--review-stevedore-source", action="store_true")
    parser.add_argument("--review-libyaml-source", action="store_true")
    args = parser.parse_args()
    root = ROOT.resolve()
    sha, run, attempt = (os.environ[key] for key in ("GITHUB_SHA", "GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT"))
    tree = git(root, "rev-parse", "HEAD^{tree}").decode().strip()
    validate_identity(sha, tree, run, attempt)
    if git(root, "rev-parse", "HEAD").decode().strip() != sha:
        raise ValueError("Wrong checkout")
    identity = {"sourceSha": sha, "treeSha": tree, "runId": run, "attempt": attempt}
    policy_file, frozen_file = (owned_file(root, name) for name in (POLICY, FROZEN))
    for relative, path in ((POLICY, policy_file), (FROZEN, frozen_file)):
        if path.read_bytes() != git(root, "show", sha + ":" + relative):
            raise ValueError("Candidate review policy differs from Git")
    policy, frozen_policy = load_json(policy_file), load_json(frozen_file)
    if (policy.get("schemaVersion") != 1 or policy.get("status") != "REVIEW_EVIDENCE_ONLY_NOT_APPROVED"
            or policy["advisoryService"]["url"] != OSV
            or policy["advisoryService"]["ecosystem"] != "PyPI"
            or policy["advisoryService"]["responseLimitBytes"] != LIMIT
            or frozen_policy["status"] != "FROZEN_METADATA_ONLY_NOT_APPROVED"):
        raise ValueError("Unexpected inspection-only review policy")
    closure_file = owned_file(root, CLOSURE)
    closure = load_json(closure_file)
    if (closure.get("schemaVersion") != 1 or any(closure.get(k) != v for k, v in identity.items())
            or closure.get("status") != "CANDIDATE_WHEEL_CLOSURE_INSPECTED"
            or closure.get("acquisitionMode") != "EXACT_FROZEN_WHEEL_REPLAY"
            or closure.get("policySha256") != digest(frozen_file)
            or closure.get("installed") is not False or closure.get("executed") is not False
            or closure.get("licenseApproval") != "NOT_EVALUATED"
            or closure.get("releaseAdmission") != "NOT_EVALUATED"):
        raise ValueError("Missing current-run frozen wheel closure")
    supported = set(sys_tags())
    frozen = validate_frozen(frozen_policy, supported)
    records = {record["name"]: record for record in closure["wheels"]}
    if (set(records) != set(frozen) or len(closure["wheels"]) != len(frozen)
            or set(policy["observedNotices"]) != set(frozen)):
        raise ValueError("Frozen review wheel set differs")
    folder = args.wheel_dir.resolve(strict=True)
    folder.relative_to(Path(os.environ["RUNNER_TEMP"]).resolve())
    if args.wheel_dir.is_symlink() or not folder.is_dir():
        raise ValueError("Invalid candidate wheel directory")
    if {path.name for path in folder.iterdir()} != {entry["filename"] for entry in frozen.values()}:
        raise ValueError("Unexpected wheel directory contents")
    packages = []
    for name, entry in sorted(frozen.items()):
        path = folder / entry["filename"]
        record = inspect_wheel(path, supported, closure["environment"]["python_full_version"])
        require_frozen_record(record, frozen)
        # Reconcile all metadata from the previous step before the new audit.
        if {**record, "url": entry["url"]} != records[name]:
            raise ValueError("Current wheel inventory differs from closure receipt")
        notices = record["licenseEvidence"]["notices"]
        check_notices(notices, policy["observedNotices"][name])
        packages.append({"name": name, "version": entry["version"],
                         "wheelSha256": entry["sha256"], "notices": notices,
                         **archive_inventory(path)})
    common = {"schemaVersion": 1, **identity, "policySha256": digest(policy_file),
              "closureSha256": digest(closure_file), "installed": False, "executed": False,
              "licenseApproval": "NOT_EVALUATED", "productSastStatus": "NOT_EVALUATED",
              "releaseAdmission": "NOT_EVALUATED"}
    output = root / REVIEW
    output.parent.mkdir(parents=True, exist_ok=True)
    write_receipt(output, {**common, "status": "WHEEL_COMPONENT_EVIDENCE_COMPLETE",
                           "packages": packages, "noticeCount": sum(len(p["notices"]) for p in packages),
                           "nativeMemberCount": sum(len(p["nativeMembers"]) for p in packages)})
    # Preserve the local receipt if the external advisory service is unavailable.
    observation = observe_advisories(frozen)
    write_receipt(output.with_name("dependency-advisories.json"),
                  {**common, **observation, "componentReviewSha256": digest(output)})
    if args.review_stevedore_source:
        source_review = observe_stevedore_source(
            frozen["stevedore"], policy["observedNotices"]["stevedore"],
            policy["stevedoreSourceDistribution"])
        write_receipt(output.with_name("stevedore-source-notices.json"),
                      {**common, **source_review, "componentReviewSha256": digest(output)})
    if args.review_libyaml_source:
        candidate = policy["nativeLibyamlCandidate"]
        package = next(p for p in packages if p["name"] == "pyyaml")
        native_review = observe_native_libyaml(
            folder / frozen["pyyaml"]["filename"], package, candidate)
        native_output = output.with_name("libyaml-native-review.json")
        write_receipt(native_output, {**common, **native_review,
                                     "componentReviewSha256": digest(output)})
        advisory_review = observe_libyaml_source_advisories(candidate)
        advisory_output = output.with_name("libyaml-source-advisories.json")
        write_receipt(advisory_output, {**common, **advisory_review,
                                       "nativeReviewSha256": digest(native_output)})
        notice_review = observe_libyaml_notice(folder / frozen["pyyaml"]["filename"], candidate)
        notice_output = output.with_name("libyaml-notice-review.json")
        write_receipt(notice_output, {**common, **notice_review,
                                     "nativeReviewSha256": digest(native_output)})
        hold = native_candidate_hold(policy, native_review, advisory_review, notice_review)
        write_receipt(output.with_name("native-candidate-hold.json"),
                      {**common, **hold,
                       "nativeReviewSha256": digest(native_output),
                       "sourceAdvisoryReviewSha256": digest(advisory_output),
                       "noticeReviewSha256": digest(notice_output)})
    print("Frozen wheel component and advisory evidence inspected; approval NOT_EVALUATED")


if __name__ == "__main__":
    main()
