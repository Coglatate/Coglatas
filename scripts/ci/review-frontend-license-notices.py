#!/usr/bin/env python3
"""Inventory two exact public npm archives without extracting or running them.

This is a bounded migration review, not a license clearance or a package update.
"""
from __future__ import annotations

import base64
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import tarfile
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
LOCK = "tools/frontend-inspections/package-lock.json"
LOCK_BLOB = "e9e5469b1c53efa7fa24a8a2a2b1f157fcc66cfe"
LIMIT = 5 * 1024 * 1024
TARGETS = {
    "svg-tags": ("1.0.0",
                 "sha512-ovssysQTa+luh7A5Weu3Rta6FJlFBBbInjOh722LIt6klpU2/HtdUbszju/G4devcvk8PGt7FCLv5wftu3THUA==",
                 "2fe39398bd588089e82b3e6cb707c61e3006ebec"),
    "jschardet": ("3.1.4",
                  "sha512-/kmVISmrwVwtyYU40iQUOp3SUPk2dhNCMsZBQX0R1/jZ8maaXJ/oZIzUOiyOqcgtLnETFKYChbJ5iDC/eWmFHg==",
                  "19e307187ac8b9abc086be686dc81b0f09523ef1"),
}


def git(*args: str) -> bytes:
    return subprocess.check_output(["git", *args], cwd=ROOT)


def sha256(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def blob(raw: bytes) -> str:
    return hashlib.sha1(f"blob {len(raw)}\0".encode("ascii") + raw).hexdigest()


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise ValueError("Unexpected archive redirect")


def fetch(url: str) -> bytes:
    opener = urllib.request.build_opener(NoRedirect)
    with opener.open(url, timeout=30) as response:
        raw = response.read(LIMIT + 1)
    if not raw or len(raw) > LIMIT:
        raise ValueError("Archive outside reviewed size limit")
    return raw


def inspect(raw: bytes, name: str, version: str, integrity: str, source_notice: str) -> dict:
    actual = "sha512-" + base64.b64encode(hashlib.sha512(raw).digest()).decode("ascii")
    if actual != integrity:
        raise ValueError("Locked archive integrity mismatch")
    seen, notices, metadata, expanded = set(), [], None, 0
    # Never extract, import, install or execute package content.
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:gz") as archive:
        for member in archive:
            path = member.name.rstrip("/")
            parts = path.split("/")
            if (parts[0] != "package" or any(part in ("", ".", "..") for part in parts)
                    or "\\" in path or "\0" in path or path in seen
                    or not (member.isfile() or member.isdir())):
                raise ValueError("Unexpected archive member")
            seen.add(path)
            expanded += member.size
            if len(seen) > 2000 or expanded > 25 * 1024 * 1024:
                raise ValueError("Archive outside reviewed member limits")
            if not member.isfile():
                continue
            is_metadata = path == "package/package.json"
            basename = parts[-1].upper()
            is_notice = basename.split(".", 1)[0] in {"LICENSE", "LICENCE", "COPYING", "NOTICE", "AUTHORS", "COPYRIGHT"}
            if not (is_metadata or is_notice):
                continue
            if member.size > 1024 * 1024:
                raise ValueError("Notice or metadata outside reviewed size limit")
            stream = archive.extractfile(member)
            if stream is None:
                raise ValueError("Missing regular file")
            content = stream.read()
            if len(content) != member.size:
                raise ValueError("Truncated archive member")
            if is_metadata:
                metadata = json.loads(content)
            else:
                notices.append({"path": path, "bytes": len(content), "sha256": sha256(content),
                                "matchesReviewedSourceBlob": blob(content) == source_notice})
    if not isinstance(metadata, dict) or metadata.get("name") != name or metadata.get("version") != version:
        raise ValueError("Package identity mismatch")
    if not notices:
        raise ValueError("No recognized notice; manual review required")
    return {"name": name, "version": version, "archiveIntegrity": actual,
            "archiveSha256": sha256(raw), "archiveBytes": len(raw),
            "packageLicense": metadata.get("license"), "legacyLicenses": metadata.get("licenses"),
            "sourceNoticeBlobSha1": source_notice,
            "sourceNoticeMatched": any(n["matchesReviewedSourceBlob"] for n in notices),
            "notices": sorted(notices, key=lambda n: n["path"]),
            "licenseApproval": "NOT_EVALUATED"}


def reviewed_packages(raw: bytes, committed: bytes) -> dict:
    """Require the exact reviewed lock, including its committed byte identity."""
    if raw != committed or blob(raw) != LOCK_BLOB:
        raise ValueError("Lock differs from reviewed revision")
    return json.loads(raw)["packages"]


def main() -> None:
    sha = os.environ["GITHUB_SHA"]
    if git("rev-parse", "HEAD").decode().strip() != sha:
        raise ValueError("Wrong source revision")
    raw = (ROOT / LOCK).read_bytes()
    packages = reviewed_packages(raw, git("show", sha + ":" + LOCK))
    reports = []
    for name, (version, integrity, notice) in TARGETS.items():
        path = "node_modules/" + name
        entry = packages[path]
        url = f"https://registry.npmjs.org/{name}/-/{name}-{version}.tgz"
        if (entry.get("version"), entry.get("integrity"), entry.get("resolved"), entry.get("dev")) != (version, integrity, url, True):
            raise ValueError("Unexpected locked package")
        report = inspect(fetch(url), name, version, integrity, notice)
        report["lockLicense"] = entry.get("license")
        report["dependencyParents"] = sorted([
            {"path": key, "version": val.get("version"), "requested": val["dependencies"][name]}
            for key, val in packages.items() if name in val.get("dependencies", {})
        ], key=lambda row: row["path"])
        reports.append(report)
    output = ROOT / "artifacts/frontend-license-notices/receipt.json"
    output.parent.mkdir(parents=True, exist_ok=True)
    receipt = {"schemaVersion": 1, "status": "NOTICE_INVENTORY_COMPLETE_REVIEW_PENDING",
               "sourceSha": sha, "treeSha": git("rev-parse", "HEAD^{tree}").decode().strip(),
               "runId": os.environ["GITHUB_RUN_ID"], "attempt": os.environ["GITHUB_RUN_ATTEMPT"],
               "lockPath": LOCK, "lockBlobSha1": LOCK_BLOB, "lockSha256": sha256(raw),
               "packages": reports, "installed": False, "executed": False,
               "licenseApproval": "NOT_EVALUATED", "releaseAdmission": "NOT_EVALUATED"}
    with output.open("x", encoding="utf-8") as handle:
        json.dump(receipt, handle, indent=2, sort_keys=True)
        handle.write("\n")
    print("Exact public archive notice inventory complete; license review pending")


if __name__ == "__main__":
    main()
