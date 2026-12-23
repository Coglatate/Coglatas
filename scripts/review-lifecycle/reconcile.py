#!/usr/bin/env python3
"""Plan review-label reconciliation without writing to GitHub."""
from dataclasses import dataclass

PRIMARY = frozenset('review: ' + value for value in (
    'required', 'pending', 'in-progress', 'changes-requested', 're-review-required',
    'approved', 'completed', 'deferred', 'not-required'))
ATTENTION = frozenset('review-attention: ' + value for value in (
    'unassigned', 'awaiting-reviewer', 'outstanding-request', 'awaiting-author', 'overdue',
    'stale-approval', 'unresolved-conversations', 'required-review-missing',
    'codeowner-review-missing', 'reviewer-unavailable', 'decision-required', 'reconciliation-required'))
OWNED = PRIMARY | ATTENTION


@dataclass(frozen=True)
class Plan:
    executable: bool
    status: str
    expected_labels: tuple[str, ...]
    add: tuple[str, ...]
    remove: tuple[str, ...]
    reason: str


def validate_labels(labels):
    if not isinstance(labels, (list, tuple)) or any(not isinstance(label, str) or not label for label in labels):
        raise ValueError('labels must be nonempty strings')
    folded = [label.casefold() for label in labels]
    if len(folded) != len(set(folded)):
        raise ValueError('duplicate case-insensitive label names')
    return set(folded)


def plan_reconciliation(current, *, is_open, primary, attention, evidence_complete):
    folded = validate_labels(current)
    if type(is_open) is not bool or type(evidence_complete) is not bool:
        raise ValueError('lifecycle and evidence flags must be boolean')
    if not isinstance(attention, (list, tuple)) or any(not isinstance(value, str) or value not in ATTENTION for value in attention):
        raise ValueError('invalid proposed attention labels')
    if len(attention) != len(set(attention)):
        raise ValueError('duplicate proposed attention labels')
    if primary is not None and primary not in PRIMARY:
        raise ValueError('invalid primary review state')
    expected = tuple(sorted(current, key=str.casefold))
    if not is_open:
        return Plan(False, 'manual-review', expected, (), (), 'Closed-item historical review policy is not established.')
    if not evidence_complete or primary is None:
        return Plan(False, 'unknown', expected, (), (), 'Incomplete evidence cannot authorize a derived-label change.')
    unknown = [name for name in current if name.casefold().startswith(('review: ', 'review-attention: '))
               and name.casefold() not in OWNED]
    if unknown:
        return Plan(False, 'manual-review', expected, (), (), 'Unknown review labels require policy investigation.')
    wanted = set(attention) | {primary}
    add = tuple(sorted(name for name in wanted if name.casefold() not in folded))
    remove = tuple(sorted((name for name in current if name.casefold() in OWNED and name.casefold() not in wanted), key=str.casefold))
    return Plan(False, 'proposed', expected, add, remove,
                'Proposal only; preserve non-owned labels and recheck the full snapshot before any future mutation.')


def snapshot_matches(plan, current):
    """Detect intervening changes; this comparison is not an atomic GitHub write."""
    observed = validate_labels(current)
    return observed == {name.casefold() for name in plan.expected_labels}
