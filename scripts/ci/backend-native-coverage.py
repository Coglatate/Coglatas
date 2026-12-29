"""Bind optional hosted OpenCover reports to the shared backend trial build."""

import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess

ROOT = Path(__file__).resolve().parents[2]
LANES = ("control", "provider", "architecture", "remaining")
REPORT = "coverage.opencover.xml"
PROVENANCE = "provenance.json"

spec = importlib.util.spec_from_file_location(
    "native_coverage", Path(__file__).with_name("verify-sonar-dotnet-coverage.py")
)
native_coverage = importlib.util.module_from_spec(spec)
spec.loader.exec_module(native_coverage)


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def capture(source, output, archive, identity, lane, root):
    if lane not in LANES:
        raise ValueError("Unknown native coverage lane")
    report, _ = native_coverage.select_collector_report(source)
    native_coverage.verify_report(report, root)
    output.mkdir()
    shutil.copyfile(report, output / REPORT)
    record = {**identity, "lane": lane, "buildSha256": digest(archive),
              "checkoutRoot": str(root), "reportSha256": digest(report)}
    (output / PROVENANCE).write_text(json.dumps(record, sort_keys=True) + "\n", encoding="utf-8")


def compare(folder, identity, root, tracked):
    reports = []
    build = None
    for lane in LANES:
        artifact = folder / f'native-backend-coverage-{lane}-attempt-{identity["attempt"]}'
        record = json.loads((artifact / PROVENANCE).read_text(encoding="utf-8"))
        if any(record.get(key) != value for key, value in {**identity, "lane": lane}.items()):
            raise ValueError(f"Stale or mismatched provenance for {lane}")
        report = artifact / REPORT
        if digest(report) != record["reportSha256"]:
            raise ValueError(f"Native report digest differs for {lane}")
        shared = (record["buildSha256"], record["checkoutRoot"])
        if build is None:
            build = shared
        elif shared != build:
            raise ValueError(f"Shared build or checkout differs for {lane}")
        reports.append(report)
    return native_coverage.compare_coverage_shards(
        reports[0], reports[1:], root, tracked, report_root=build[1], include_visit_counts=True,
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    producer = commands.add_parser("capture")
    producer.add_argument("source", type=Path)
    producer.add_argument("output", type=Path)
    consumer = commands.add_parser("compare")
    consumer.add_argument("folder", type=Path)
    args = parser.parse_args()
    actual = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    identity = {
        "sourceSha": os.environ["GITHUB_SHA"],
        "runId": os.environ["GITHUB_RUN_ID"],
        "attempt": os.environ["GITHUB_RUN_ATTEMPT"],
    }
    if actual != identity["sourceSha"]:
        raise ValueError("Checkout differs from the workflow source")
    if args.command == "capture":
        archive = Path(os.environ["RUNNER_TEMP"]) / "backend-trial-build/backend-trial-build.tar"
        capture(args.source, args.output, archive, identity, os.environ["BACKEND_TRIAL_LANE"], ROOT)
        return
    tracked = set(subprocess.check_output(
        ["git", "ls-files", "-z", "--", "src"], cwd=ROOT, encoding="utf-8"
    ).split("\0"))
    print(json.dumps(compare(args.folder, identity, ROOT, tracked), sort_keys=True))


if __name__ == "__main__":
    main()
