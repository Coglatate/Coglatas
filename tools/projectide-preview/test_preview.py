import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


PREVIEW = Path(__file__).with_name("preview.py")
FORMAT = "projectide-execution/1"

# This test process verifies the literal argument vector and source bytes before
# returning the configured response over stdout.
STUB = """
import json
from pathlib import Path
import sys

assert len(sys.argv) == 3 and sys.argv[1] == '--engines'
engines = Path(sys.argv[2])
source = (engines / 'expected-source').read_bytes()
assert json.load(sys.stdin) == {'format': 'projectide-execution/1', 'source': source.decode('utf-8')}
sys.stdout.buffer.write((engines / 'response.json').read_bytes())
sys.stderr.write('stub debug output must remain private')
sys.exit(int((engines / 'exit').read_text(encoding='ascii')))
"""


class PreviewTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="projectide preview ")
        self.addCleanup(temporary.cleanup)
        directory = Path(temporary.name)
        self.source = directory / "source & probe.json"
        self.source_bytes = '{\r\n  "é🌱": "<b>&", "target": "F"\r\n}\r\n'.encode("utf-8")
        self.source.write_bytes(self.source_bytes)
        self.output = directory / "report.html"
        self.runner = directory / "stub ; runner.py"
        self.runner.write_text(STUB, encoding="utf-8")
        self.engines = directory / "built engines & inputs"
        self.engines.mkdir()
        (self.engines / "expected-source").write_bytes(self.source_bytes)

    def preview(self, response, exit_code):
        (self.engines / "response.json").write_bytes(json.dumps({"format": FORMAT, **response}).encode("utf-8"))
        (self.engines / "exit").write_text(str(exit_code), encoding="ascii")
        process = subprocess.run(
            [sys.executable, "-B", str(PREVIEW), "--runner", str(self.runner), "--engines", str(self.engines),
             "--source", str(self.source), "--output", str(self.output)],
            capture_output=True, timeout=10,
        )
        self.assertEqual(self.source.read_bytes(), self.source_bytes)
        self.assertNotIn(b"stub debug output", process.stderr)
        return process

    def test_success_displays_schedule_and_ordered_trace_with_escaped_labels(self):
        process = self.preview(success_response(), 0)
        self.assertEqual(process.returncode, 0, process.stderr)
        report = self.output.read_text(encoding="utf-8")
        self.assertIn("source &amp; probe.json", report)
        self.assertIn("2 tasks · <strong>5 ticks</strong>", report)
        self.assertIn("<td>A&lt;script&gt;</td><td>0</td><td>2</td>", report)
        self.assertIn("<td>B</td><td>2</td><td>5</td>", report)
        self.assertIn("<strong>Complete replay</strong> · 2 events", report)
        self.assertIn("1/2 seconds per tick", report)
        self.assertIn("<td>2</td><td>end</td><td>A&lt;script&gt;</td>", report)
        self.assertLess(report.index("<td>end</td>"), report.index("<td>start</td>"))
        self.assertNotIn("<script>", report)

    def test_partial_trace_shows_coverage_and_reason(self):
        result = success_response()
        result["trace"].update(coverage="partial", execution="limit", verdict="inconclusive", code="event-budget")
        process = self.preview(result, 0)
        self.assertEqual(process.returncode, 0, process.stderr)
        report = self.output.read_text(encoding="utf-8")
        self.assertIn("<strong>Partial replay</strong>", report)
        self.assertIn("Execution limit · Verdict inconclusive · <code>event-budget</code>", report)

    def test_diagnostics_highlight_input_byte_span_with_multibyte_prefix_and_crlf(self):
        start = self.source_bytes.index(b'"F"')
        result = {"status": "diagnostics", "diagnostics": [{
            "stage": "semantics", "code": "precedence-cycle", "pointer": "/target",
            "span": [start, start + 3], "witness": ["X", "Y&", "X"],
        }]}
        process = self.preview(result, 2)
        self.assertEqual(process.returncode, 2, process.stderr)
        report = self.output.read_text(encoding="utf-8")
        self.assertIn("JSON Pointer <code>/target</code>", report)
        self.assertIn("Witness <code>X → Y&amp; → X</code>", report)
        self.assertIn(f"Line 2, column 27 · UTF-8 bytes <code>[{start}, {start + 3})</code>", report)
        self.assertIn("&lt;b&gt;&amp;", report)
        self.assertIn("<mark>&quot;F&quot;</mark>", report)
        self.assertNotIn("Baseline schedule", report)

    def test_empty_and_unavailable_spans_stay_distinct(self):
        end = len(self.source_bytes)
        result = {"status": "diagnostics", "diagnostics": [
            {"stage": "compiler", "code": "invalid-json", "pointer": "", "span": [end, end]},
            {"stage": "semantics", "code": "incomplete-input", "pointer": "/coverage", "span": None},
        ]}
        process = self.preview(result, 2)
        self.assertEqual(process.returncode, 2, process.stderr)
        report = self.output.read_text(encoding="utf-8")
        self.assertIn("Line 4, column 1", report)
        self.assertIn('<mark class="caret"', report)
        self.assertIn("Source span unavailable.", report)

    def test_report_rejects_span_that_splits_utf8_character(self):
        start = self.source_bytes.index("é".encode("utf-8")) + 1
        result = {"status": "diagnostics", "diagnostics": [{
            "stage": "compiler", "code": "invalid-json", "span": [start, start],
        }]}
        process = self.preview(result, 2)
        self.assertEqual(process.returncode, 1, process.stderr)
        self.assertIn(b"invalid UTF-8 source span", process.stderr)
        self.assertFalse(self.output.exists())

    def test_typed_failure_has_no_success_sections(self):
        process = self.preview({"status": "failure", "stage": "runner", "code": "engine-output"}, 1)
        self.assertEqual(process.returncode, 1, process.stderr)
        report = self.output.read_text(encoding="utf-8")
        self.assertIn("Execution failed", report)
        self.assertIn("Code <code>engine-output</code>", report)
        self.assertNotIn("Reservation trace", report)

    def test_mismatched_exit_does_not_create_a_report(self):
        process = self.preview(success_response(), 2)
        self.assertEqual(process.returncode, 1, process.stderr)
        self.assertIn(b"status and exit code did not match", process.stderr)
        self.assertFalse(self.output.exists())

    def test_existing_report_is_preserved(self):
        self.output.write_text("keep this report", encoding="utf-8")
        process = self.preview(success_response(), 0)
        self.assertEqual(process.returncode, 1, process.stderr)
        self.assertEqual(self.output.read_text(encoding="utf-8"), "keep this report")


def success_response():
    return {
        "status": "ok",
        "taskKeys": ["A<script>", "B"],
        "schedule": {"format": "bench-schedule/1", "baseline": {
            "starts": [0, 2], "finishes": [2, 5], "policy": "ready-id/1", "makespan": 5,
        }},
        "trace": {"format": "reservation-trace/2", "secondsPerTick": "1/2", "coverage": "complete", "execution": "completed",
                  "verdict": "not-run", "columns": ["tick", "event", "key"],
                  "rows": [[2, "end", "A<script>"], [2, "start", "B"]]},
    }
