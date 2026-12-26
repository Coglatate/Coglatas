"""Bridge an authenticated PR projection to guarded classification.

The caller must authenticate the original bytes, persist the projection and
delivery digest, serialize writes, and fence uncertain outcomes. This module is
not a webhook receiver and does not establish those properties on its own.
"""
from copy import deepcopy
from datetime import datetime, timezone

from apply_pr_classification import DEPENDABOT_ID, classification_conflicts, digest, reconcile, reconcile_batch, snapshot
from classify import classify


def reconcile_projection(api, registry, rules, projection, *, event_evidence,
                         expected_main, revision_is_current, paused,
                         record_intent, apply=False, now=None, batch=None):
    """Verify a caller-approved batch or select one candidate for legacy callers.

    The validated projection must be bound to an authenticated delivery by the
    caller. No title or body is used. A new delivery or repair is required for
    additional single-label candidates. Batch selection and quota admission are
    bound to the trusted caller; the event does not supply either.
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
    if batch is not None:
        if not isinstance(batch, dict) or set(batch) != {'additions', 'permitted_labels', 'max_labels'}:
            raise ValueError('exact classification batch policy required')
        return reconcile_batch(
            api, registry, rules, subject, batch['additions'], permitted_labels=batch['permitted_labels'],
            max_labels=batch['max_labels'], admit_operation=record_intent, apply=apply,
            expected_main=expected_main, expected_registry=registry_sha, expected_rules=rules_sha,
            revision_is_current=current_revision, paused=paused, expected_draft=source['draft'])

    before = snapshot(api, subject['number'])
    if (before['id'] != subject['id'] or before['head'] != subject['head']
            or before['draft'] != source['draft']):
        raise ValueError('event identity, head or draft state changed')
    verified = (before['authorId'] == DEPENDABOT_ID and before['authorType'] == 'Bot'
                and before['authorLogin'] == 'dependabot[bot]')
    author = {'metadata_verified': verified, 'type': before['authorType'], 'login': before['authorLogin']}
    proposal = classify(before['paths'], True, author, rules)
    path_candidates = {x['name'] for x in proposal['candidates']}
    names = path_candidates | set(proposal['provenanceCandidates'])
    existing = {name.casefold() for name in before['labels']}
    eligible = []
    for entry in registry.get('labels', []):
        name, namespace = entry.get('name'), entry.get('namespace')
        policy = registry.get('namespacePolicies', {}).get(namespace, {})
        owner = 'verified-dependency-automation' if name == 'automation: dependabot' else 'pr-path-classifier'
        if (isinstance(namespace, str) and name in names and entry.get('lifecycle') == 'active' and entry.get('automationOwner') == owner
                and policy.get('protected') is False and policy.get('autoAssignable') is True
                and 'pull-request' in policy.get('appliesTo', [])
                and name.casefold() not in existing
                and not classification_conflicts(registry, namespace, name, before['labels'], path_candidates)):
            eligible.append(name)
    if not eligible:
        if paused() is not False or current_revision(expected_main) is not True:
            raise ValueError('worker paused or trusted revision changed')
        return {'status': 'no-eligible-candidate', 'number': subject['number']}
    label = sorted(set(eligible))[0]
    return reconcile(api, registry, rules, subject, label, expected_main=expected_main,
                     expected_registry=registry_sha, expected_rules=rules_sha,
                     revision_is_current=current_revision, paused=paused,
                     record_intent=record_intent, apply=apply, expected_draft=source['draft'])
