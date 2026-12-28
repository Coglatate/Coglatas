"""Disposable hybrid graph trials. Read only exported inputs from stdin."""
import json
import sys
import uuid
import os
from http.client import HTTPConnection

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
    headers = {"Content-Type": "application/json"}
    if port == 18581:
        headers["Authorization"] = "Bearer " + os.getenv("IAM_KEY", "synthetic-lab-only")
    elif port != 18580:
        raise ValueError(port)
    connection = HTTPConnection("127.0.0.1", port, timeout=10)
    try:
        connection.request("POST", "/" + path, json.dumps(payload), headers)
        response = connection.getresponse()
        if response.status != 200 and response.status != 201:
            raise RuntimeError((path, response.status))
        if path.endswith("resources"):
            return [json.loads(line)["result"] for line in response if line.strip()]
        return json.load(response)
    finally:
        connection.close()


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

    def check(key, facts, remove=None):
        def edge(relation):
            return {"object": "attempt:" + key, "relation": relation, "user": "user:actor"}
        if remove:
            call("write", authorization_model_id=model, deletes={"tuple_keys": [edge(remove)]})
        if facts:
            call("write", authorization_model_id=model, writes={"tuple_keys": list(map(edge, facts))})
        response = call("check", authorization_model_id=model, tuple_key=edge("create"),
                        consistency="HIGHER_CONSISTENCY")
        return response["allowed"], model
    def lookup():
        result = call("list-objects", authorization_model_id=model, type="attempt",
                      relation="create", user="user:actor", consistency="HIGHER_CONSISTENCY")
        return [item.split(":", 1)[1] for item in result["objects"]]

    def batch(keys):
        checks = [{"tuple_key": {"object": "attempt:" + key, "relation": "create",
                                 "user": "user:actor"}, "correlation_id": key} for key in keys]
        return {key: result["allowed"] for key, result in call(
            "batch-check", authorization_model_id=model, checks=checks,
            consistency="HIGHER_CONSISTENCY")["result"].items()}

    check.lookup = lookup
    check.batch = batch
    return check


def spicedb():
    def call(path, **payload):
        return post(18581, "v1/" + path, **payload)

    schema = "definition user {}\ndefinition attempt {\n"
    schema += "".join(f"relation {r}: user\n" for r in RELATIONS)
    schema += "permission create = eligible & (manager + delegated + group_manager) & (manager + standard + visibility)\n}"
    call("schema/write", schema=schema)

    def check(key, facts, remove=None):
        resource = {"objectType": "attempt", "objectId": key}
        subject = {"object": {"objectType": "user", "objectId": "actor"}}
        updates = [{"operation": "OPERATION_TOUCH", "relationship": {
            "resource": resource, "relation": r, "subject": subject}} for r in facts]
        consistency = {"fullyConsistent": True}
        if remove:
            updates.append({"operation": "OPERATION_DELETE", "relationship": {
                "resource": resource, "relation": remove, "subject": subject}})
        if updates:
            consistency = {"atLeastAsFresh": call("relationships/write", updates=updates)["writtenAt"]}
        result = call("permissions/check", consistency=consistency, resource=resource,
                      subject=subject, permission="create")
        return {"PERMISSIONSHIP_HAS_PERMISSION": True, "PERMISSIONSHIP_NO_PERMISSION": False}[
            result["permissionship"]], result["checkedAt"]["token"]
    subject = {"object": {"objectType": "user", "objectId": "actor"}}

    def lookup():
        result = call("permissions/resources", consistency={"fullyConsistent": True},
                      resourceObjectType="attempt", permission="create", subject=subject)
        return [item["resourceObjectId"] for item in result
                if item["permissionship"] == "LOOKUP_PERMISSIONSHIP_HAS_PERMISSION"]

    def batch(keys):
        items = [dict(resource=dict(objectType="attempt", objectId=k), permission="create",
                      subject=subject) for k in keys]
        pairs = call("permissions/checkbulk", consistency={"fullyConsistent": True}, items=items)["pairs"]
        return {pair["request"]["resource"]["objectId"]:
                {"PERMISSIONSHIP_HAS_PERMISSION": True, "PERMISSIONSHIP_NO_PERMISSION": False}[
                    pair["item"]["permissionship"]] for pair in pairs}

    check.lookup = lookup
    check.batch = batch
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
