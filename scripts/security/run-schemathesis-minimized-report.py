#!/usr/bin/env python3
"""Limit redundant details in the pinned Schemathesis NDJSON report."""

from copy import copy
from importlib.metadata import version

from schemathesis.cli import schemathesis
from schemathesis.core.transport import Response
from schemathesis.engine import Status
from schemathesis.engine.events import ScenarioFinished
from schemathesis.engine.recorder import ScenarioRecorder
from schemathesis.reporting import ndjson


def run() -> None:
    if version("schemathesis") != "4.25.2":
        raise SystemExit("SEC-04 NDJSON minimization requires Schemathesis 4.25.2")

    serialize = ndjson.serialize
    write_event = ndjson.NdjsonWriter.write_event

    def serialize_without_response_body(value, *, sanitization=None):
        if isinstance(value, Response):
            # The published evidence already redacts this field. Copy only at
            # report serialization so the contract checks keep the original.
            value = copy(value)
            value.content = b""
        return serialize(value, sanitization=sanitization)

    def write_compact_event(writer, event):
        if isinstance(event, ScenarioFinished) and event.status is Status.SUCCESS:
            # The independent execution stream records each request and operation.
            # Keep the native result event and avoid duplicating successful traces.
            event = copy(event)
            event.recorder = ScenarioRecorder(label=event.recorder.label)
        return write_event(writer, event)

    ndjson.serialize = serialize_without_response_body
    ndjson.NdjsonWriter.write_event = write_compact_event
    try:
        schemathesis()
    finally:
        ndjson.NdjsonWriter.write_event = write_event
        ndjson.serialize = serialize


if __name__ == "__main__":
    run()
