#!/usr/bin/env python3
"""Calculate a review deadline from trusted obligation evidence and policy."""
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

KINDS = {'initial-issue-triage', 'initial-pr-review', 're-review', 'review-request'}
PRIORITIES = {'p0', 'p1', 'p2', 'p3', 'p4'}


@dataclass(frozen=True)
class DeadlineResult:
    status: str
    deadline_utc: str | None
    deadline_local: str | None
    reason: str


def validate_policy(policy):
    if not isinstance(policy, dict) or policy.get('schemaVersion') != 1 or policy.get('status') not in ('proposed', 'active'):
        raise ValueError('invalid review deadline policy')
    if policy.get('timeBasis') != 'calendar-hours':
        raise ValueError('only elapsed calendar hours are supported')
    try:
        zone = ZoneInfo(policy['timeZone'])
    except (KeyError, TypeError, ZoneInfoNotFoundError, ValueError) as error:
        raise ValueError('invalid IANA time zone') from error
    hours, overrides = policy.get('hours'), policy.get('priorityOverrides')
    if not isinstance(hours, dict) or set(hours) != KINDS or not isinstance(overrides, dict) or not set(overrides) <= PRIORITIES:
        raise ValueError('invalid obligation kinds or priority overrides')
    if any(type(value) not in (int, float) or not 0 < value <= 8760 for value in list(hours.values()) + list(overrides.values())):
        raise ValueError('deadline hours must be positive and at most 8760')
    return zone


def calculate(policy, *, kind, start, now, is_open, is_draft, is_deferred, priority=None):
    zone = validate_policy(policy)
    if kind not in KINDS or priority not in PRIORITIES | {None}:
        raise ValueError('invalid obligation kind or priority')
    if any(type(flag) is not bool for flag in (is_open, is_draft, is_deferred)):
        raise ValueError('lifecycle flags must be boolean')
    if not is_open or is_draft or is_deferred:
        return DeadlineResult('excluded', None, None, 'Closed, draft, or deferred work is excluded.')
    if start is None:
        return DeadlineResult('unknown', None, None, 'The current obligation start time is unavailable.')
    if not isinstance(start, datetime) or not isinstance(now, datetime):
        raise ValueError('timestamps must be datetime values')
    if start.utcoffset() is None or now.utcoffset() is None:
        raise ValueError('timestamps must be timezone-aware')
    start_utc, now_utc = start.astimezone(timezone.utc), now.astimezone(timezone.utc)
    if start_utc > now_utc:
        return DeadlineResult('unknown', None, None, 'The obligation start is in the future.')
    hours = policy['priorityOverrides'].get(priority, policy['hours'][kind])
    deadline = start_utc + timedelta(hours=hours)
    status = 'overdue' if now_utc > deadline else 'active'
    return DeadlineResult(status, deadline.isoformat(), deadline.astimezone(zone).isoformat(),
                          'Elapsed calendar hours were evaluated; no notifications or labels were changed.')
