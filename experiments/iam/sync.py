"""Source positions here are synthetic outbox offsets, never engine revisions."""


def exercise(check, key):
    acknowledged = 0

    def apply(offset, permitted):
        nonlocal acknowledged
        if offset <= acknowledged:
            return "duplicate"
        if offset != acknowledged + 1:
            return "gap"
        allowed, _ = (check(key, ["eligible", "standard", "delegated"])
                      if permitted else check(key, [], remove="delegated"))
        if allowed != permitted:
            raise ValueError("unexpected projection")
        acknowledged = offset
        return "applied"

    def read(required):
        if required != acknowledged:
            return "indeterminate"
        return "allow" if check(key, [])[0] else "deny"

    observed = [apply(1, True), read(1), apply(1, True), apply(3, True),
                read(2), apply(2, False), apply(1, True), read(2)]
    if observed != ["applied", "allow", "duplicate", "gap", "indeterminate",
                    "applied", "duplicate", "deny"]:
        raise ValueError(observed)
    return observed
