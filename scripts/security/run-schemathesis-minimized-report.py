#!/usr/bin/env python3
"""Keep response bodies out of the pinned Schemathesis NDJSON report."""

from copy import copy
from importlib.metadata import version

from schemathesis.cli import schemathesis
from schemathesis.core.transport import Response
from schemathesis.reporting import ndjson


def run() -> None:
    if version("schemathesis") != "4.25.2":
        raise SystemExit("SEC-04 NDJSON minimization requires Schemathesis 4.25.2")

    serialize = ndjson.serialize

    def serialize_without_response_body(value, *, sanitization=None):
        if isinstance(value, Response):
            # The published evidence already redacts this field. Copy only at
            # report serialization so the contract checks keep the original.
            value = copy(value)
            value.content = b""
        return serialize(value, sanitization=sanitization)

    ndjson.serialize = serialize_without_response_body
    try:
        schemathesis()
    finally:
        ndjson.serialize = serialize


if __name__ == "__main__":
    run()
