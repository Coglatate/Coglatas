"""Report exact canonical qualification and load reviewed Tier 1 admissions."""
import argparse
import json
from collections import Counter
from pathlib import Path

from apply_pr_classification import ALLOWED_NAMESPACES, digest

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
TECHNICAL = ALLOWED_NAMESPACES - {'type', 'automation'}
LIFECYCLE = frozenset({'review', 'review-attention', 'review-type', 'status', 'resolution'})
MANUAL_JUDGMENT = frozenset({'priority', 'severity', 'risk', 'release', 'quality', 'compat'})
OTHER_EVIDENCE = {
    'type: bug': ('Live native Bug type and conflict checks', 'apply_issue_type.py'),
    'type: feature': ('Live native Feature type and conflict checks', 'apply_issue_type.py'),
    'type: enhancement': ('Exact legacy label and verified migration pre-state', '../label-registry/issue_migration.py'),
    'type: dependency': ('Verified Dependabot identity and NPM-only changes', 'classify.py'),
    'type: documentation': ('Complete documentation-only changed paths', 'classify.py'),
    'type: infrastructure': ('Complete dedicated infrastructure configuration paths', 'classify.py'),
    'type: test': ('Every changed path matches a reviewed test rule', 'classify.py'),
    'automation: dependabot': ('Verified GitHub Dependabot ID, login and Bot type', 'apply_pr_classification.py'),
    'resolution: duplicate': ('Native closed-as-duplicate event and no competing resolution', '../label-registry/issue_migration.py'),
    'status: needs-triage': ('Verified issue event and initial triage eligibility', '../review-lifecycle/apply_initial_issue.py'),
    'review: required': ('Verified open item and triage applicability', '../review-lifecycle/apply_initial_issue.py'),
    'review: in-progress': ('Trusted issue adapter supplies an authorized, current started decision',
                            '../review-lifecycle/issue_triage.py'),
    'review: completed': ('Trusted issue adapter supplies an authorized, current completed decision',
                          '../review-lifecycle/issue_triage.py'),
    'review: deferred': ('Stable native reads of an open draft PR', '../review-lifecycle/native_review_decision.py'),
    'review: not-required': ('Trusted PR adapter supplies an authorized review exemption',
                             '../review-lifecycle/evaluate.py'),
    'review: pending': ('Verified review request and current PR head', '../review-lifecycle/native_review_transition.py'),
    'review: changes-requested': ('Verified authorized native review and current PR head', '../review-lifecycle/native_review_decision.py'),
    'review: re-review-required': ('Verified head change and lifecycle history', '../review-lifecycle/native_review_transition.py'),
    'review: approved': ('Verified authorized current-head approval and applicable native rules', '../review-lifecycle/native_review_decision.py'),
    'review-attention: stale-approval': ('Verified approval tied to a superseded head', '../review-lifecycle/evaluate.py'),
    'review-attention: awaiting-author': ('An effective eligible changes-requested review remains after evaluating changes since review',
                                         '../review-lifecycle/evaluate.py'),
    'review-attention: reconciliation-required': ('The PR evaluator detects an evidence gap such as incomplete native review or request evidence',
                                                  '../review-lifecycle/evaluate.py'),
    'review-attention: required-review-missing': ('Trusted policy requirements are unsatisfied and the PR evaluator reaches the required-review state',
                                                  '../review-lifecycle/evaluate.py'),
    'review-attention: unassigned': ('Trusted evidence of a newly opened issue without an authorized reviewer',
                                     '../review-lifecycle/issue_triage.py'),
    'review-type: triage': ('Verified issue event and initial triage eligibility', '../review-lifecycle/apply_initial_issue.py'),
    'review-attention: outstanding-request': ('Complete native review request list for the current head', '../review-lifecycle/request_attention_canary.py'),
    'review-attention: unresolved-conversations': ('Complete native conversation evidence for the current head', '../review-lifecycle/thread_attention_canary.py'),
    'review-attention: overdue': ('Verified obligation start, applicable deadline and outstanding request', '../review-lifecycle/overdue_request_canary.py'),
}
INTEGRATIONS = {
    'repositoryWebhooks': 'Repository hooks API returned zero active or inactive hooks at the audit observation.',
    'organizationWebhooks': 'Signed-in organization webhook settings contained no configured webhook.',
    'projects': 'Organization Projects showed no open projects and the repository showed zero linked open or closed projects. Unlinked personal projects remain unverified.',
    'githubApps': 'All 11 listed installations include Coglatas. GitHub permissions and subscriptions are visible. Relevant vendor-side rules and overlapping writer activity remain unverified.',
}
CONFLICT_POLICY = 'Conflicting exact or case-variant names, corroboration of current canonical and mapped legacy peers, and namespace cardinality.'


def load(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def inputs():
    return (load(ROOT / '.github/labels/registry.json'), load(HERE / 'rules.json'),
            load(HERE / 'tier1_policy.json'))


def rule_map(rules):
    selectors = {}
    for rule in rules['rules']:
        for name in rule['labels']:
            selectors.setdefault(name, []).append({key: value for key, value in rule.items() if key != 'labels'})
    return selectors


def owned_path_rule(entry, scope, selectors):
    name, namespace = entry['name'], entry['namespace']
    owner = entry.get('automationOwner')
    return (bool(selectors.get(name)) and entry['lifecycle'] == 'active' and namespace in TECHNICAL
            and scope.get('protected') is False and scope.get('derived') is False
            and scope.get('autoAssignable') is True and 'pull-request' in scope.get('appliesTo', [])
            and (owner == 'pr-path-classifier' or
                 (owner == 'pr-technical-classifier' and namespace in ('tech', 'layer', 'test', 'ci'))))


def fingerprint(entry, scope, selectors, dispositions):
    return digest({'entry': entry, 'namespacePolicy': scope, 'selectors': selectors,
                   'legacyDispositions': dispositions, 'conflictPolicy': CONFLICT_POLICY})


def records(registry, rules, policy, dispositions):
    if (registry['status'] != 'active' or policy['schemaVersion'] != 1
            or not isinstance(policy['admissions'], dict)):
        raise ValueError('inactive registry or invalid Tier 1 admission policy')
    entries = {entry['name']: entry for entry in registry['labels']}
    if (len(entries) != len(registry['labels']) or len({name.casefold() for name in entries}) != len(entries)):
        raise ValueError('canonical names collide')
    selectors = rule_map(rules)
    admissions = policy['admissions']
    if not (admissions.keys() | selectors.keys()) <= entries.keys():
        raise ValueError('admission or classifier references an unknown canonical name')
    result = []
    for name, entry in sorted(entries.items()):
        namespace = entry['namespace']
        scope = registry['namespacePolicies'][namespace]
        paths = selectors.get(name, [])
        alternative = OTHER_EVIDENCE.get(name)
        owned = owned_path_rule(entry, scope, selectors)
        revision = fingerprint(entry, scope, paths, dispositions) if owned else None
        approval = admissions.get(name)
        if name in admissions and (not owned or not isinstance(approval, dict)
                                    or set(approval) != {'fingerprint', 'evidence'}
                                    or approval['fingerprint'] != revision
                                    or not isinstance(approval['evidence'], str)
                                    or not approval['evidence'].startswith('https://github.com/Coglatate/')):
            raise ValueError(f'invalid or stale exact admission for {name}')
        if approval:
            state, risk, reason = 1, 'tier-1', None
        elif scope['protected']:
            state, risk, reason = 3, 'tier-3', 'Protected control requires separate policy and approval.'
        elif namespace in LIFECYCLE and (scope['derived'] or alternative):
            state, risk, reason = 3, 'tier-2', 'Lifecycle or routing requires a separate authoritative transition policy and writer scope.'
        elif paths or alternative:
            state, risk, reason = 2, 'tier-1-candidate', (
                'Exact external integration and sole-writer evidence remains outstanding.' if owned else
                'An evidence producer exists; this operation lacks reviewed unattended ownership, scope, or adapter admission.')
        elif namespace in MANUAL_JUDGMENT:
            state, risk, reason = 4, 'manual', 'The current definition requires a maintainer decision and has no authoritative mechanical rule.'
        else:
            state, risk, reason = 5, 'unverified', 'No reviewed evidence contract and automation owner for this exact definition.'
        evidence = []
        if paths:
            evidence.append({'source': 'rules.json', 'selectors': paths})
        if alternative:
            evidence.append({'source': alternative[1], 'requirement': alternative[0]})
        tiers = {'tier-1', 'tier-1-candidate'}
        result.append({
            'name': name, 'namespace': namespace, 'definition': entry['description'],
            'lifecycle': entry['lifecycle'], 'owner': scope['owner'], 'automationOwner': entry.get('automationOwner'),
            'deterministicEligibility': 'supported' if paths or alternative else 'unverified' if state != 4 else 'manual',
            'requiredEvidence': evidence,
            'assignmentConditions': ('Open, non-draft PR against main, stable native head/base and complete changed paths. '
                                     'Exact live definition and current labels must pass revalidation.' if owned else
                                     'See evidence producer and namespace policy. No admission through this workflow.'),
            'conflicts': {
                'namespaceCardinality': scope['cardinality'],
                'canonicalPeers': sorted(peer for peer, definition in entries.items()
                                         if peer != name and definition['namespace'] == namespace),
                'policy': CONFLICT_POLICY if owned else None,
            },
            'repositoryAutomationEffects': ('Checked-in path classification. Repository label consumers reviewed at the '
                                            'architecture baseline. Reverify current consumers before approval.'
                                            if risk in tiers else 'See registry and existing namespace-specific policy.'),
            'externalIntegrations': INTEGRATIONS if not approval else {'verifiedEvidence': approval['evidence']},
            'risk': risk, 'classification': state, 'productionEligible': state == 1,
            'testCoverage': ['test_tier1.py', 'test_classify.py', 'test_apply_pr_classification.py'] if owned else [],
            'exclusionRationale': reason, 'admissionFingerprint': revision,
        })
    return result


def report(registry, rules, policy, dispositions, live):
    rows = records(registry, rules, policy, dispositions)
    if not isinstance(live, list) or len({row['name'].casefold() for row in live}) != len(live):
        raise ValueError('duplicate or invalid live label inventory')
    live_by_name = {row['name'].casefold(): row for row in live}
    for row in rows:
        observed = live_by_name.get(row['name'].casefold())
        color = registry['namespacePolicies'][row['namespace']]['color'].upper()
        row['liveDefinition'] = ('missing' if observed is None else 'exact'
                                 if observed['name'] == row['name'] and observed['color'].upper() == color
                                 and observed['description'] == row['definition'] else 'drift')
        row['ordinaryAdmissionReviewed'] = row['productionEligible']
        row['productionEligible'] = row['ordinaryAdmissionReviewed'] and row['liveDefinition'] == 'exact'
    return {'canonicalCount': len(rows), 'namespaceCount': len(registry['namespacePolicies']),
            'liveCount': len(live), 'liveDefinitions': dict(Counter(row['liveDefinition'] for row in rows)),
            'classificationCounts': dict(Counter(row['classification'] for row in rows)),
            'productionEligibilityScope': 'ordinary-pr-label-workflow', 'workflowEnablement': 'unassessed',
            'labels': rows}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('inventory', type=Path, help='Complete GitHub REST label inventory as an array of pages')
    args = parser.parse_args()
    pages = load(args.inventory)
    print(json.dumps(report(*inputs(), load(ROOT / '.github/labels/legacy-dispositions.json'),
                            [row for page in pages for row in page]), ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
