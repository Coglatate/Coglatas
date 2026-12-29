"""Bounded state exploration for a single protected write and one authority change."""
from itertools import permutations

# Synthetic project creation: actor is initially eligible in every case.
# Values are initial and final authority paths. Membership and lifecycle veto both.
CASES = {
    "membership": ("grant", None),
    "archive": ("owner", None),
    "revocation": ("grant", None),
    "role": ("manager", None),
    "ownership": ("owner", None),
    "expiry": ("grant", None),
    "survivor": ("grant+owner", "owner"),
}


def explore(fence=True, atomic=True):
    checked = errors = 0
    for change, (before, after) in CASES.items():
        for schedule in permutations("RFWC"):  # read, fence, writer, commit
            if schedule.index("R") > schedule.index("F") or schedule.index("F") > schedule.index("C"):
                continue
            # Writers cannot commit under the held lock. Time can still pass.
            if fence and change != "expiry" and "FWC" in "".join(schedule):
                continue
            for rollback in (False, True):
                authority = before
                for event in schedule:
                    if event == "R":
                        allowed = bool(authority)
                    if event == "W":
                        authority = after
                    if event == "F":
                        if fence:
                            allowed = bool(authority)
                    if event == "C":
                        write = allowed and not rollback
                        audit = write if atomic else allowed
                        outbox = write
                        # Independent oracle: only the surviving path permits a
                        # post-change write. Expiry samples time at the fence.
                        observed = "F" if change == "expiry" else "C"
                        expected = not rollback and (
                            schedule.index(observed) < schedule.index("W") or change == "survivor"
                        )
                        errors += (write, audit, outbox) != (expected,) * 3
                        checked += 1
    return checked, errors


if __name__ == "__main__":
    for title, options in [("candidate", {}), ("stale", {"fence": False}), ("split", {"atomic": False})]:
        count, errors = explore(**options)
        print(title, count, "histories,", errors, "violations")
        if not count or bool(errors) != bool(options):
            raise AssertionError(title)
