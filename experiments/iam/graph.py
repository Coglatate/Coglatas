"""Disposable hybrid graph trials. Read only exported inputs from stdin."""
import json
import sys
import uuid
from urllib.request import Request, urlopen

RELATIONS = ("eligible", "manager", "delegated", "group_manager", "standard", "visibility")


def project(data):
    # Application-owned scope and fixed-clock checks. Absence never grants.
    if (data["tenant"] == data["workspaceTenant"] and data["tenantActive"]
            and data["userActive"] and data["tenantMember"] and data["workspaceRole"]
            and data["workspaceState"] == "active"):
        yield "eligible"
    if data["workspaceRole"] in ("owner", "admin"):
        yield "manager"
    if any(data[k] in ("active", "starts-now") for k in ("createWorkspace", "createTenant")):
        yield "delegated"
    if data["group"] and data["group"] == data["managedGroup"]:
        yield "group_manager"
    if data["visibility"] == "MembersOnly":
        yield "standard"
    if data["visibilityGrant"] in ("active", "starts-now"):
        yield "visibility"


def post(port, path, **payload):
    request = Request(f"http://127.0.0.1:{port}/{path}", json.dumps(payload).encode(),
                      {"Content-Type": "application/json"})
    if port == 18581:
        request.add_header("Authorization", "Bearer synthetic-lab-only")
    with urlopen(request, timeout=10) as response:
        return json.load(response)


def openfga():
    store = post(18580, "stores", name="iam-lab")["id"]

    def call(path, **payload):
        return post(18580, f"stores/{store}/{path}", **payload)

    def ref(name):
        return {"computedUserset": {"relation": name}}

    def union(*names):
        return {"union": {"child": [ref(n) for n in names]}}

    relations = {r: {"this": {}} for r in RELATIONS}
    relations["create"] = {"intersection": {"child": [
        ref("eligible"), union("manager", "delegated", "group_manager"),
        union("manager", "standard", "visibility")]}}
    metadata = {r: {"directly_related_user_types": [{"type": "user"}]} for r in RELATIONS}
    model = call("authorization-models", schema_version="1.1", type_definitions=[
        {"type": "user"}, {"type": "attempt", "relations": relations,
                           "metadata": {"relations": metadata}}])["authorization_model_id"]

    def check(key, facts):
        def edge(relation):
            return {"object": "attempt:" + key, "relation": relation, "user": "user:actor"}
        if facts:
            call("write", authorization_model_id=model, writes={"tuple_keys": list(map(edge, facts))})
        response = call("check", authorization_model_id=model, tuple_key=edge("create"),
                        consistency="HIGHER_CONSISTENCY")
        return response["allowed"], model
    return check


def spicedb():
    def call(path, **payload):
        return post(18581, "v1/" + path, **payload)

    schema = "definition user {}\ndefinition attempt {\n"
    schema += "".join(f"relation {r}: user\n" for r in RELATIONS)
    schema += "permission create = eligible & (manager + delegated + group_manager) & (manager + standard + visibility)\n}"
    call("schema/write", schema=schema)

    def check(key, facts):
        resource = {"objectType": "attempt", "objectId": key}
        subject = {"object": {"objectType": "user", "objectId": "actor"}}
        updates = [{"operation": "OPERATION_TOUCH", "relationship": {
            "resource": resource, "relation": r, "subject": subject}} for r in facts]
        consistency = {"fullyConsistent": True}
        if updates:
            consistency = {"atLeastAsFresh": call("relationships/write", updates=updates)["writtenAt"]}
        result = call("permissions/check", consistency=consistency, resource=resource,
                      subject=subject, permission="create")
        return {"PERMISSIONSHIP_HAS_PERMISSION": True, "PERMISSIONSHIP_NO_PERMISSION": False}[
            result["permissionship"]], result["checkedAt"]["token"]
    return check


if __name__ == "__main__":
    check = {"openfga": openfga, "spicedb": spicedb}[sys.argv[1]]()
    rows = []
    for row in json.load(sys.stdin):
        allowed, revision = check(uuid.uuid4().hex, list(project(row["inputs"])))
        if type(allowed) is not bool or not revision:
            raise ValueError("invalid decision")
        print(json.dumps({"id": row["id"], "revision": revision}), file=sys.stderr)
        rows.append({"id": row["id"], "outcome": "allow" if allowed else "deny"})
    print(json.dumps(rows))
