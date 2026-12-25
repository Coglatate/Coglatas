"""Fail-closed eligibility for rollback of existing migration receipts.

Existing receipts record intended and observed label states, but cannot prove
who added or subsequently re-added a label. No current registry policy or
authenticated adoption evidence establishes exclusive ownership. Accordingly
this module never authorizes removal; it is not a rollback executor.
"""


def assess_receipt(records):
    """Return explicit skips for observed writes without treating them as owned."""
    if not isinstance(records, list) or any(not isinstance(record, dict) for record in records):
        raise ValueError('invalid receipt records')
    skips = []
    for record in records:
        if record.get('event') != 'write-started':
            continue
        number, labels = record.get('number'), record.get('intendedAdditions')
        if (type(number) is not int or number <= 0 or not isinstance(labels, list) or not labels
                or any(not isinstance(label, str) or not label for label in labels)
                or len(set(labels)) != len(labels)):
            raise ValueError('invalid write intent')
        for label in labels:
            skips.append({'number': number, 'label': label, 'reason': 'attribution-unverified'})
    return {'removals': [], 'skipped': skips,
            'requirement': 'A reviewed exclusive-ownership policy and independently authenticated adoption evidence are required before considering removal.'}
