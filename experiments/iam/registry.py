"""Review-only catalog. Never issues or imports grants."""
from dataclasses import asdict, dataclass
from enum import Enum
from pathlib import Path
import json
import re


class Kind(str, Enum):
    ACTION = "action"
    CAPABILITY = "capability"
    ROLE = "role"
    RELATIONSHIP = "relationship"
    CONDITION = "condition"
    SERVICE = "service"
    LEGACY = "compatibility"


class Scope(str, Enum):
    TENANT = "tenant"
    WORKSPACE = "workspace"
    PROJECT = "project"


@dataclass(frozen=True)
class Entry:
    key: str
    kind: Kind
    scopes: tuple[Scope, ...]
    owner: str
    lifecycle: str = "observed"
    assignable: bool = False
    redelegable: bool = False


T, W, P = Scope
CATALOG = (
    Entry("workspace.create", Kind.CAPABILITY, (T,), "Workspaces"),
    Entry("project.create", Kind.CAPABILITY, (T, W), "Projects"),
    Entry("project.visibility.manage", Kind.CAPABILITY, (T, W), "Projects"),
    Entry("survey.own.author", Kind.CAPABILITY, (W,), "Forms"),
    *(Entry(key, Kind.CAPABILITY, (W,), "SurveyManagement")
      for key in ("survey.manage", "survey.questions.edit", "survey.retention.manage",
                  "presentation.assign", "feedback.invite.approve", "feedback.read.managed",
                  "feedback.moderate", "feedback.submission.void", "feedback.export.aggregate", "feedback.export.detail")),
    *(Entry("audit." + name, Kind.CAPABILITY, (T,), "Audit")
      for name in ("view", "review", "approve", "export", "sensitive_metadata.view")),
    Entry("realtime.outbox.replay", Kind.CAPABILITY, (T,), "Realtime"),
    Entry("project.create", Kind.ACTION, (W,), "Projects"),
    Entry("workspace.owner", Kind.ROLE, (W,), "Workspaces"),
    Entry("group.manager", Kind.RELATIONSHIP, (W,), "Groups"),
    Entry("project.visibility.nondefault", Kind.CONDITION, (W,), "Projects"),
    Entry("notification.deliver", Kind.SERVICE, (T,), "Notifications", "proposed"),
    Entry("project.unscoped.create", Kind.LEGACY, (T,), "Projects", "disabled"),
)


def index(entries):
    result = {}
    for entry in entries:
        identity = entry.kind, entry.key
        if (identity in result or not re.fullmatch(r"[a-z][a-z0-9_.]*", entry.key)
                or not entry.owner or not isinstance(entry.kind, Kind)
                or not entry.scopes or len(set(entry.scopes)) != len(entry.scopes)
                or any(not isinstance(scope, Scope) for scope in entry.scopes)
                or entry.lifecycle not in {"observed", "disabled", "proposed"}
                or entry.assignable or entry.redelegable):
            raise ValueError(identity)
        result[identity] = entry
    return result


def snapshot(entries):
    return json.dumps([asdict(entry) for _, entry in sorted(index(entries).items())],
                      indent=2, sort_keys=True) + "\n"


if __name__ == "__main__":
    from dataclasses import replace
    root = Path(__file__).resolve().parents[2]
    evaluator = root / "src/Coglatas.Application/Tenancy/CapabilityGrantEvaluator.cs"
    keys = re.findall(r'public const string \w+ = "([^"]+)";', evaluator.read_text())
    assert sorted(keys) == sorted(e.key for e in CATALOG if e.kind == Kind.CAPABILITY and e.owner != "SurveyManagement")
    forms = root / "src/Coglatas.Application/Forms/SurveyManagement"
    sources = "\n".join(p.read_text(encoding="utf-8-sig") for p in sorted(forms.glob("*.cs")))
    for entry in CATALOG:
        if entry.owner == "SurveyManagement":
            assert f'"{entry.key}"' in sources, entry.key
    assert snapshot(CATALOG) == snapshot(reversed(CATALOG))
    assert (Kind.CAPABILITY, "unknown") not in index(CATALOG)
    for invalid in (CATALOG[0], replace(CATALOG[0], key="new", assignable=True),
                    replace(CATALOG[0], key="BAD"), replace(CATALOG[0], key="new", scopes=())):
        try:
            index((*CATALOG, invalid))
        except ValueError:
            continue
        raise AssertionError(invalid)
    print(snapshot(CATALOG), end="")
