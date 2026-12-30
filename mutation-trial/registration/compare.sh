#!/usr/bin/env bash
set -euo pipefail
export DOTNET_NOLOGO=1 DOTNET_CLI_TELEMETRY_OPTOUT=1

trial=mutation-trial/registration
test_source=tests/Coglatas.Tests/Auth/SharedRegistrationReplayTests.cs
domain_source=src/Coglatas.Domain/Entities/SharedRegistrationLink.cs
results="$(mktemp -d "$RUNNER_TEMP/shared-registration-replay.XXXXXXXX")"
test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
git rev-parse HEAD HEAD^{tree}
replay_revision=9d18f14167ea5683698c7c30825476e295a45119
fixture=tests/Coglatas.Tests/Auth/Fixtures/shared-registration-replay-v1.json
for source in "$test_source" "$domain_source" "$fixture" global.json; do
    test "$(git hash-object "$source")" = "$(git rev-parse "${replay_revision}:$source")"
done
sha256sum global.json "$trial/Replay.csproj" "$trial/NuGet.Config"
dotnet --info
sha256sum "$test_source" "$domain_source" "$trial/packages.lock.json" \
    tests/Coglatas.Tests/Auth/Fixtures/shared-registration-replay-v1.json
trap 'git restore -- "$domain_source"; rm -f -- "$trial/SharedRegistrationReplayTests.cs"' EXIT
dotnet restore "$trial/Replay.csproj" --locked-mode --disable-parallel --configfile "$trial/NuGet.Config"

for arm in baseline verifier-control product-control restored; do
    git restore -- "$domain_source"
    cp "$test_source" "$trial/SharedRegistrationReplayTests.cs"
    python3 - "$arm" "$trial/SharedRegistrationReplayTests.cs" "$domain_source" <<'PY'
from pathlib import Path
import sys

arm, test_path, domain_path = sys.argv[1:]
changes = {
    "verifier-control": (test_path, "previous.Version - 1,", "previous.Version,"),
    "product-control": (domain_path, "ExpiresAtUtc = now.ToUniversalTime().AddDays(validForDays);",
                        "ExpiresAtUtc = now.AddDays(validForDays);"),
}
if arm in changes:
    filename, old, new = changes[arm]
    path = Path(filename)
    before = path.read_bytes()
    needle = old.encode()
    if before.count(needle) != 1:
        raise SystemExit(f"Expected one mutation target for {arm}")
    path.write_bytes(before.replace(needle, new.encode(), 1))
PY
    printf '%s\n' "$arm"
    sha256sum "$trial/SharedRegistrationReplayTests.cs" "$domain_source"
    native=0
    /usr/bin/time -f 'elapsed=%e peak_kib=%M' \
        dotnet test "$trial/Replay.csproj" --no-restore -m:1 --disable-build-servers \
        --logger "trx;LogFileName=$arm.trx" --results-directory "$results" || native=$?
    printf 'native exit=%d\n' "$native"
    python3 - "$arm" "$native" "$results/$arm.trx" <<'PY'
from pathlib import Path
import sys
import re
from xml.etree import ElementTree

arm, native, report = sys.argv[1:]
root = ElementTree.parse(report).getroot()
rows = root.findall("./{*}Results/{*}UnitTestResult")
expected = (9, 1) if arm == "verifier-control" else (2, 1) if arm == "product-control" else (0, 0)
failures = [row for row in rows if row.attrib["outcome"] == "Failed"]
names = [row.attrib["testName"] for row in rows]
if len(rows) != 23 or len(set(names)) != 23 or (
    len(failures), int(native)
) != expected or any(row.attrib["outcome"] not in ("Passed", "Failed") for row in rows):
    raise SystemExit(f"Unexpected {arm} result: {len(rows)} tests, {len(failures)} failures, exit {native}")
roster = Path(report).with_name("baseline-roster.txt")
sorted_names = "\n".join(sorted(names))
if arm == "baseline":
    roster.write_text(sorted_names, encoding="utf-8")
elif sorted_names != roster.read_text(encoding="utf-8"):
    raise SystemExit(f"Native roster changed in {arm}")
expected_coordinates = {
    "verifier-control": {("capacity-and-version", index) for index in range(1, 8)}
                        | {("revocation-preserves-consumption", index) for index in (1, 2)},
    "product-control": {("capacity-and-version", offset) for offset in (-210, 345)},
}
coordinates = set()
for row in failures:
    pattern = r'sequenceName: "([^"]+)", (?:staleEditBeforeAction|offsetMinutes): (-?\d+)\)$'
    match = re.search(pattern, row.attrib["testName"])
    if match is None:
        raise SystemExit(f"Unexpected native failure identity: {row.attrib['testName']}")
    coordinates.add((match[1], int(match[2])))
if coordinates != expected_coordinates.get(arm, set()):
    raise SystemExit(f"Unexpected {arm} failure coordinates: {coordinates}")
for row in failures:
    name = row.attrib["testName"]
    message = row.findtext("./{*}Output/{*}ErrorInfo/{*}Message") or ""
    if arm == "verifier-control" and (
        "InsertingAStaleEdit" not in name or "inserted stale edit:" not in message
    ):
        raise SystemExit(f"Unexpected verifier failure: {name}")
    if arm == "product-control" and (
        "SharedRegistrationReplaysVersionedStateSequence" not in name or
        "capacity-and-version" not in name or "Assert.True() Failure" not in message
    ):
        raise SystemExit(f"Unexpected product failure: {name}")
    print(name)
print(f"{Path(report).name}: {len(rows)} native results, {len(failures)} expected failures")
PY
    sha256sum "$results/$arm.trx"
done

git diff --exit-code -- "$test_source" "$domain_source"
