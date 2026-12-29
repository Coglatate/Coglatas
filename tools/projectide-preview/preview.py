"""Render a local ProjectIDE execution response as a static HTML report."""

import argparse
from html import escape
import json
from pathlib import Path
import subprocess
import sys


FORMAT = "projectide-execution/1"
EXIT_CODES = {"ok": 0, "diagnostics": 2, "failure": 1}


class PreviewError(Exception):
    pass


def require(condition, message):
    if not condition:
        raise PreviewError(message)


def execute(runner, engines, source):
    command = [sys.executable, "-B", str(runner.resolve()), "--engines", str(engines.resolve())]
    request = json.dumps({"format": FORMAT, "source": source}, ensure_ascii=False).encode("utf-8")
    try:
        process = subprocess.run(command, input=request, capture_output=True, timeout=120)
    except subprocess.TimeoutExpired:
        raise PreviewError("Execution runner timed out.") from None
    except OSError:
        raise PreviewError("Could not start the execution runner.") from None

    try:
        response = json.loads(process.stdout.decode("utf-8"))
    except (ValueError, RecursionError):
        raise PreviewError("Execution runner did not return a UTF-8 JSON response.") from None

    require(isinstance(response, dict) and response.get("format") == FORMAT,
            "Execution runner returned an incompatible response.")
    status = response.get("status")
    require(isinstance(status, str) and EXIT_CODES.get(status) == process.returncode,
            "Execution runner status and exit code did not match the contract.")
    return response


def table(caption, columns, rows):
    headers = "".join(f'<th scope="col">{escape(column)}</th>' for column in columns)
    body = "".join(
        "<tr>" + "".join(f"<td>{escape(str(value))}</td>" for value in row) + "</tr>"
        for row in rows
    )
    return (f'<div class="table" tabindex="0" role="region" aria-label="{escape(caption)}">'
            f"<table><caption>{escape(caption)}</caption><thead><tr>{headers}</tr></thead>"
            f"<tbody>{body}</tbody></table></div>")


def render_schedule(result):
    schedule = result.get("schedule")
    keys = result.get("taskKeys")
    message = "Execution runner returned an invalid baseline schedule."
    require(isinstance(schedule, dict) and schedule.get("format") == "bench-schedule/1", message)
    require(isinstance(keys, list) and all(isinstance(key, str) for key in keys), message)
    baseline = schedule.get("baseline")
    require(isinstance(baseline, dict), message)
    starts, finishes = baseline.get("starts"), baseline.get("finishes")
    policy, makespan = baseline.get("policy"), baseline.get("makespan")
    require(isinstance(policy, str) and type(makespan) is int, message)
    require(all(isinstance(ticks, list) and len(ticks) == len(keys)
                and all(type(tick) is int for tick in ticks) for ticks in (starts, finishes)), message)

    return (f"<section><h2>Baseline schedule</h2><p>{len(keys)} tasks · <strong>{makespan} ticks</strong>"
            f" · Policy <code>{escape(policy)}</code></p>"
            + table("Task intervals", ("Task", "Start tick", "Finish tick"), zip(keys, starts, finishes, strict=True))
            + "</section>")


def render_trace(trace):
    message = "Execution runner returned an invalid reservation trace."
    require(isinstance(trace, dict) and trace.get("format") == "reservation-trace/2", message)
    columns, rows = trace.get("columns"), trace.get("rows")
    coverage, execution, verdict = trace.get("coverage"), trace.get("execution"), trace.get("verdict")
    seconds_per_tick = trace.get("secondsPerTick")
    require(coverage in ("complete", "partial") and isinstance(execution, str) and isinstance(verdict, str), message)
    require(isinstance(seconds_per_tick, str), message)
    require(isinstance(columns, list) and columns and all(isinstance(column, str) for column in columns), message)
    require(isinstance(rows, list) and all(isinstance(row, list) and len(row) == len(columns)
            and all(type(cell) in (str, int) for cell in row) for row in rows), message)

    replay = "Complete replay" if coverage == "complete" else "Partial replay"
    details = f"Execution {escape(execution)} · Verdict {escape(verdict)}"
    code = trace.get("code")
    if isinstance(code, str):
        details += f" · <code>{escape(code)}</code>"
    return (f"<section><h2>Reservation trace</h2><p><strong>{replay}</strong> · {len(rows)} events"
            f" · {escape(seconds_per_tick)} seconds per tick</p><p>{details}</p>"
            + table("Replay events", columns, rows) + "</section>")


def render_location(source, span):
    if span is None:
        return "<p>Source span unavailable.</p>"

    message = "Execution runner returned an invalid UTF-8 source span."
    require(isinstance(span, list) and len(span) == 2 and all(type(offset) is int for offset in span), message)
    start, end = span
    require(0 <= start <= end <= len(source), message)
    # Locate the excerpt in bytes so UTF-8 characters cannot shift the span.
    line_start = source.rfind(b"\n", 0, start) + 1
    line_end = source.find(b"\n", end)
    if line_end == -1:
        line_end = len(source)
    try:
        before = source[line_start:start].decode("utf-8")
        selected = source[start:end].decode("utf-8")
        after = source[end:line_end].decode("utf-8")
    except UnicodeDecodeError:
        raise PreviewError(message) from None

    line = source.count(b"\n", 0, start) + 1
    column = len(before) + 1
    mark = (f"<mark>{escape(selected)}</mark>" if start != end
            else '<mark class="caret" aria-label="Zero-width source location"></mark>')
    return (f"<p>Line {line}, column {column} · UTF-8 bytes <code>[{start}, {end})</code></p>"
            f'<pre aria-label="Source excerpt"><code>{escape(before)}{mark}{escape(after)}</code></pre>')


def render_diagnostics(diagnostics, source):
    message = "Execution runner returned invalid diagnostics."
    require(isinstance(diagnostics, list) and diagnostics, message)
    sections = []
    for diagnostic in diagnostics:
        require(isinstance(diagnostic, dict), message)
        stage, code = diagnostic.get("stage"), diagnostic.get("code")
        pointer, witness = diagnostic.get("pointer"), diagnostic.get("witness")
        require(isinstance(stage, str) and isinstance(code, str), message)
        parts = [f"<article><h3><code>{escape(code)}</code></h3><p>Stage <code>{escape(stage)}</code></p>"]
        if isinstance(pointer, str):
            parts.append(f"<p>JSON Pointer <code>{escape(pointer) if pointer else '(root)'}</code></p>")
        if isinstance(witness, list):
            require(all(isinstance(key, str) for key in witness), message)
            parts.append("<p>Witness <code>" + " → ".join(escape(key) for key in witness) + "</code></p>")
        parts.extend([render_location(source, diagnostic.get("span")), "</article>"])
        sections.append("".join(parts))
    return "<section><h2>Source diagnostics</h2>" + "".join(sections) + "</section>"


def render_report(result, name, source):
    if result["status"] == "ok":
        body = render_schedule(result) + render_trace(result.get("trace"))
    elif result["status"] == "diagnostics":
        body = render_diagnostics(result.get("diagnostics"), source)
    else:
        stage, code = result.get("stage"), result.get("code")
        require(isinstance(stage, str) and isinstance(code, str), "Execution runner returned an invalid failure.")
        body = (f"<section><h2>Execution failed</h2><p>Stage <code>{escape(stage)}</code>"
                f" · Code <code>{escape(code)}</code></p></section>")

    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>ProjectIDE execution preview</title>
<style>
    :root {{ color-scheme: light dark; font: 1rem/1.5 system-ui, sans-serif; }}
    body {{ color: CanvasText; background: Canvas; margin: 0; }}
    main {{ box-sizing: border-box; max-width: 74rem; margin: auto; padding: clamp(1rem, 4vw, 3rem); }}
    h1, h2, h3 {{ line-height: 1.2; }}
    section {{ margin-block: 2rem; padding-top: 0.75rem; border-top: 1px solid GrayText; }}
    caption {{ text-align: left; font-weight: 600; margin-bottom: 0.5rem; }}
    table {{ width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }}
    th, td {{ padding: 0.55rem 0.8rem; border-bottom: 1px solid GrayText; text-align: left; }}
    .table {{ max-width: 100%; overflow: auto; }}
    pre {{ padding: 1rem; border: 1px solid GrayText; white-space: pre-wrap; }}
    code {{ overflow-wrap: anywhere; }}
    mark {{ color: #211402; background: #ffd166; }}
    .caret {{ border-inline-start: 0.18em solid #b76a00; }}
</style>
</head>
<body>
<main>
<h1>ProjectIDE execution preview</h1>
<p>Source file <code>{escape(name)}</code></p>
{body}
</main>
</body>
</html>
"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runner", type=Path, required=True, help="Path to the integration checkout's execute.py")
    parser.add_argument("--engines", type=Path, required=True, help="Directory with the built engines")
    parser.add_argument("--source", type=Path, required=True, help="Local UTF-8 JSON source file")
    parser.add_argument("--output", type=Path, required=True, help="New HTML report path")
    args = parser.parse_args()

    try:
        require(args.runner.is_file(), "Select an existing execution runner file.")
        require(args.engines.is_dir(), "Select an existing engine build directory.")
        require(args.source.is_file(), "Select an existing source file.")
        require(not args.output.exists(), "Choose a new report path. The requested path already exists.")
        source = args.source.read_bytes()
        result = execute(args.runner, args.engines, source.decode("utf-8"))
        report = render_report(result, args.source.name, source).encode("utf-8")
        with args.output.open("xb") as output:
            output.write(report)
    except UnicodeDecodeError:
        print("ProjectIDE preview: Source must be UTF-8.", file=sys.stderr)
        return 1
    except UnicodeEncodeError:
        print("ProjectIDE preview: Report content contains invalid Unicode.", file=sys.stderr)
        return 1
    except PreviewError as error:
        print(f"ProjectIDE preview: {error}", file=sys.stderr)
        return 1
    except OSError:
        print("ProjectIDE preview: Could not read the source or write the report.", file=sys.stderr)
        return 1

    return EXIT_CODES[result["status"]]


if __name__ == "__main__":
    sys.exit(main())
