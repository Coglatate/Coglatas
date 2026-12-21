#!/usr/bin/env python3
"""Compare TRX and exit behavior without modifying the repository test runner."""
from pathlib import Path
from shutil import copyfile
from tempfile import mkdtemp
from time import perf_counter
from xml.etree import ElementTree
from xml.sax.saxutils import quoteattr
import os
import subprocess


REPO = Path(__file__).resolve().parents[2]
CONTROL = """
namespace Qualification;
public sealed class RunnerControls
{
    [Fact(Skip = "Synthetic skip qualification")]
    public void KnownSkip() => Assert.Fail("A skipped fixture must not execute");

    [Fact]
    [Trait("Pilot", "KnownFailure")]
    public void SwitchedFailure() =>
        Assert.NotEqual("1", Environment.GetEnvironmentVariable("COGLATAS_RUNNER_PILOT_FAIL"));
}
"""


def create_project(directory, version):
    directory.mkdir()
    packages = '<PackageReference Include="xunit" Version="2.9.3" />'
    mode = ""
    if version == "v3":
        mode = "<OutputType>Exe</OutputType><UseMicrosoftTestingPlatformRunner>true</UseMicrosoftTestingPlatformRunner>"
        packages = (
            '<PackageReference Include="xunit.v3" Version="4.0.4" />'
            '<PackageReference Include="Microsoft.Testing.Extensions.TrxReport" Version="2.5.3" />'
        )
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


def main():
    root = Path(mkdtemp(prefix="coglatas-runner-pilot-3237-"))
    copyfile(REPO / "global.json", root / "global.json")
    results = root / "results"
    env = dict(os.environ, DOTNET_CLI_TELEMETRY_OPTOUT="1", TESTINGPLATFORM_TELEMETRY_OPTOUT="1")

    def dotnet(*args, expect=0, fail=False):
        start = perf_counter()
        completed = subprocess.run(
            ["dotnet", *map(str, args)], cwd=root,
            env={**env, "COGLATAS_RUNNER_PILOT_FAIL": "1" if fail else "0"},
            timeout=90, check=False,
        )
        print(f"{args[0]}: exit {completed.returncode}, {perf_counter() - start:.3f}s", flush=True)
        if completed.returncode != expect:
            raise RuntimeError(f"Expected exit {expect} for {args[0]}")

    for version in ("v2", "v3"):
        create_project(root / version, version)
        dotnet("build", f"{version}/Pilot.csproj", "--nologo", "-v:q")

    def v2(name, *selection, **expected):
        dotnet("test", "v2/Pilot.csproj", "--no-build", "--logger", f"trx;LogFileName={name}.trx",
               "--results-directory", results, *selection, **expected)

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

    def outcomes(name):
        report = ElementTree.parse(results / f"{name}.trx")
        return sorted((node.attrib["testName"], node.attrib["outcome"])
                      for node in report.findall(".//{*}UnitTestResult"))

    expected = outcomes("v2-vstest")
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
    print(f"Matched {len(expected)} named outcomes. Local reports and lock files: {root}")


if __name__ == "__main__":
    main()
