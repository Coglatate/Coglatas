#!/usr/bin/env python3
"""Validate the exact AQ receipt in supported Azure Action Run Command responses."""

import json
import re
import sys


class ReceiptError(ValueError):
    """A safe diagnostic that contains no remote response text."""


def require(condition, reason):
    if not condition:
        raise ReceiptError(reason)


def verify_response(response, sha, digest):
    require(re.fullmatch(r"[0-9a-f]{40}", sha), "invalid candidate SHA")
    require(re.fullmatch(r"[0-9a-f]{64}", digest), "invalid bundle digest")
    require(isinstance(response, dict), "response is not an object")
    values = response.get("value")
    require(isinstance(values, list) and values, "missing result entries")

    messages = {}
    allowed = {
        "provisioningstate/succeeded",
        "componentstatus/stdout/succeeded",
        "componentstatus/stderr/succeeded",
    }
    for entry in values:
        require(isinstance(entry, dict), "invalid result entry")
        code = entry.get("code")
        message = entry.get("message")
        require(isinstance(code, str) and isinstance(message, str), "invalid result fields")
        code = code.lower()
        require(code in allowed, "unexpected or unsuccessful result code")
        require(code not in messages, "duplicate result code")
        level = entry.get("level", "Info")
        require(isinstance(level, str) and level.lower() == "info", "non-informational result")
        messages[code] = message.splitlines()

    combined = "provisioningstate/succeeded"
    stdout_code = "componentstatus/stdout/succeeded"
    stderr_code = "componentstatus/stderr/succeeded"
    if combined in messages:
        require(len(messages) == 1, "mixed response layouts")
        lines = messages[combined]
        require(
            lines and lines[0].strip() == "Enable succeeded:",
            "unrecognized combined response header",
        )
        require(lines.count("[stdout]") == 1 and lines.count("[stderr]") == 1,
                "missing or ambiguous stream boundaries")
        begin = lines.index("[stdout]")
        end = lines.index("[stderr]")
        require(begin < end and not any(line.strip() for line in lines[1:begin]),
                "invalid stream boundaries")
        stdout = lines[begin + 1:end]
        stderr = lines[end + 1:]
    else:
        require(stdout_code in messages, "missing successful stdout result")
        stdout = messages[stdout_code]
        stderr = messages.get(stderr_code, [])

    # The receiver emits exactly one receipt on stdout after its VM-side
    # checks and keeps deployment output in a root-only log. It must not be
    # possible to accept a receipt copied into stderr, or a conflicting receipt.
    marker = f"AQ_DEPLOY_OK {sha} {digest}"
    require(not any(line.strip() for line in stderr), "nonempty remote stderr")
    require(stdout.count(marker) == 1, "missing or duplicate exact stdout receipt")
    require(
        sum(line.strip().startswith("AQ_DEPLOY_OK") for line in stdout) == 1,
        "conflicting stdout receipt",
    )


def main():
    if len(sys.argv) != 3:
        print("AQ Run Command acknowledgement rejected: expected SHA and digest.", file=sys.stderr)
        return 1
    try:
        verify_response(json.load(sys.stdin), sys.argv[1], sys.argv[2])
    except ReceiptError as exc:
        print(f"AQ Run Command acknowledgement rejected: {exc}.", file=sys.stderr)
        print("Inspect the VM's root-only receive.log and exact release receipt before retrying.",
              file=sys.stderr)
        return 1
    except (ValueError, UnicodeError):
        print("AQ Run Command acknowledgement rejected: invalid JSON.", file=sys.stderr)
        return 1
    print("AQ Run Command acknowledgement verified.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
