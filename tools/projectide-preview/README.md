# ProjectIDE execution preview

Generate a local HTML report from a selected UTF-8 JSON source file. A successful
run displays baseline task intervals, the scheduling policy and makespan, and
the ordered reservation trace. A diagnostic displays its stage, code, JSON
Pointer, and witness when provided. The report highlights the source span and
shows its original half-open UTF-8 byte offsets. Line and column numbers start
at one and columns count Unicode code points.

## Run the preview

Use Python 3.11 or later and a trusted, clean local checkout of the integration
runner. Fetch the reviewed ProjectIDE revision into that checkout and follow
its setup instructions for the engine toolchains and Git access. From the
Coglatas root, select the pinned revision and build the engines into a new
directory. The calibration and cycle examples come from the same revision.

```sh
INTEGRATION=/path/to/integration-checkout
BUILD_DIR=/path/to/new-engine-build
CLI_REVISION=21b942a027c9a6760c5215a7f799da76fea0cace4385f0640640dfb065dd073e
git -C "$INTEGRATION" switch --detach "$CLI_REVISION" &&
  python3 -B "$INTEGRATION/execute.py" --build "$BUILD_DIR"

python3 -B tools/projectide-preview/preview.py \
  --runner "$INTEGRATION/execute.py" --engines "$BUILD_DIR" \
  --source "$INTEGRATION/examples/calibration/source.json" \
  --output /path/to/new-calibration-preview.html

python3 -B tools/projectide-preview/preview.py \
  --runner "$INTEGRATION/execute.py" --engines "$BUILD_DIR" \
  --source "$INTEGRATION/examples/pilot/cycle.json" \
  --output /path/to/new-cycle-preview.html
```

Open each report from disk in a browser. The preview creates a new report file
and returns exit code `0` for a schedule and trace, `2` for source diagnostics,
or `1` for a runner or preview failure. A runner failure with a valid response
has its own report with a stage and code. Partial replay is labeled in the trace.

## Read-only boundary

The command reads the selected source file as bytes, decodes it as UTF-8 and
passes the original text over stdin in the `projectide-execution/1` envelope.
The execution runner is a local subprocess launched with explicit arguments.
The runner owns engine execution and validation. The preview owns rendering
and writes only the explicitly selected new report file. The report is static
HTML and can contain source excerpts. It opens from disk without an application
server, database, product route, or deployment configuration.

Run the focused preview checks from the Coglatas root. A stub subprocess checks
the exact request text and exercises both report outcomes and failure handling.

```sh
python3 -B -m unittest discover -s tools/projectide-preview -v
```
