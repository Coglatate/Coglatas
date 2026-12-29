#!/usr/bin/env python3
"""Offline issue-triage projection; no commands, credentials, or mutations."""
from dataclasses import dataclass
from typing import Literal

Decision = Literal['started', 'changes-requested', 're-review', 'approved', 'completed', 'deferred', 'not-required']
DECISIONS = {'started', 'changes-requested', 're-review', 'approved', 'completed', 'deferred', 'not-required'}


@dataclass(frozen=True)
class IssueEvidence:
    is_open: bool
    is_new: bool
    authorized_reviewer_assigned: bool | None
    triage_pending: bool | None
    decision: Decision | None
    decision_authorized: bool
    decision_current: bool | None


@dataclass(frozen=True)
class IssueResult:
    state: str | None
    categories: tuple[str, ...]
    statuses: tuple[str, ...]
    attention: tuple[str, ...]
    reason: str


def evaluate_issue(evidence: IssueEvidence) -> IssueResult:
    if not isinstance(evidence, IssueEvidence):
        raise ValueError('expected IssueEvidence')
    if any(type(value) is not bool for value in (evidence.is_open, evidence.is_new, evidence.decision_authorized)):
        raise ValueError('lifecycle and authorization flags must be boolean')
    if any(value is not None and type(value) is not bool for value in
           (evidence.authorized_reviewer_assigned, evidence.triage_pending, evidence.decision_current)):
        raise ValueError('optional evidence flags must be boolean or unknown')
    if evidence.decision is not None and evidence.decision not in DECISIONS:
        raise ValueError('invalid decision')
    if not evidence.is_open:
        return IssueResult(None, (), (), (), 'Closed issues do not have an active review obligation.')
    if evidence.is_new and evidence.decision is not None:
        return IssueResult(None, (), (), ('review-attention: reconciliation-required',), 'New issue and prior decision evidence conflict.')
    if evidence.is_new:
        attention = ()
        if evidence.authorized_reviewer_assigned is False:
            attention = ('review-attention: unassigned',)
        elif evidence.authorized_reviewer_assigned is None:
            attention = ('review-attention: reconciliation-required',)
        return IssueResult('review: required', ('review-type: triage',), ('status: needs-triage',), attention,
                           'A newly opened issue requires initial triage.')
    if evidence.decision is None or not evidence.decision_authorized or evidence.decision_current is None:
        return IssueResult(None, (), (), ('review-attention: reconciliation-required',),
                           'Authorized current issue review evidence is unavailable.')
    if evidence.decision_current is False:
        return IssueResult('review: re-review-required', (), (), (),
                           'Trusted evidence says the prior authorized decision is no longer current.')
    states = {'started': 'review: in-progress', 'changes-requested': 'review: changes-requested',
              're-review': 'review: re-review-required', 'approved': 'review: approved',
              'completed': 'review: completed', 'deferred': 'review: deferred', 'not-required': 'review: not-required'}
    attention = []
    if evidence.decision == 'changes-requested':
        attention.append('review-attention: awaiting-author')
    if evidence.triage_pending is None:
        attention.append('review-attention: reconciliation-required')
    categories = ('review-type: triage',) if evidence.triage_pending else ()
    statuses = ('status: needs-triage',) if evidence.triage_pending else ()
    return IssueResult(states[evidence.decision], categories, statuses, tuple(attention),
                       'The trusted adapter supplied an authorized, current issue review decision.')
