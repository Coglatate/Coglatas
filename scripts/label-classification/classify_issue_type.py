#!/usr/bin/env python3
"""Conservative, offline projection of verified native issue type evidence."""

TYPE_MAP = {'Bug': 'type: bug', 'Feature': 'type: feature'}


def classify_issue_type(native_type, *, verified, labels_complete, current_labels):
    """Propose one type without overwriting a potentially manual classification.

    A caller must independently verify the type and provide the complete current
    label set. This function never calls GitHub or authorizes a label change.
    """
    if type(verified) is not bool or type(labels_complete) is not bool:
        raise ValueError('verification and completeness flags must be boolean')
    if native_type is not None and not isinstance(native_type, str):
        raise ValueError('native_type must be a string or null')
    if not isinstance(current_labels, list) or any(not isinstance(x, str) for x in current_labels):
        raise ValueError('current_labels must be a list of strings')
    if not labels_complete:
        return {'candidate': None, 'attention': True, 'reason': 'current labels incomplete'}
    if not verified or native_type is None:
        return {'candidate': None, 'attention': True, 'reason': 'native issue type unavailable or unverified'}
    candidate = TYPE_MAP.get(native_type)
    if candidate is None:
        return {'candidate': None, 'attention': True, 'reason': 'native issue type has no established mapping'}
    if any(x.strip().casefold() in {'bug', 'enhancement', 'feature'} for x in current_labels):
        return {'candidate': None, 'attention': True, 'reason': 'legacy type classification requires review'}
    # Noncanonical spacing is still evidence of a human type classification.
    # Preserve it for review instead of silently supplementing it.
    existing = {x.strip().casefold() for x in current_labels
                if x.strip().casefold().split(':', 1)[0].strip() == 'type' and ':' in x}
    if existing - {candidate.casefold()}:
        return {'candidate': None, 'attention': True, 'reason': 'existing type classification requires review'}
    if candidate.casefold() in existing:
        return {'candidate': None, 'attention': False, 'reason': 'classification already present'}
    return {'candidate': candidate, 'attention': False, 'reason': 'verified native issue type: ' + native_type}
