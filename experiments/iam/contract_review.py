"""Bounded static joins. This module cannot evaluate or issue authority."""
from dataclasses import dataclass
import json
from pathlib import Path
import re
import sys

from registry import Kind, Scope

ROOT = Path(__file__).resolve().parents[2]
MIGRATION = ROOT / "docs/migration/avalonia"


@dataclass(frozen=True)
class Handler:
    controller: str
    service: str
    method: str
    projection: str
    audit: str | None


# Join existing local operation names to the reviewed P0 sentinel IDs.
HANDLERS = {
    "project.create-options": Handler("WorkspaceProjects", "Projects/CanonicalProjectCreateService",
                                      "GetCreateOptionsAsync", "ProjectCreateOptions", None),
    "project.create": Handler("WorkspaceProjects", "Projects/CanonicalProjectCreateService",
                              "CreateAsync", "ProjectCreate", "ProjectCreated"),
    "workspace.create": Handler("Workspaces", "Workspaces/WorkspaceService",
                                "CreateAsync", "WorkspaceCreate", "WorkspaceCreated"),
    "task.create": Handler("ProjectTaskCreate", "Projects/CanonicalTaskCreateService",
                           "CreateAsync", "TaskCreate", "TaskCreated"),
}


def sentinels(rows):
    result = {}
    routes = set()
    for row in rows:
        route = row["method"], row["path"]
        if row["id"] in result or route in routes or type(row["anonymous"]) is not bool:
            raise ValueError(("invalid sentinel", row["id"]))
        result[row["id"]] = row
        routes.add(route)
    return result


def evidence(endpoint, handler, read):
    controller = f"src/Coglatas.Web/Controllers/{handler.controller}Controller.cs"
    application = f"src/Coglatas.Application/{handler.service}.cs"
    source = read(controller)
    route = endpoint["path"].lstrip("/").replace("}", ":guid}")
    marker = f'[Http{endpoint["method"].title()}("{route}")]'
    if endpoint["anonymous"] or "[Authorize]" not in source or "[AllowAnonymous]" in source or source.count(marker) != 1:
        raise ValueError(("controller route", endpoint["id"]))
    body = source.split(marker)[1].split("\n    }", 1)[0]
    service = read(application)
    if (f".{handler.method}(" not in body or not re.search(
            rf"public async Task<[^\n]+> {handler.method}\(", service)
            or "CanonicalRedactionProjection.Apply(" not in body
            or not re.search(rf'RedactionProfile\.UiDetail,\s*"{handler.projection}"', body)
            or handler.audit and (f'"{handler.audit}"' not in service or "Idempotency-Key" not in body)):
        raise ValueError(("handler, projection or audit", endpoint["id"]))
    return {"controller": controller, "handler": application + "#" + handler.method,
            "projection": handler.projection, "redaction": "UiDetail", "auditAnchor": handler.audit}


def project_fields(read):
    dto = read("src/Coglatas.Application/Projects/ICanonicalProjectCreateService.cs")
    client = read("frontend/src/app/features/projects/project-create.api.ts")
    result = {}
    for record, interface in (("ProjectCreateOptionsResponse", "ProjectCreateOptions"),
                              ("ProjectCreateGroupOptionResponse", "ProjectCreateGroupOption"),
                              ("CanonicalProjectCreateResponse", "CreatedProjectDto")):
        signature = dto.partition("record " + record + "(")[2].partition(");")[0]
        fields = re.findall(r"\s(\w+)\s*(?=,|$)", signature)
        names = sorted(x[0].lower() + x[1:] for x in fields)
        declaration = client.partition("export interface " + interface + " {")[2].partition("}")[0]
        properties = sorted(re.findall(r"readonly (\w+):", declaration))
        # Angular flattens the envelope request ID for options only.
        expected = names + (["requestId"] if interface == "ProjectCreateOptions" else [])
        if not names or sorted(expected) != properties:
            raise ValueError(("projection field drift", interface))
        result[record] = names
    return result


def project_contributions(entries, rows):
    create = "project.create"
    visibility = "project.visibility.manage"
    for key in (create, visibility):
        entry = entries.get((Kind.CAPABILITY, key))
        if not entry or set(entry.scopes) != {Scope.TENANT, Scope.WORKSPACE}:
            raise ValueError(("unsupported contribution", key))
    for name in ("project.create-options", create):
        if rows[name]["scope"] != "workspace" or rows[name]["delegated_keys"].split("|") != [create, visibility]:
            raise ValueError(("project contribution mapping", name))
    # WPC-DEC-031 review expectations, independent of the production implementation.
    return [{"assignment": scope, "role": role, "contributes": keys}
            for scope, keys in (("workspace", [create, visibility]), ("boundGroup", [create]))
            for role in ("Owner", "Admin")]


def review(entries, operations, openapi=None):
    def read(path):
        return (ROOT / path).read_text(encoding="utf-8-sig")

    policy = json.loads(read(MIGRATION / "p0-api-boundary.json"))
    p0 = sentinels(json.loads(read(MIGRATION / "p0-operation-inventory.json"))["operations"])
    if p0 != sentinels(policy["requiredOperations"]):
        raise ValueError("P0 sentinel drift")
    rows = {row["operation"]: row for row in operations}
    if rows.keys() & p0.keys() != HANDLERS.keys():
        raise ValueError("P0 join requires review")
    if (rows["task.create"]["scope"] != "project" or rows["task.create"]["delegated_keys"]
            or rows["workspace.create"]["scope"] != "tenant"
            or rows["workspace.create"]["delegated_keys"] != "workspace.create"):
        raise ValueError("invalid creation scope or capability")
    if any(not row[name].strip() for row in operations
           for name in ("actor", "authority", "scope", "conditions", "disclosure", "effects", "evidence")):
        raise ValueError("missing operation metadata")
    routes = {}
    for name, handler in HANDLERS.items():
        routes[name] = {**p0[name], **evidence(p0[name], handler, read),
                        "scope": rows[name]["scope"], "disclosure": rows[name]["disclosure"]}
    if openapi:
        scripts = str(ROOT / "scripts/ci")
        if scripts not in sys.path:
            sys.path.insert(0, scripts)
        from verify_av_mig_contract_boundary import verify_operation_inventory, verify_anonymous_openapi_allowlist
        document = json.loads(openapi.read_text(encoding="utf-8-sig"))
        if not document["openapi"].startswith(policy["openapi"]["requiredVersionPrefix"]):
            raise ValueError("OpenAPI version drift")
        verify_operation_inventory(document, policy, ROOT)
        verify_anonymous_openapi_allowlist(document, policy)
        for route in routes.values():
            operation = document["paths"][route["path"]][route["method"]]
            route["operationId"] = operation.get("operationId")
    return {
        "status": "review-only", "openApiInventory": "checked" if openapi else "not-verified",
        "sentinelCount": len(p0), "routes": routes,
        "unjoinedOperations": sorted(rows.keys() - routes.keys()),
        "unjoinedSentinels": sorted(p0.keys() - routes.keys()),
        "projectResponseFields": project_fields(read),
        "expectedProjectContributions": project_contributions(entries, rows),
        "observedScopes": {key: sorted(s.value for s in entry.scopes)
                           for (kind, key), entry in entries.items() if kind == Kind.CAPABILITY},
        "coverage": {name: {field: row[field] for field in ("scope", "conditions", "disclosure", "effects", "open")}
                     for name, row in rows.items()},
    }
