"""Keep the full artifact candidate roster while routing database cases to a real owner."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import subprocess

from projectide_core_isolated import inventory

ALL = "FullyQualifiedName~ProjectIde"
PURE = ALL + "&Category!=PostgreSQLIntegration"
DATABASE = ALL + "&Category=PostgreSQLIntegration"


def discovery_names(output: str) -> list[str]:
    return sorted(line.strip() for line in output.splitlines()
                  if line.startswith("    Coglatas."))


def require_partition(complete: list[str], pure: list[str], database: list[str]) -> None:
    for roster in (complete, pure, database):
        if any(not isinstance(name, str) or not name.startswith("Coglatas.") for name in roster):
            raise ValueError("Invalid compiled test identity")
        if len(roster) != len(set(roster)):
            raise ValueError("Duplicated compiled test identity")
    if not complete or not pure:
        raise ValueError("Empty complete or pure inventory")
    if set(pure) & set(database) or set(complete) != set(pure) | set(database):
        raise ValueError("Pure/database inventories must be a disjoint, complete partition")


def require_execution(expected: list[str], actual: list[str]) -> None:
    if not expected or sorted(expected) != sorted(actual) or len(actual) != len(set(actual)):
        raise ValueError("Compiled discovery and executed TRX identities disagree")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--results", type=Path, required=True)
    parser.add_argument("--database-owner", action="store_true")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[2]
    output = args.results.resolve()
    output.mkdir(parents=True, exist_ok=True)
    if any((output / name).exists() for name in (
        "projectide.trx", "projectide-postgresql.trx", "projectide-partition.json",
        "projectide-complete-discovery.log", "projectide-pure-discovery.log",
        "projectide-postgresql-discovery.log",
    )):
        raise ValueError("Fresh artifact candidate results required")

    command = ["dotnet", "test", "tests/Coglatas.Tests/Coglatas.Tests.csproj",
               "-c", "Release", "--no-build", "--nologo"]
    rosters = {}
    for lane, selection in (("complete", ALL), ("pure", PURE), ("postgresql", DATABASE)):
        result = subprocess.run(command + ["--list-tests", "--filter", selection],
                                cwd=root, text=True, encoding="utf-8",
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, check=False)
        (output / f"projectide-{lane}-discovery.log").write_text(result.stdout, encoding="utf-8")
        result.check_returncode()
        rosters[lane] = discovery_names(result.stdout)
    require_partition(rosters["complete"], rosters["pure"], rosters["postgresql"])
    source = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root,
                                     text=True, encoding="utf-8").strip()
    receipt = {
        "schemaVersion": 1, "source": source,
        "executionScope": "PURE_AND_POSTGRESQL_OWNER" if args.database_owner else "PURE_ONLY",
        "databaseOwner": "ubuntu-24.04", "requiredBackendQualificationSeparate": True,
        "discovery": rosters, "pureResult": "NotRun", "databaseResult": "NotRun",
    }
    receipt_path = output / "projectide-partition.json"

    def execute(lane: str, selection: str, filename: str) -> None:
        subprocess.run(command + ["--filter", selection, "--logger", f"trx;LogFileName={filename}",
                                  "--results-directory", str(output)], cwd=root, check=True)
        require_execution(rosters[lane], inventory(output / filename))

    try:
        receipt["pureResult"] = "Failed"
        execute("pure", PURE, "projectide.trx")
        receipt["pureResult"] = "Passed"
        if not args.database_owner:
            receipt["databaseResult"] = "DelegatedToUbuntuOwner"
        elif not rosters["postgresql"]:
            receipt["databaseResult"] = "NoCompiledDatabaseCases"
        else:
            receipt["databaseResult"] = "Failed"
            if not os.environ.get("POSTGRES_TEST_CONNECTION_STRING"):
                raise ValueError("The database owner requires an actual PostgreSQL connection")
            execute("postgresql", DATABASE, "projectide-postgresql.trx")
            receipt["databaseResult"] = "Passed"
        print(f"Complete={len(rosters['complete'])}; pure={len(rosters['pure'])}; "
              f"PostgreSQL={len(rosters['postgresql'])}; database={receipt['databaseResult']}")
    finally:
        receipt_path.write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
