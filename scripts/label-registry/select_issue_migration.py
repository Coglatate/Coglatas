"""Select evidence-backed issue candidates for subsequent human plan review."""
import argparse
import json
import sys
from pathlib import Path

from issue_migration import build_plan, policy
from provision_minimum import MINIMUM, REPOSITORY, REPOSITORY_ID, fingerprint
from validate import LABEL_DIR, read_json


def select(proposal, dispositions, registry):
    policy(registry)
    if not isinstance(proposal, dict) or proposal.get('mode') != 'proposal-only' or proposal.get('executable') is not False:
        raise ValueError('invalid source proposal')
    if fingerprint({k: v for k, v in proposal.items() if k != 'proposalSha256'}) != proposal.get('proposalSha256'):
        raise ValueError('source proposal fingerprint mismatch')
    if proposal['inputDigests']['dispositionsSha256'] != fingerprint(dispositions):
        raise ValueError('source dispositions fingerprint mismatch')
    if (proposal['inputDigests']['registrySha256'] != fingerprint(registry)
            or proposal['capture']['repository'] != REPOSITORY
            or proposal['capture']['repositoryId'] != REPOSITORY_ID):
        raise ValueError('source repository or registry mismatch')
    entries = {entry['name'].casefold(): entry for entry in dispositions['entries']}
    if len(entries) != len(dispositions['entries']):
        raise ValueError('ambiguous legacy dispositions')
    rows = proposal['itemProposal']['items']
    if (not isinstance(rows, list) or len(rows) != proposal['itemProposal']['itemsProcessed']
            or len(rows) != proposal['capture']['issuesAndPullRequests']
            or any(not isinstance(row, dict) or type(row.get('number')) is not int for row in rows)
            or len({row['number'] for row in rows}) != len(rows)):
        raise ValueError('invalid source item coverage')
    selections = []
    for row in rows:
        if row.get('kind') != 'issue' or row.get('state') != 'open' or row.get('investigationReasons') or row.get('cardinalityConflicts'):
            continue
        candidates = row.get('addCandidates')
        if not isinstance(candidates, list):
            continue
        # Current dispositions all require investigation or a dependency audit.
        # A proposal cannot certify that either review was completed.
        additions = sorted({c['name'] for c in candidates if isinstance(c, dict) and c.get('name') in MINIMUM
                            and isinstance(c.get('evidenceLegacyLabels'), list) and c['evidenceLegacyLabels']
                            and len(set(c['evidenceLegacyLabels'])) == len(c['evidenceLegacyLabels'])
                            and all(isinstance(x, str) and x in row['preState']['labels']
                                    and x.casefold() in entries
                                    and c['name'] in entries[x.casefold()]['suggestedTargets']
                                    and False  # No reviewed disposition currently authorizes automatic selection.
                                    for x in c['evidenceLegacyLabels'])})
        if additions:
            selections.append({'number': row['number'], 'add': additions})
    return selections


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('proposal', type=Path)
    args = parser.parse_args()
    try:
        proposal = read_json(args.proposal)
        dispositions = read_json(LABEL_DIR / 'legacy-dispositions.json')
        registry = read_json(LABEL_DIR / 'registry.json')
        choices = select(proposal, dispositions, registry)
        if choices:
            build_plan(proposal, choices, registry, dispositions)
        print(json.dumps(choices, indent=2, sort_keys=True))
        return 0
    except (OSError, KeyError, TypeError, ValueError) as error:
        print(f'cannot select candidates: {error}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
