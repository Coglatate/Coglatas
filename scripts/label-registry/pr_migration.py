#!/usr/bin/env python3
"""Bounded, approved additions for open, ready pull requests (policy gated)."""
import argparse
import json
import os
import re
import sys
import uuid
from datetime import datetime, timezone
from functools import partial
from pathlib import Path

from issue_migration import GitHub, execute, resume_cursor
from ownership import is_owner
from preflight_item import compare, prestate
from provision_minimum import REPOSITORY, REPOSITORY_ID, fingerprint
from validate import LABEL_DIR, read_json, validate
import pr_component_migration as component
import pr_technical_migration as technical

ALLOWED = frozenset({'review: required'})


def policy(registry):
    entries = [e for e in registry['labels'] if e['name'] in ALLOWED]
    if registry.get('status') != 'active' or len(entries) != 1:
        raise ValueError('PR migration policy is not active')
    entry = entries[0]
    scope = registry['namespacePolicies'][entry['namespace']]
    if (entry.get('lifecycle') != 'active' or not is_owner(entry, 'initial-pr-triage')
            or scope.get('protected') is not False or 'pull-request' not in scope.get('appliesTo', [])):
        raise ValueError('PR migration ownership or applicability is not approved')


def validate_item(item):
    if not isinstance(item, dict) or set(item) != {'number', 'preState', 'headSha', 'add', 'investigationReasons', 'cardinalityConflicts'}:
        raise ValueError('invalid PR plan item')
    pre = item['preState']
    try:
        source = {'number': pre['number'], 'node_id': pre['nodeId'], 'updated_at': pre['updatedAt'],
                  'state': pre['state'], 'labels': [{'name': x} for x in pre['labels']], 'pull_request': {}}
        if prestate(source) != pre or not pre['evidenceComplete'] or pre['kind'] != 'pull-request' or pre['state'] != 'open':
            raise ValueError('invalid PR pre-state')
    except (KeyError, TypeError) as error:
        raise ValueError('invalid PR pre-state') from error
    if (type(item['number']) is not int or item['number'] != pre['number']
            or not isinstance(item['headSha'], str) or not re.fullmatch(r'[0-9a-f]{40}', item['headSha'])
            or item['add'] != ['review: required']
            or any(re.match(r'^review\s*:', x.strip(), re.IGNORECASE) for x in pre['labels'])
            or not isinstance(item['investigationReasons'], list)
            or any(not isinstance(x, str) or not x for x in item['investigationReasons'])
            or not isinstance(item['cardinalityConflicts'], list)
            or any(not isinstance(x, dict) for x in item['cardinalityConflicts'])):
        raise ValueError('invalid PR classification, head or evidence')


def build_plan(proposal, selections, registry, dispositions):
    policy(registry)
    if not isinstance(proposal, dict) or not isinstance(selections, list) or not selections:
        raise ValueError('invalid proposal or selection')
    digest = proposal.get('proposalSha256')
    if (proposal.get('mode') != 'proposal-only' or proposal.get('executable') is not False
            or not isinstance(digest, str) or fingerprint({k: v for k, v in proposal.items() if k != 'proposalSha256'}) != digest
            or proposal['capture']['repository'] != REPOSITORY or proposal['capture']['repositoryId'] != REPOSITORY_ID
            or proposal['inputDigests']['registrySha256'] != fingerprint(registry)
            or proposal['inputDigests']['dispositionsSha256'] != fingerprint(dispositions)):
        raise ValueError('proposal does not match repository or policy')
    rows = proposal['itemProposal']['items']
    if (not isinstance(rows, list) or len(rows) != proposal['itemProposal']['itemsProcessed']
            or len(rows) != proposal['capture']['issuesAndPullRequests']):
        raise ValueError('invalid proposal coverage')
    index = {}
    for row in rows:
        if not isinstance(row, dict) or type(row.get('number')) is not int or row['number'] in index:
            raise ValueError('invalid or duplicate proposal item')
        index[row['number']] = row
    items = []
    for choice in selections:
        if (not isinstance(choice, dict) or set(choice) != {'number', 'headSha'}
                or type(choice['number']) is not int or choice['number'] not in index):
            raise ValueError('invalid PR selection')
        row = index[choice['number']]
        if row.get('kind') != 'pull-request' or row.get('state') != 'open':
            raise ValueError('selection is not an open PR')
        item = {'number': choice['number'], 'headSha': choice['headSha'], 'preState': row['preState'],
                'add': ['review: required'], 'investigationReasons': row['investigationReasons'],
                'cardinalityConflicts': row['cardinalityConflicts']}
        validate_item(item)
        items.append(item)
    items.sort(key=lambda x: x['number'])
    if len({x['number'] for x in items}) != len(items):
        raise ValueError('duplicate PR selection')
    plan = {'mode': 'human-selected-pr-additions', 'repository': REPOSITORY, 'repositoryId': REPOSITORY_ID,
            'registrySha256': fingerprint(registry), 'dispositionsSha256': fingerprint(dispositions),
            'sourceProposalSha256': digest, 'items': items,
            'limitations': ['Each selection requires human review and exact-plan approval.',
                            'Only open, non-draft PRs with the approved head are eligible.',
                            'Review approval is not inferred; no labels are removed.']}
    plan['planSha256'] = fingerprint(plan)
    return plan


def verify_plan(plan, registry, dispositions, approved_hash):
    policy(registry)
    keys = {'mode', 'repository', 'repositoryId', 'registrySha256', 'dispositionsSha256',
            'sourceProposalSha256', 'items', 'limitations', 'planSha256'}
    if (not isinstance(plan, dict) or set(plan) != keys or plan['mode'] != 'human-selected-pr-additions'
            or plan['repository'] != REPOSITORY or plan['repositoryId'] != REPOSITORY_ID
            or plan['registrySha256'] != fingerprint(registry) or plan['dispositionsSha256'] != fingerprint(dispositions)
            or not isinstance(plan['sourceProposalSha256'], str) or not re.fullmatch(r'[0-9a-f]{64}', plan['sourceProposalSha256'])
            or not isinstance(plan['limitations'], list) or any(not isinstance(x, str) or not x for x in plan['limitations'])
            or not isinstance(plan['items'], list) or not 1 <= len(plan['items']) <= 5000
            or plan['planSha256'] != approved_hash or fingerprint({k: v for k, v in plan.items() if k != 'planSha256'}) != approved_hash):
        raise ValueError('PR plan or exact approval is invalid')
    last = 0
    for item in plan['items']:
        validate_item(item)
        if item['number'] <= last:
            raise ValueError('duplicate or unordered PR')
        last = item['number']


def pr_evidence(item, current):
    pr = current.get('_pr_migration_evidence')
    return (isinstance(pr, dict) and pr.get('number') == item['number']
            and pr.get('node_id') == item['preState']['nodeId'] and pr.get('state') == 'open'
            and pr.get('draft') is False and isinstance(pr.get('head'), dict)
            and pr['head'].get('sha') == item['headSha'])


def matches(item, current):
    return compare(item['preState'], current)['evidenceMatches'] and pr_evidence(item, current)


class PullRequestGitHub(GitHub):
    def issue(self, number):
        current = super().issue(number)
        current['_pr_migration_evidence'] = self.read([f'repos/{REPOSITORY}/pulls/{number}'])
        return current


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--build-plan', action='store_true')
    mode.add_argument('--build-component-plan', action='store_true')
    mode.add_argument('--build-technical-plan', choices=['open', 'closed'])
    mode.add_argument('--apply', action='store_true')
    for flag in ('proposal-file', 'selection-file', 'plan-file', 'receipt-file', 'resume-from', 'stop-file'):
        parser.add_argument('--' + flag, type=Path)
    parser.add_argument('--approve-plan')
    parser.add_argument('--max-items', type=int, default=1)
    args = parser.parse_args()
    try:
        registry, dispositions = read_json(LABEL_DIR / 'registry.json'), read_json(LABEL_DIR / 'legacy-dispositions.json')
        if validate(registry, dispositions, read_json(LABEL_DIR / 'registry.schema.json'), read_json(LABEL_DIR / 'legacy-dispositions.schema.json')):
            raise ValueError('registry validation failed')
        if args.build_plan and args.proposal_file and args.selection_file and not any((args.plan_file, args.receipt_file, args.approve_plan, args.resume_from, args.stop_file)):
            result = build_plan(read_json(args.proposal_file), read_json(args.selection_file), registry, dispositions)
        elif args.build_component_plan and args.selection_file and not any((
                args.proposal_file, args.plan_file, args.receipt_file, args.approve_plan, args.resume_from, args.stop_file)):
            result = component.build_plan(read_json(args.selection_file), registry, dispositions,
                                          read_json(component.CLASSIFIER_DIR / 'rules.json'),
                                          component.ComponentPullRequestGitHub())
        elif args.build_technical_plan and args.selection_file and not any((
                args.proposal_file, args.plan_file, args.receipt_file, args.approve_plan, args.resume_from, args.stop_file)):
            api = technical.TechnicalGitHub(args.build_technical_plan)
            api.repository()
            revision = api.revision()
            selections = read_json(args.selection_file)
            if not isinstance(selections, list) or not 1 <= len(selections) <= technical.MAX_TARGETS:
                raise ValueError('invalid technical selection count')
            if any(not isinstance(choice, dict) or set(choice) != {'number', 'add'} for choice in selections):
                raise ValueError('invalid technical selection fields')
            rows = [{**choice, 'native': api.issue(choice['number'])['_component_native']} for choice in selections]
            result = technical.build_plan(rows, args.build_technical_plan, revision, registry, dispositions,
                                          read_json(component.CLASSIFIER_DIR / 'rules.json'), api.labels())
            if api.revision() != revision:
                raise ValueError('main changed during technical migration planning')
        elif args.apply and args.plan_file and args.receipt_file and args.approve_plan and not any((args.proposal_file, args.selection_file)):
            plan = read_json(args.plan_file)
            component_mode = isinstance(plan, dict) and plan.get('mode') == component.MODE
            technical_mode = isinstance(plan, dict) and plan.get('mode') == technical.MODE
            state = 'open'
            if technical_mode:
                from review_webhook_worker import external_writer_gate

                state = plan['state']
                verifier = partial(technical.verify_plan, rules=read_json(component.CLASSIFIER_DIR / 'rules.json'))
                api = technical.TechnicalGitHub(state, writer_gate=partial(external_writer_gate, include_initial_pr=True))
                item_matches, post_matches = technical.matches, technical.post_matches
            elif component_mode:
                from review_webhook_worker import external_writer_gate

                verifier = partial(component.verify_plan, rules=read_json(component.CLASSIFIER_DIR / 'rules.json'))
                api = component.ComponentPullRequestGitHub(writer_gate=partial(external_writer_gate, include_initial_pr=True))
                item_matches, post_matches = component.matches, component.post_matches
            else:
                verifier, api = verify_plan, PullRequestGitHub()
                item_matches, post_matches = matches, pr_evidence
            verifier(plan, registry, dispositions, args.approve_plan)
            allowed_labels = ({name for item in plan['items'] for name in item['add']}
                              if component_mode or technical_mode else ALLOWED)
            after = resume_cursor([json.loads(line) for line in args.resume_from.read_text(encoding='utf-8').splitlines() if line.strip()], plan, args.approve_plan) if args.resume_from else 0
            execution_id = str(uuid.uuid4())
            descriptor = os.open(args.receipt_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(descriptor, 'w', encoding='utf-8') as stream:
                def emit(entry):
                    stream.write(json.dumps({'recordedAtUtc': datetime.now(timezone.utc).isoformat(), 'executionId': execution_id, **entry}, sort_keys=True) + '\n')
                    stream.flush()
                    os.fsync(stream.fileno())
                def stop_requested():
                    if not args.stop_file:
                        return False
                    if not args.stop_file.parent.is_dir():
                        raise OSError('stop-file directory unavailable')
                    try:
                        args.stop_file.lstat()
                        return True
                    except FileNotFoundError:
                        return False
                result = execute(plan, registry, dispositions, api, args.approve_plan, after, args.max_items, emit, stop_requested,
                                 verifier=verifier, allowed_labels=allowed_labels, kind='pull-request', state=state,
                                 item_matches=item_matches, post_matches=post_matches)
        else:
            raise ValueError('specify build-plan or apply inputs')
        print(json.dumps(result, indent=2, sort_keys=True))
        return 1 if args.apply and result['status'] != 'complete' else 0
    except (OSError, ValueError, RuntimeError, KeyError, TypeError) as error:
        print(f'PR migration stopped: {error}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
