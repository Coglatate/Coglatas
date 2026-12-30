"""Resolve the explicitly permitted issue/PR owner pair without broadening it."""


def is_owner(entry, owner):
    if (not isinstance(entry, dict) or not isinstance(entry.get('name'), str)
            or not isinstance(owner, str)):
        return False
    allowed = {'review: required': 'initial-issue-triage',
               'review-type: triage': 'initial-issue-triage',
               'status: needs-triage': 'initial-issue-triage',
               'review-attention: outstanding-request': 'review-request-attention',
               'review-attention: unresolved-conversations': 'review-thread-attention'}
    # Preserve the established single-owner interface for existing adapters.
    if entry.get('automationOwner') == owner == allowed.get(entry.get('name')):
        return True
    owners = entry.get('automationOwners')
    return (entry.get('name') == 'review: required'
            and entry.get('automationOwner') == 'initial-issue-triage'
            and owner == 'initial-pr-triage'
            and isinstance(owners, list) and len(owners) == 2
            and all(isinstance(value, str) for value in owners)
            and set(owners) == {'initial-issue-triage', 'initial-pr-triage'})
