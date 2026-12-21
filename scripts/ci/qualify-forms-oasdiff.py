#!/usr/bin/env python3
"""Run the local Forms OpenAPI comparison pilot on a generated contract."""
import argparse
import copy
import json
from pathlib import Path
import subprocess
import tempfile
import time


def reference_names(value):
    if isinstance(value, dict):
        for key, child in value.items():
            if key == "$ref":
                prefix = "#/components/schemas/"
                if not isinstance(child, str) or not child.startswith(prefix) or "/" in child[len(prefix):]:
                    raise ValueError("The Forms pilot accepts only local schema references.")
                yield child[len(prefix):]
            else:
                yield from reference_names(child)
    elif isinstance(value, list):
        for child in value:
            yield from reference_names(child)


def forms_projection(source, path, method):
    operation = source["paths"][path][method]
    schemas = source["components"]["schemas"]
    selected = {}
    pending = list(reference_names(operation))
    while pending:
        name = pending.pop()
        if name in selected:
            continue
        selected[name] = schemas[name]
        pending.extend(reference_names(selected[name]))
    security_schemes = source["components"].get("securitySchemes", {})
    list(reference_names(security_schemes))
    return {
        "openapi": source["openapi"],
        "info": {"title": "Forms comparison pilot", "version": "1"},
        "paths": {path: {method: operation}},
        "components": {"schemas": selected, "securitySchemes": security_schemes},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("oasdiff", type=Path, help="Path to the reviewed local oasdiff executable")
    parser.add_argument("contract", type=Path, help="Generated OpenAPI JSON containing the selected Forms operation")
    parser.add_argument("--workspace-detail", action="store_true", help="Check the optional workspace form description")
    args = parser.parse_args()
    path = "/api/v1/core/workspaces/{workspaceId}/survey-forms/{formId}" if args.workspace_detail else "/api/v1/core/forms"
    method = "get" if args.workspace_detail else "post"
    try:
        projection = forms_projection(json.loads(args.contract.read_text(encoding="utf-8")), path, method)
        breaking = copy.deepcopy(projection)
        additive = copy.deepcopy(projection)
        if args.workspace_detail:
            description = breaking["components"]["schemas"]["AqFormSummary"]["properties"]["description"]
            if set(description["type"]) != {"null", "string"}:
                raise ValueError("Unexpected baseline description type.")
            description["type"] = ["null", "integer"]
            additive["components"]["schemas"]["AqFormSummary"]["properties"]["pilotOptionalText"] = {"type": "string"}
            additive_name, breaking_name = "optional-response", "changed-description-type"
            finding_id, finding_member = "response-property-type-changed", "AqFormSummary]/description"
        else:
            response = breaking["components"]["schemas"]["AqFormCreated"]
            del response["properties"]["id"]
            response["required"].remove("id")
            additive["components"]["schemas"]["AqCreateFormRequest"]["properties"]["pilotOptionalText"] = {"type": "string"}
            additive_name, breaking_name = "optional-request", "removed-response-id"
            finding_id, finding_member = "response-required-property-removed", "AqFormCreated]/id"
    except (OSError, AttributeError, KeyError, TypeError, ValueError) as error:
        print(f"Inconclusive: generated operation or expected schema unavailable ({type(error).__name__}).")
        return 2

    with tempfile.TemporaryDirectory(prefix="coglatas-oasdiff-") as temporary:
        root = Path(temporary)
        baseline = root / "base.json"
        baseline.write_text(json.dumps(projection, sort_keys=True), encoding="utf-8")
        for name, document, exit_code in (
            ("identity", projection, 0),
            (additive_name, additive, 0),
            (breaking_name, breaking, 1),
        ):
            candidate = root / f"{name}.json"
            candidate.write_text(json.dumps(document, sort_keys=True), encoding="utf-8")
            start = time.perf_counter()
            try:
                result = subprocess.run(
                    [str(args.oasdiff.resolve()), "breaking", str(baseline), str(candidate), "--format", "json", "--fail-on", "WARN"],
                    capture_output=True, encoding="utf-8", timeout=30, check=False,
                )
                print(f"{name}: exit={result.returncode}, elapsed={time.perf_counter() - start:.3f}s")
                findings = json.loads(result.stdout or "[]")
            except (OSError, ValueError, subprocess.TimeoutExpired):
                print("Inconclusive: local CLI failed to return a comparison.")
                return 2
            if result.returncode != exit_code or not isinstance(findings, list) or bool(findings) != bool(exit_code):
                print("Unexpected CLI verdict.")
                return 1
            if findings:
                if not any(
                    finding.get("id") == finding_id
                    and finding.get("operation") == method.upper()
                    and finding.get("path") == path
                    and finding_member in finding.get("text", "")
                    for finding in findings
                ):
                    print("Expected client-consumed response property finding missing.")
                    return 1
                print(f"Confirmed {finding_id} for {method.upper()} {path}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
