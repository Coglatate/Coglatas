#!/usr/bin/env bash
# Shared fail-closed process orchestration for CI lanes.
set -Eeuo pipefail

declare -a CI_PARALLEL_NAMES=()
declare -a CI_PARALLEL_PIDS=()
declare -a CI_PARALLEL_LOGS=()
declare -a CI_PARALLEL_STREAM_PIDS=()
declare -a CI_PARALLEL_STREAM_DIRS=()
CI_PARALLEL_EVIDENCE_DIR=""
CI_PARALLEL_EVIDENCE_HELPER=""

# Only the frontend entry point opts in. Security callers retain their original
# process/trap path and never acquire an evidence writer or extra subprocess.
ci_parallel_enable_evidence() {
  [[ -z "$CI_PARALLEL_EVIDENCE_DIR" && ${#CI_PARALLEL_PIDS[@]} == 0 ]] || return 1
  CI_PARALLEL_EVIDENCE_HELPER="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/frontend_lane_evidence.py"
  CI_PARALLEL_EVIDENCE_DIR="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/coglatas-frontend-lanes.XXXXXXXX")"
  if ! python3 -B "$CI_PARALLEL_EVIDENCE_HELPER" prepare "$CI_PARALLEL_EVIDENCE_DIR"; then
    ci_parallel_cleanup_evidence
    return 1
  fi
}

ci_parallel_cleanup_evidence() {
  if [[ -n "$CI_PARALLEL_EVIDENCE_DIR" ]]; then
    rm -rf -- "$CI_PARALLEL_EVIDENCE_DIR"
  fi
}

ci_parallel_finish_evidence() {
  local status="$1" name="$2"
  trap - EXIT
  if python3 -B "$CI_PARALLEL_EVIDENCE_HELPER" finish "$CI_PARALLEL_EVIDENCE_DIR" "$name" "$status"; then
    :
  elif (( status == 0 )); then
    status=1
  fi
  # A failed writer never turns the original child failure into success.
  exit "$status"
}

ci_parallel_run_timed() {
  local lane_name="$1"
  shift
  python3 -B "$CI_PARALLEL_EVIDENCE_HELPER" begin "$CI_PARALLEL_EVIDENCE_DIR" "$lane_name"
  trap 'ci_parallel_finish_evidence "$?" "$lane_name"' EXIT

  # The command owns its own traps. Its wait includes EXIT cleanup, and the
  # timing supervisor writes completion immediately rather than at log flush.
  (
    trap - EXIT HUP INT TERM
    set -Eeuo pipefail
    "$@"
  ) &
  local command_pid="$!" interrupted=0 status
  trap 'interrupted=129; kill -HUP "$command_pid" 2>/dev/null || true' HUP
  trap 'interrupted=130; kill -INT "$command_pid" 2>/dev/null || true' INT
  trap 'interrupted=143; kill -TERM "$command_pid" 2>/dev/null || true' TERM
  while true; do
    if wait "$command_pid"; then status=0; else status=$?; fi
    # A trapped signal interrupts wait before the command's cleanup finishes.
    if ! kill -0 "$command_pid" 2>/dev/null; then break; fi
  done
  if (( interrupted != 0 )); then status="$interrupted"; fi
  exit "$status"
}

ci_parallel_start() {
  local name="$1"
  shift

  if [[ -n "$CI_PARALLEL_EVIDENCE_DIR" ]]; then
    case "$name" in
      frontend-build|frontend-unit|frontend-static|frontend-storybook|frontend-playwright) ;;
      *) echo "::error::Unknown frontend evidence lane." >&2; return 1 ;;
    esac
    local previous
    for previous in "${CI_PARALLEL_NAMES[@]}"; do
      if [[ "$name" == "$previous" ]]; then
        echo "::error::Duplicate frontend evidence lane." >&2
        return 1
      fi
    done
  fi

  local root="${CI_PARALLEL_LOG_DIR:-${RUNNER_TEMP:-/tmp}/coglatas-parallel}"
  mkdir -p "$root"
  local log="$root/${name}.log"
  local output="$log" stream_pid="" stream_dir=""
  if [[ "${CI_PARALLEL_STREAM:-0}" == 1 ]]; then
    stream_dir="$(mktemp -d "$root/${name}.stream.XXXXXXXX")"
    output="$stream_dir/output.fifo"
    mkfifo "$output"
    python3 -u -c 'import os
import select
import sys
import time
lane, path = sys.argv[1:]
interval = int(os.environ.get("CI_PARALLEL_HEARTBEAT_SECONDS", "30"))
if interval < 1:
    raise SystemExit("CI_PARALLEL_HEARTBEAT_SECONDS must be positive")
started = time.monotonic()
next_heartbeat = started + interval
pending = b""
print(f"[{lane}] started", flush=True)
with open(path, "w", encoding="utf-8") as log:
    while True:
        ready, _, _ = select.select([sys.stdin.buffer], [], [], max(0, next_heartbeat - time.monotonic()))
        if ready:
            chunk = os.read(sys.stdin.fileno(), 65536)
            if not chunk:
                if pending:
                    line = pending.decode("utf-8", errors="replace")
                    log.write(line)
                    print(f"[{lane}] {line}", flush=True)
                break
            pending += chunk
            lines = pending.split(b"\n")
            pending = lines.pop()
            for raw_line in lines:
                line = raw_line.decode("utf-8", errors="replace")
                log.write(line + "\n")
                print(f"[{lane}] {line}", flush=True)
            log.flush()
        if time.monotonic() >= next_heartbeat:
            print(f"[{lane}] running (elapsed {int(time.monotonic() - started)}s)", flush=True)
            next_heartbeat = time.monotonic() + interval
' "$name" "$log" <"$output" &
    stream_pid="$!"
  fi

  (
    set -Eeuo pipefail
    if [[ -n "$CI_PARALLEL_EVIDENCE_DIR" ]]; then
      ci_parallel_run_timed "$name" "$@"
    else
      "$@"
    fi
  ) >"$output" 2>&1 &

  CI_PARALLEL_NAMES+=("$name")
  CI_PARALLEL_PIDS+=("$!")
  CI_PARALLEL_LOGS+=("$log")
  CI_PARALLEL_STREAM_PIDS+=("$stream_pid")
  CI_PARALLEL_STREAM_DIRS+=("$stream_dir")
}

ci_parallel_wait() {
  local failed=0
  local -a statuses=()
  local i rc

  if ((${#CI_PARALLEL_PIDS[@]} == 0)); then
    echo "No parallel CI lanes were selected."
    if [[ -n "$CI_PARALLEL_EVIDENCE_DIR" ]]; then
      if ! python3 -B "$CI_PARALLEL_EVIDENCE_HELPER" publish "$CI_PARALLEL_EVIDENCE_DIR"; then
        ci_parallel_cleanup_evidence
        return 1
      fi
      ci_parallel_cleanup_evidence
    fi
    return 0
  fi

  for i in "${!CI_PARALLEL_PIDS[@]}"; do
    if wait "${CI_PARALLEL_PIDS[$i]}"; then
      rc=0
    else
      rc=$?
      failed=1
    fi
    statuses+=("$rc")
    if [[ -n "${CI_PARALLEL_STREAM_PIDS[$i]}" ]]; then
      if ! wait "${CI_PARALLEL_STREAM_PIDS[$i]}"; then
        echo "::error::Failed to stream ${CI_PARALLEL_NAMES[$i]} output."
        failed=1
      fi
      rm -f -- "${CI_PARALLEL_STREAM_DIRS[$i]}/output.fifo"
      rmdir -- "${CI_PARALLEL_STREAM_DIRS[$i]}"
    fi
  done

  if [[ -n "$CI_PARALLEL_EVIDENCE_DIR" ]]; then
    if ! python3 -B "$CI_PARALLEL_EVIDENCE_HELPER" publish "$CI_PARALLEL_EVIDENCE_DIR" "${statuses[@]}"; then
      failed=1
    fi
    ci_parallel_cleanup_evidence
  fi

  for i in "${!CI_PARALLEL_NAMES[@]}"; do
    if [[ "${CI_PARALLEL_STREAM:-0}" == 1 ]]; then
      echo "${CI_PARALLEL_NAMES[$i]} (exit ${statuses[$i]})"
    else
      echo "::group::${CI_PARALLEL_NAMES[$i]} (exit ${statuses[$i]})"
      cat "${CI_PARALLEL_LOGS[$i]}" || true
      echo "::endgroup::"
    fi
  done

  if ((failed != 0)); then
    echo "::error::One or more parallel CI lanes failed."
    return 1
  fi

  echo "All selected parallel CI lanes passed."
}
