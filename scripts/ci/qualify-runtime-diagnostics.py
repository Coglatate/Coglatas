"""Manual Windows pilot. Attach only to subprocesses of the synthetic fixture."""
from pathlib import Path
import argparse
import csv
import os
import subprocess
import tempfile
import time


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("tools", type=Path, help="Directory of reviewed Windows diagnostic executables")
tools = parser.parse_args().tools.resolve()
repo = Path(__file__).resolve().parents[2]
results = Path(tempfile.mkdtemp(prefix="coglatas-3260-evidence-"))
dotnet = Path(os.environ["ProgramFiles"]) / "dotnet/dotnet.exe"
env = {key: os.environ[key] for key in ("SystemRoot", "WINDIR", "TEMP", "TMP") if key in os.environ}
env["DOTNET_CLI_TELEMETRY_OPTOUT"] = "1"
fixture = repo / "tests/ci/diagnostics-pilot.cs"
build = results / "build"
subprocess.run([str(dotnet), "build", str(fixture), "-o", str(build), "--nologo", "-v:q"],
               cwd=repo, env={**os.environ, "DOTNET_CLI_TELEMETRY_OPTOUT": "1"}, timeout=90, check=True)
target = build / "diagnostics-pilot.dll"
invocation = [str(dotnet), str(target)]
for arguments, expected in (([], 0), (["--missing-status"], 1), (["--include-other-source"], 1)):
    result = subprocess.run(invocation + arguments, env=env, timeout=10, check=False)
    if result.returncode != expected:
        raise RuntimeError("Unexpected synthetic activity verdict.")
child = invocation + ["--diagnostic-target"]

def run(tool, *args):
    start = time.perf_counter()
    result = subprocess.run([str(tools / (tool + ".exe")), *map(str, args)], env=env,
                            timeout=30, stdin=subprocess.DEVNULL, capture_output=True)
    print(f"{tool}: exit={result.returncode}, elapsed={time.perf_counter()-start:.2f}s", flush=True)
    if result.returncode:
        print(result.stderr.decode("utf-8", errors="replace")[:700])
    result.check_returncode()
    return result.stdout

def attach(tool, *args):
    with (results / "target.log").open("wb") as log, subprocess.Popen(
        child, env=env, stdin=subprocess.DEVNULL, stdout=log,
    ) as process:
        try:
            deadline = time.monotonic() + 5
            while process.poll() is None and time.monotonic() < deadline:
                if (results / "target.log").read_bytes().startswith(b"Synthetic activity completed"):
                    break
                time.sleep(0.05)
            else:
                raise RuntimeError("Synthetic target startup failed.")
            run(tool, *args, "--process-id", process.pid)
        finally:
            if process.poll() is None:
                process.terminate()
            process.wait(timeout=10)

counter = results / "synthetic.csv"
attach("dotnet-counters", "collect", "--duration", "00:00:00:04", "--counters",
       "CoglatasSyntheticMeter", "--format", "csv", "-o", counter)
with counter.open(encoding="utf-8-sig") as source:
    samples = [row for row in csv.reader(source) if any("pilot.ready" in part for part in row)]
gauge_observed = bool(samples) and all(float(row[-1]) == 1 for row in samples)
print("Gauge verdict:", "observed" if gauge_observed else "inconclusive")
print(f"Gauge samples: {len(samples)}", flush=True)

trace = results / "synthetic.nettrace"
attach("dotnet-trace", "collect", "--providers", "CoglatasSyntheticEvents", "--buffersize", "8",
       "--duration", "00:00:03", "-o", trace)
trace_reader = repo / "tests/ci/read-diagnostics-pilot-trace.cs"
trace_result = subprocess.run(
    [str(dotnet), "run", "--file", str(trace_reader), "--", str(trace)],
    cwd=repo, env={**os.environ, "DOTNET_CLI_TELEMETRY_OPTOUT": "1"}, timeout=90, check=False,
)
trace_observed = trace_result.returncode == 0
print("Trace verdict:", "observed" if trace_observed else "inconclusive", flush=True)

dump = results / "synthetic.dmp"
attach("dotnet-dump", "collect", "--type", "Triage", "-o", dump)
run("dotnet-dump", "analyze", dump, "-c", "clrthreads", "-c", "exit")
for file in (counter, trace, dump):
    print(f"{file.name}: {file.stat().st_size} bytes")
print("Local evidence:", results)

if not (gauge_observed and trace_observed):
    raise SystemExit("Required synthetic diagnostic signals were inconclusive.")
