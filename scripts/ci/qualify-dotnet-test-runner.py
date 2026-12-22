#!/usr/bin/env python3
"""Compare TRX and exit behavior without modifying the repository test runner."""
from pathlib import Path, PureWindowsPath
from shutil import copyfile
from tempfile import mkdtemp
from time import perf_counter, sleep
from xml.etree import ElementTree
from xml.sax.saxutils import quoteattr
import argparse
import os
import signal
import subprocess
import sys


REPO = Path(__file__).resolve().parents[2]
CONTROL = """
namespace Qualification;
public sealed class RunnerControls
{
    [Fact(Skip = "Synthetic skip qualification")]
    public void KnownSkip() => Assert.Fail("A skipped fixture must not execute");

    [Fact]
    [Trait("Pilot", "KnownFailure")]
    public async Task SwitchedFailure()
    {
        var marker = Environment.GetEnvironmentVariable("COGLATAS_RUNNER_PILOT_HANG_PATH");
        if (marker is not null)
        {
            await File.WriteAllTextAsync(marker, "started");
            await Task.Delay(TimeSpan.FromSeconds(30));
            await File.WriteAllTextAsync(marker, "completed");
        }
        Assert.NotEqual("1", Environment.GetEnvironmentVariable("COGLATAS_RUNNER_PILOT_FAIL"));
    }
}
"""


POSTGRES_CONTROL = '''
using Npgsql;

namespace Qualification;
public sealed class PostgreSqlRunnerControls
{
    [Fact]
    public async Task SavepointRollbackPreservesOnlyTheEarlierResponse()
    {
        var connectionString = new NpgsqlConnectionStringBuilder(
            Environment.GetEnvironmentVariable("COGLATAS_RUNNER_PILOT_POSTGRES")
                ?? throw new InvalidOperationException("The PostgreSQL trial requires a connection string."));
        Assert.Equal("127.0.0.1", connectionString.Host);

        await using var connection = new NpgsqlConnection(connectionString.ConnectionString);
        await connection.OpenAsync();
        await using var transaction = await connection.BeginTransactionAsync();
        await using var write = new NpgsqlCommand("""
            CREATE TEMP TABLE pilot_responses (id integer PRIMARY KEY) ON COMMIT DROP;
            INSERT INTO pilot_responses VALUES (1);
            SAVEPOINT before_second_response;
            INSERT INTO pilot_responses VALUES (2);
            ROLLBACK TO SAVEPOINT before_second_response;
            """, connection, transaction);
        await write.ExecuteNonQueryAsync();
        await using var read = new NpgsqlCommand("SELECT id FROM pilot_responses ORDER BY id", connection, transaction);
        await using var rows = await read.ExecuteReaderAsync();
        Assert.True(await rows.ReadAsync());
        Assert.Equal(1, rows.GetInt32(0));
        Assert.False(await rows.ReadAsync());
    }
}
'''

def create_project(directory, version, postgres):
    directory.mkdir()
    packages = (
        '<PackageReference Include="xunit" Version="2.9.3" />'
        '<PackageReference Include="coverlet.collector" Version="10.1.1" />'
    )
    mode = ""
    if version == "v3":
        mode = "<OutputType>Exe</OutputType><UseMicrosoftTestingPlatformRunner>true</UseMicrosoftTestingPlatformRunner>"
        packages = (
            '<PackageReference Include="xunit.v3" Version="4.0.4" />'
            '<PackageReference Include="Microsoft.Testing.Extensions.TrxReport" Version="2.5.3" />'
            '<PackageReference Include="coverlet.MTP" Version="10.1.1" />'
        )
    if postgres:
        packages += '<PackageReference Include="Npgsql" Version="10.0.4" />'
        (directory / "PostgreSqlRunnerControls.cs").write_text(POSTGRES_CONTROL, encoding="utf-8")
    domain = REPO / "src/Coglatas.Domain/Coglatas.Domain.csproj"
    fixture = REPO / "tests/Coglatas.Tests/Auth/SharedRegistrationLinkTests.cs"
    (directory / "Pilot.csproj").write_text(f"""<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net11.0</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
    <RestorePackagesWithLockFile>true</RestorePackagesWithLockFile>
    {mode}
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Microsoft.NET.Test.Sdk" Version="18.13.0" />
    <PackageReference Include="xunit.runner.visualstudio" Version="4.0.2" />
    {packages}
    <Using Include="Xunit" />
    <ProjectReference Include={quoteattr(str(domain))} />
    <Compile Include={quoteattr(str(fixture))} Link="SharedRegistrationLinkTests.cs" />
  </ItemGroup>
</Project>
""", encoding="utf-8")
    (directory / "RunnerControls.cs").write_text(CONTROL, encoding="utf-8")


def interrupt_runner(command, root, env, marker):
    command_env = {**env, "COGLATAS_RUNNER_PILOT_FAIL": "0",
                   "COGLATAS_RUNNER_PILOT_HANG_PATH": str(marker)}
    with subprocess.Popen(command, cwd=root, env=command_env, start_new_session=True) as runner:
        try:
            deadline = perf_counter() + 15
            while not marker.is_file() or marker.read_text(encoding="utf-8") != "started":
                if runner.poll() is not None or perf_counter() >= deadline:
                    raise RuntimeError("The cancellation control did not reach its start marker.")
                sleep(0.05)
            start = perf_counter()
            os.killpg(runner.pid, signal.SIGINT)
            try:
                exit_code = runner.wait(timeout=8)
            except subprocess.TimeoutExpired:
                print(f"{marker.stem}: did not exit within the eight-second cancellation window", flush=True)
            else:
                print(f"{marker.stem}: exit {exit_code}, {perf_counter() - start:.3f}s after SIGINT", flush=True)
        finally:
            try:
                os.killpg(runner.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            runner.wait(timeout=5)
    print(f"{marker.stem}: fixture marker {marker.read_text(encoding='utf-8')}", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bash", default="bash", help="Bash executable for the existing CI TRX verifier")
    parser.add_argument("--linux-sigint", action="store_true", help="Exercise isolated Linux process-group cancellation")
    parser.add_argument("--postgres", action="store_true", help="Compare a transaction fixture on disposable loopback PostgreSQL")
    args = parser.parse_args()
    if args.postgres and not os.environ.get("COGLATAS_RUNNER_PILOT_POSTGRES"):
        parser.error("--postgres requires COGLATAS_RUNNER_PILOT_POSTGRES")
    if args.linux_sigint and sys.platform != "linux":
        parser.error("--linux-sigint requires a Linux host")
    verifier = REPO / "scripts/ci/verify-trx-results.sh"
    try:
        preflight = subprocess.run([args.bash, verifier.as_posix()], cwd=REPO,
                                   capture_output=True, timeout=5, check=False)
    except (OSError, subprocess.TimeoutExpired):
        parser.error("--bash must point to an executable that can run the repository TRX verifier")
    if preflight.returncode != 2 or b"--minimum-total" not in preflight.stderr:
        parser.error("--bash could not run the repository TRX verifier; select a working Bash executable")

    root = Path(mkdtemp(prefix="coglatas-runner-pilot-3237-"))
    copyfile(REPO / "global.json", root / "global.json")
    results = root / "results"
    env = dict(os.environ, DOTNET_CLI_TELEMETRY_OPTOUT="1", TESTINGPLATFORM_TELEMETRY_OPTOUT="1")

    def dotnet(*args, expect=0, fail=False, hang_marker=None):
        start = perf_counter()
        command_env = {**env, "COGLATAS_RUNNER_PILOT_FAIL": "1" if fail else "0"}
        command_env.pop("COGLATAS_RUNNER_PILOT_HANG_PATH", None)
        if hang_marker is not None:
            command_env["COGLATAS_RUNNER_PILOT_HANG_PATH"] = str(hang_marker)
        completed = subprocess.run(
            ["dotnet", *map(str, args)], cwd=root,
            env=command_env,
            timeout=90, check=False,
        )
        elapsed = perf_counter() - start
        print(f"{args[0]}: exit {completed.returncode}, {elapsed:.3f}s", flush=True)
        if hang_marker is not None:
            if completed.returncode == 0 or not hang_marker.is_file():
                raise RuntimeError("The timeout control must start and report nonzero exit.")
            marker = hang_marker.read_text(encoding="utf-8")
            if marker not in ("started", "completed"):
                raise RuntimeError("The timeout control wrote an invalid marker.")
            print(f"{hang_marker.stem}: fixture marker {marker}", flush=True)
        elif completed.returncode != expect:
            raise RuntimeError(f"Expected exit {expect} for {args[0]}")

    for version in ("v2", "v3"):
        create_project(root / version, version, args.postgres)
        dotnet("build", f"{version}/Pilot.csproj", "--nologo", "-v:q")

    def v2(name, *selection, directory=results, **expected):
        dotnet("test", "v2/Pilot.csproj", "--no-build", "--logger", f"trx;LogFileName={name}.trx",
               "--results-directory", directory, *selection, **expected)

    def mtp(name, *selection, **expected):
        dotnet("v3/bin/Debug/net11.0/Pilot.dll", "--report-trx", "--report-trx-filename", f"{name}.trx",
               "--results-directory", results, *selection, **expected)

    v2("v2-vstest")
    dotnet("vstest", "v3/bin/Debug/net11.0/Pilot.dll", "/TestAdapterPath:v3/bin/Debug/net11.0",
           "/Logger:trx;LogFileName=v3-vstest.trx", f"/ResultsDirectory:{results}")
    mtp("v3-mtp")
    v2("v2-known-fail", "--filter", "Pilot=KnownFailure", expect=1, fail=True)
    mtp("v3-known-fail", "--filter-trait", "Pilot=KnownFailure", expect=2, fail=True)
    v2("v2-zero", "--filter", "FullyQualifiedName=Qualification.Absent")
    mtp("v3-zero", "--filter-method", "Qualification.Absent", expect=8)

    def outcomes(name, directory=results):
        report = ElementTree.parse(directory / f"{name}.trx")
        return sorted((node.attrib["testName"], node.attrib["outcome"])
                      for node in report.findall(".//{*}UnitTestResult"))

    expected = outcomes("v2-vstest")
    if args.postgres and not any(
        name.endswith(".SavepointRollbackPreservesOnlyTheEarlierResponse") and outcome == "Passed"
        for name, outcome in expected
    ):
        raise RuntimeError("The PostgreSQL control must be discovered and pass.")
    if not expected or sum(outcome == "NotExecuted" for _, outcome in expected) != 1:
        raise RuntimeError("The baseline did not retain the test and skip controls.")
    for name in ("v3-vstest", "v3-mtp"):
        if outcomes(name) != expected:
            raise RuntimeError(f"{name} differs from the incumbent TRX outcome set.")
    for name in ("v2-known-fail", "v3-known-fail"):
        if outcomes(name) != [("Qualification.RunnerControls.SwitchedFailure", "Failed")]:
            raise RuntimeError(f"{name} did not retain the controlled failure.")
    if outcomes("v2-zero") or outcomes("v3-zero"):
        raise RuntimeError("An empty selection produced unexpected test outcomes.")

    required_test = "Qualification.RunnerControls.SwitchedFailure"
    manifest = root / "required-tests.txt"
    manifest.write_text(f"{required_test}\n", encoding="utf-8")
    v2("v2-gate-pass", "--filter", "Pilot=KnownFailure")
    mtp("v3-gate-pass", "--filter-trait", "Pilot=KnownFailure")
    v2("v2-timeout", "--filter", "Pilot=KnownFailure", "--blame-hang",
       "--blame-hang-timeout", "3s", "--blame-hang-dump-type", "none",
       hang_marker=root / "v2-timeout.marker")
    mtp("v3-timeout", "--filter-trait", "Pilot=KnownFailure", "--timeout", "3s",
        hang_marker=root / "v3-timeout.marker")
    if args.linux_sigint:
        for runner, command in (
            ("v2", ["dotnet", "test", "v2/Pilot.csproj", "--no-build", "--filter", "Pilot=KnownFailure",
                    "--logger", "trx;LogFileName=v2-sigint.trx", "--results-directory", str(results)]),
            ("v3", ["dotnet", "v3/bin/Debug/net11.0/Pilot.dll", "--filter-trait", "Pilot=KnownFailure",
                    "--report-trx", "--report-trx-filename", "v3-sigint.trx", "--results-directory", str(results)]),
        ):
            name = f"{runner}-sigint"
            interrupt_runner(command, root, env, root / f"{name}.marker")
            report = results / f"{name}.trx"
            if not report.is_file():
                print(f"{name}: no TRX report", flush=True)
                continue
            verified = subprocess.run(
                [args.bash, verifier.as_posix(), report.as_posix(), "--minimum-total", "1",
                 "--required-tests", manifest.as_posix()], cwd=root, timeout=15, capture_output=True, text=True)
            print(f"{name}: TRX {report.stat().st_size} bytes, verifier exit {verified.returncode}", flush=True)
            if verified.returncode == 0:
                raise RuntimeError(f"The CI result verifier accepted the cancelled {runner} fixture.")
    for runner in ("v2", "v3"):
        for case, expected_exit, diagnostic in (
            ("gate-pass", 0, None),
            ("known-fail", 1, "TRX failed is non-zero"),
            ("zero", 1, "TRX total is below the required minimum"),
            ("timeout", 1, "TRX total is below the required minimum"),
        ):
            report = results / f"{runner}-{case}.trx"
            verified = subprocess.run(
                [args.bash, verifier.as_posix(), report.as_posix(), "--minimum-total", "1",
                 "--required-tests", manifest.as_posix()], cwd=root, timeout=15,
                capture_output=True, text=True, check=False,
            )
            output = verified.stdout + verified.stderr
            print(f"TRX gate {runner}-{case}: exit {verified.returncode}\n{output}", flush=True)
            if verified.returncode != expected_exit or (diagnostic is not None and diagnostic not in output):
                raise RuntimeError(f"The CI verifier returned an unexpected result for {report.name}.")

    coverage_filter = "[Coglatas.Domain]Coglatas.Domain.Entities.SharedRegistrationLink"
    v2("v2-coverage", "--collect", "XPlat Code Coverage", "--",
       f"DataCollectionRunSettings.DataCollectors.DataCollector.Configuration.Include={coverage_filter}")
    mtp("v3-coverage", "--coverlet", "--coverlet-include", coverage_filter,
        "--coverlet-output-format", "cobertura", "--coverlet-file-prefix", "mtp")
    if outcomes("v2-coverage") != expected or outcomes("v3-coverage") != expected:
        raise RuntimeError("Coverage instrumentation changed the observed test outcomes.")

    def read_coverage(directory, pattern):
        reports = list(directory.glob(pattern))
        if len(reports) != 1:
            raise RuntimeError(f"Expected one coverage report for {pattern}, got {len(reports)}")
        report = ElementTree.parse(reports[0])
        classes = report.findall(".//classes/class")
        if len(classes) != 1 or classes[0].attrib["name"] != "Coglatas.Domain.Entities.SharedRegistrationLink":
            raise RuntimeError(f"Unexpected coverage selection in {reports[0].name}")
        source = PureWindowsPath(classes[0].attrib["filename"]).as_posix()
        if not source.endswith("/Entities/SharedRegistrationLink.cs"):
            raise RuntimeError(f"Unexpected source mapping in {reports[0].name}")
        lines = {
            (line.attrib["number"], int(line.attrib["hits"]) > 0, line.get("condition-coverage"))
            for line in classes[0].findall("./lines/line")
        }
        if not lines or not any(covered for _, covered, _ in lines):
            raise RuntimeError(f"Missing exercised source lines in {reports[0].name}")
        totals = tuple(report.getroot().attrib[key]
                       for key in ("lines-covered", "lines-valid", "branches-covered", "branches-valid"))
        return lines, totals

    incumbent_coverage = read_coverage(results, "*/coverage.cobertura.xml")
    mtp_coverage = read_coverage(results, "mtp.coverage.cobertura.*.xml")
    # This is a comparison pilot. Keep disagreement visible without discarding the reports.
    print(f"Incumbent covered/valid lines and branches: {incumbent_coverage[1]}")
    print(f"MTP covered/valid lines and branches: {mtp_coverage[1]}")
    if incumbent_coverage == mtp_coverage:
        print("Coverage comparison: matched on the selected source.")
    else:
        print("Coverage comparison: disagreement on the selected source.")
        for label, left, right in (
            ("Incumbent only", incumbent_coverage[0], mtp_coverage[0]),
            ("MTP only", mtp_coverage[0], incumbent_coverage[0]),
        ):
            print(f"{label} coverage records: {sorted(left - right, key=lambda line: int(line[0]))}")

    aligned = root / "coverage-without-auto-properties"
    v2("v2-no-autoprops", "--collect", "XPlat Code Coverage", "--",
       f"DataCollectionRunSettings.DataCollectors.DataCollector.Configuration.Include={coverage_filter}",
       "DataCollectionRunSettings.DataCollectors.DataCollector.Configuration.SkipAutoProps=true",
       directory=aligned)
    if outcomes("v2-no-autoprops", aligned) != expected:
        raise RuntimeError("The automatic-property comparison changed the test outcomes.")
    aligned_coverage = read_coverage(aligned, "*/coverage.cobertura.xml")
    print(f"Incumbent without automatic properties: {aligned_coverage[1]}")
    if aligned_coverage == mtp_coverage:
        print("The coverage reports match after excluding automatic properties on the incumbent.")
    else:
        print("Coverage disagreement persists with automatic properties excluded on the incumbent.")
        print(f"Aligned incumbent-only records: {sorted(aligned_coverage[0] - mtp_coverage[0])}")
        print(f"Aligned MTP-only records: {sorted(mtp_coverage[0] - aligned_coverage[0])}")

    print(f"Matched {len(expected)} named outcomes. Local reports and lock files: {root}")


if __name__ == "__main__":
    main()
