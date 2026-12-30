#!/usr/bin/env python3
"""Bounded PR-default bridge for an independently authenticated webhook worker.

This module does not authenticate, persist, receive, or schedule webhooks. The
caller must authenticate the original raw bytes, bind the projected payload to
its durable replay record, pin trusted main and registry revisions, and supply
durable audit and pause controls. No PR-controlled code is executed.
"""
import re
from datetime import datetime, timezone

from apply_initial_pr import event_evidence, registered_label, repository, run, snapshot
from preflight_item import prestate
from provision_minimum import fingerprint


CLASSIFICATION_ACTIONS = ('opened', 'ready_for_review', 'reopened', 'synchronize')


def classification_event_evidence(event, now):
    return event_evidence(event, now, allowed_actions=CLASSIFICATION_ACTIONS)


def project_pr_event(payload, *, now=None, classification=False):
    """Discard all unneeded webhook data before a trusted worker persists it.

    This projection does not verify a signature or prove event provenance.
    """
    if not isinstance(payload, dict):
        raise ValueError('invalid webhook payload')
    try:
        repo = payload['repository']
        pr = payload['pull_request']
        result = {
            'action': payload['action'],
            'number': payload['number'],
            'repository': {'id': repo['id'], 'full_name': repo['full_name']},
            'pull_request': {
                'number': pr['number'], 'node_id': pr['node_id'], 'state': pr['state'],
                'draft': pr['draft'], 'updated_at': pr['updated_at'],
                'head': {'sha': pr['head']['sha']}, 'base': {'repo': {'id': pr['base']['repo']['id']}},
            },
        }
    except (KeyError, TypeError) as error:
        raise ValueError('incomplete PR event projection') from error
    validator = classification_event_evidence if classification else event_evidence
    validator(result, now or datetime.now(timezone.utc))
    return result


def reconcile_pr_event(api, registry, payload, *, expected_main, expected_registry,
                       revision_is_current, paused, record_intent, apply=False, now=None):
    """Apply one verified worker projection after policy and write-ahead checks.

    This entry point belongs only behind an authenticated, replay-protected
    worker. Callback assertions are not authentication. The owner of the
    trusted worker must serialize item writes and block uncertain outcomes.
    """
    if (not isinstance(expected_main, str) or not re.fullmatch(r'[0-9a-f]{40}', expected_main)
            or not isinstance(expected_registry, str) or not re.fullmatch(r'[0-9a-f]{64}', expected_registry)
            or not callable(revision_is_current) or not callable(paused)
            or (apply and not callable(record_intent)) or type(apply) is not bool):
        raise ValueError('trusted worker controls are incomplete')
    if fingerprint(registry) != expected_registry:
        raise ValueError('registry revision changed')
    projection = project_pr_event(payload, now=now)

    def guard():
        if paused() is not False or revision_is_current(expected_main) is not True:
            raise ValueError('worker paused or trusted revision changed')
        if fingerprint(registry) != expected_registry:
            raise ValueError('registry revision changed')

    guard()

    def write_ahead(entry):
        # The worker persists this intent in its durable journal before POST.
        record_intent({'mainSha': expected_main, 'registrySha256': expected_registry,
                       'eventSha256': fingerprint(projection),
                       'headSha': projection['pull_request']['head']['sha'],
                       'action': projection['action'], **entry})
        # Persistence can take time. Freshly verify the PR, labels and policy
        # again after it completes; GitHub still offers no atomic label CAS.
        guard()
        source = event_evidence(projection, now or datetime.now(timezone.utc))
        repository(api)
        registered_label(api, registry)
        fresh = prestate(snapshot(api, source))
        if (not fresh['evidenceComplete'] or fresh['nodeId'] != entry['node_id']
                or fresh['number'] != entry['number'] or fresh['labels'] != entry['before']):
            raise ValueError('PR labels or identity changed while intent was persisted')
        guard()

    return run(api, registry, projection, trusted_event=True, apply=apply, now=now,
               audit=write_ahead if apply else None, before_post=guard if apply else None)
