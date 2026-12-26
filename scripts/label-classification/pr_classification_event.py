"""Bridge an authenticated PR projection to one guarded classification.

The caller must authenticate the original bytes, persist the projection and
delivery digest, serialize writes, and fence uncertain outcomes. This module is
not a webhook receiver and does not establish those properties on its own.
"""
import re
from copy import deepcopy
from datetime import datetime, timezone

from apply_pr_classification import DEPENDABOT_ID, digest, reconcile, snapshot
from classify import classify


def reconcile_projection(api, registry, rules, projection, *, event_evidence,
                         expected_main, revision_is_current, paused,
                         record_intent, apply=False, now=None):
    """Select at most one approved candidate from fresh native evidence.

    The validated projection must be bound to an authenticated delivery by the
    caller. No title or body is used. A new delivery or repair is required for
    additional candidates.
    """
    if not all(callable(x) for x in (event_evidence, revision_is_current, paused)):
        raise ValueError('trusted controls required')
    if type(apply) is not bool or (apply and not callable(record_intent)):
        raise ValueError('durable intent required')
    event, registry, rules = deepcopy(projection), deepcopy(registry), deepcopy(rules)
    registry_sha, rules_sha = digest(registry), digest(rules)

    def clock():
        return now() if callable(now) else now or datetime.now(timezone.utc)

    source = event_evidence(event, clock())
    subject = {'number': source['number'], 'id': source['node_id'], 'head': source['head']['sha']}

    def current_revision(expected):
        # This guard is called before evidence reads and again immediately
        # before the underlying classifier's single POST.
        event_evidence(event, clock())
        return revision_is_current(expected)

    if paused() is not False or current_revision(expected_main) is not True:
        raise ValueError('worker paused or trusted revision changed')
    before = snapshot(api, subject['number'])
    if (before['id'] != subject['id'] or before['head'] != subject['head']
            or before['draft'] != source['draft']):
        raise ValueError('event identity, head or draft state changed')
    verified = (before['authorId'] == DEPENDABOT_ID and before['authorType'] == 'Bot'
                and before['authorLogin'] == 'dependabot[bot]')
    author = {'metadata_verified': verified, 'type': before['authorType'], 'login': before['authorLogin']}
    proposal = classify(before['paths'], True, author, rules)
    names = {x['name'] for x in proposal['candidates']} | set(proposal['provenanceCandidates'])
    eligible = []
    for entry in registry.get('labels', []):
        name, namespace = entry.get('name'), entry.get('namespace')
        policy = registry.get('namespacePolicies', {}).get(namespace, {})
        owner = 'verified-dependency-automation' if name == 'automation: dependabot' else 'pr-path-classifier'
        if (isinstance(namespace, str) and name in names and entry.get('lifecycle') == 'active' and entry.get('automationOwner') == owner
                and policy.get('protected') is False and policy.get('autoAssignable') is True
                and 'pull-request' in policy.get('appliesTo', [])
                and not any(re.match(r'^' + re.escape(namespace) + r'\s*:', label.strip(), re.IGNORECASE)
                            for label in before['labels'])):
            eligible.append(name)
    if not eligible:
        if paused() is not False or current_revision(expected_main) is not True:
            raise ValueError('worker paused or trusted revision changed')
        return {'status': 'no-eligible-candidate', 'number': subject['number']}
    # Preserve existing component and provenance precedence for mixed changes.
    label = min(eligible, key=lambda name: (name.startswith('area: '), name))
    return reconcile(api, registry, rules, subject, label, expected_main=expected_main,
                     expected_registry=registry_sha, expected_rules=rules_sha,
                     revision_is_current=current_revision, paused=paused,
                     record_intent=record_intent, apply=apply, expected_draft=source['draft'])
