#!/usr/bin/env python3
"""Pure, non-authoritative projection of normalized pull-request review evidence.

No GitHub access or label writes are performed. A future trusted adapter must
supply complete, current native evidence and policy evaluation; this module does
not prove reviewer eligibility, branch protection, or merge eligibility.
"""
from dataclasses import dataclass
from datetime import datetime
from typing import Literal

Decision = Literal['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED', 'COMMENTED']
Policy = Literal['satisfied', 'unsatisfied', 'unknown']


@dataclass(frozen=True)
class Review:
    id: int
    reviewer: str
    decision: Decision
    submitted_at: datetime
    commit_sha: str
    # True only when the adapter has proven a subsequent change since this review.
    changes_since_review: bool | None
    # Determined by the trusted policy adapter, not by the reviewer's claim.
    eligible: bool | None


@dataclass(frozen=True)
class Evidence:
    is_open: bool
    is_draft: bool
    author: str
    head_sha: str
    reviews: tuple[Review, ...]
    requested_reviewers: tuple[str, ...]
    requested_teams: tuple[str, ...]
    unresolved_threads: int | None
    reviews_complete: bool
    requests_complete: bool
    threads_complete: bool
    policy: Policy
    authorized_exemption: bool = False


@dataclass(frozen=True)
class Result:
    state: str | None
    attention: tuple[str, ...]
    reason: str


def evaluate(evidence: Evidence) -> Result:
    """Return a projection; None means do not infer or write a primary state."""
    if not isinstance(evidence, Evidence):
        raise ValueError('expected Evidence')
    if not isinstance(evidence.is_open, bool) or not isinstance(evidence.is_draft, bool):
        raise ValueError('lifecycle flags must be boolean')
    if not evidence.author or not evidence.head_sha or evidence.policy not in ('satisfied', 'unsatisfied', 'unknown'):
        raise ValueError('invalid author, head, or policy state')
    if any(not isinstance(flag, bool) for flag in (evidence.reviews_complete, evidence.requests_complete,
                                                     evidence.threads_complete, evidence.authorized_exemption)):
        raise ValueError('coverage and exemption flags must be boolean')
    if evidence.unresolved_threads is not None and (type(evidence.unresolved_threads) is not int or evidence.unresolved_threads < 0):
        raise ValueError('invalid unresolved thread count')
    if evidence.threads_complete and evidence.unresolved_threads is None:
        raise ValueError('complete thread evidence needs a count')
    if any(not isinstance(name, str) or not name for name in evidence.requested_reviewers + evidence.requested_teams):
        raise ValueError('invalid reviewer or team request')
    ids = set()
    for review in evidence.reviews:
        if not isinstance(review, Review) or type(review.id) is not int or review.id <= 0 or review.id in ids:
            raise ValueError('invalid or duplicate review id')
        ids.add(review.id)
        if not review.reviewer or not review.commit_sha or review.decision not in ('APPROVED', 'CHANGES_REQUESTED', 'DISMISSED', 'COMMENTED'):
            raise ValueError('invalid review')
        if not isinstance(review.submitted_at, datetime) or review.submitted_at.tzinfo is None or review.submitted_at.utcoffset() is None:
            raise ValueError('review timestamps must be timezone-aware')
        if review.changes_since_review is not None and not isinstance(review.changes_since_review, bool):
            raise ValueError('invalid change evidence')
        if review.eligible is not None and not isinstance(review.eligible, bool):
            raise ValueError('invalid reviewer eligibility')
    if not evidence.is_open:
        return Result(None, (), 'Closed items are outside the active review projection.')
    if evidence.authorized_exemption:
        return Result('review: not-required', (), 'An authorized exemption was supplied by the trusted adapter.')
    if evidence.is_draft:
        return Result('review: deferred', (), 'Draft review is deferred under this policy.')
    attention = set()
    if not evidence.threads_complete:
        attention.add('review-attention: reconciliation-required')
    elif evidence.unresolved_threads:
        attention.add('review-attention: unresolved-conversations')
    requested = bool(evidence.requested_reviewers or evidence.requested_teams)
    if requested and evidence.requests_complete:
        attention.add('review-attention: outstanding-request')
    if not evidence.reviews_complete or not evidence.requests_complete:
        attention.add('review-attention: reconciliation-required')
        return Result(None, tuple(sorted(attention)), 'Review or request evidence is incomplete.')
    # COMMENTED does not supersede a substantive decision. A dismissed decision
    # supersedes that reviewer's prior decision, but is not an approval.
    latest = {}
    substantive_counts = {}
    for review in sorted(evidence.reviews, key=lambda r: (r.submitted_at, r.id)):
        if review.reviewer.casefold() != evidence.author.casefold() and review.decision != 'COMMENTED':
            reviewer = review.reviewer.casefold()
            substantive_counts[reviewer] = substantive_counts.get(reviewer, 0) + 1
            latest[reviewer] = review
    if any(r.decision == 'DISMISSED' and substantive_counts[reviewer] > 1 for reviewer, r in latest.items()):
        attention.add('review-attention: reconciliation-required')
        return Result(None, tuple(sorted(attention)), 'A dismissal with prior decisions needs native review-history reconciliation.')
    if any(r.eligible is None and r.decision != 'DISMISSED' for r in latest.values()):
        attention.add('review-attention: reconciliation-required')
        return Result(None, tuple(sorted(attention)), 'Reviewer eligibility is unknown.')
    decisions = [r for r in latest.values() if r.eligible is True]
    changes = [r for r in decisions if r.decision == 'CHANGES_REQUESTED']
    approvals = [r for r in decisions if r.decision == 'APPROVED']
    if any(r.commit_sha != evidence.head_sha and r.changes_since_review is True for r in approvals):
        attention.add('review-attention: stale-approval')
    if changes:
        if all(r.changes_since_review is True for r in changes):
            return Result('review: re-review-required', tuple(sorted(attention)), 'Subsequent changes require review of outstanding decisions.')
        if any(r.changes_since_review is None for r in changes):
            attention.add('review-attention: reconciliation-required')
        attention.add('review-attention: awaiting-author')
        return Result('review: changes-requested', tuple(sorted(attention)), 'An effective changes-requested review remains.')
    if evidence.policy == 'unknown':
        attention.add('review-attention: reconciliation-required')
        return Result(None, tuple(sorted(attention)), 'Review policy evidence is unavailable; approval cannot be inferred.')
    if requested:
        return Result('review: pending', tuple(sorted(attention)), 'At least one review request is outstanding.')
    if approvals and evidence.policy == 'satisfied':
        if not evidence.threads_complete:
            return Result(None, tuple(sorted(attention)), 'Thread evidence is incomplete; approval cannot be inferred.')
        return Result('review: approved', tuple(sorted(attention)), 'A review and trusted policy evaluation support approval.')
    if not approvals:
        attention.add('review-attention: unassigned')
    if evidence.policy == 'unsatisfied':
        attention.add('review-attention: required-review-missing')
    return Result('review: required', tuple(sorted(attention)), 'Review evidence or policy requirements remain outstanding.')
