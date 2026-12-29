"""Check review references only. A consumer list is never an authorization policy."""
from registry import Kind, Scope


# Independent review anchors for operations with no delegated key. Absence
# of a key must never make an operation disappear from the review inventory.
PROJECT_READS = {
    "project.history.list": ("workspace", "ProjectReadScope.ListableProjectsFor"),
    "project.readers.current": ("project", "ProjectReadScope.CurrentReaderUserIdsForProject"),
    "task.creation.projects": ("workspace", "ProjectRepository.ListTaskCreationAllowedProjectIdsAsync"),
    "project.list.search": ("workspace", "ProjectRepository.ListVisiblePageAsync"),
}


def validate(entries, rows):
    capabilities = {key: entry for (kind, key), entry in entries.items() if kind == Kind.CAPABILITY}
    refs = {}
    dynamic = []
    seen = set()
    for row in rows:
        name = row["operation"]
        if not name or name in seen or not row["evidence"]:
            raise ValueError(("invalid operation", name))
        seen.add(name)
        raw = row["delegated_keys"]
        if name in PROJECT_READS:
            if (raw or (row["scope"], row["evidence"]) != PROJECT_READS[name]
                    or not row["disclosure"].strip() or not row["conditions"].strip()):
                raise ValueError(("invalid read mapping", name))
        elif name == "grant.issue":
            if raw != "dynamic key parameter" or row["scope"] != "tenant or workspace":
                raise ValueError(name)
            dynamic.append(name)
        elif raw:
            for key in raw.split("|"):
                if key not in capabilities or Scope(row["scope"]) not in capabilities[key].scopes:
                    raise ValueError((name, key, row["scope"]))
                if name in refs.setdefault(key, []):
                    raise ValueError(("duplicate reference", name, key))
                refs[key].append(name)
    if PROJECT_READS.keys() - seen:
        raise ValueError(("missing reads", sorted(PROJECT_READS.keys() - seen)))
    missing = capabilities.keys() - refs.keys()
    if missing or not dynamic:
        raise ValueError(("missing consumers", sorted(missing), dynamic))
    return refs, dynamic
