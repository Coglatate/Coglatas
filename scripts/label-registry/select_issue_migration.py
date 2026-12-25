"""Select evidence-backed issue candidates for subsequent human plan review."""
import argparse
import json
import sys
from pathlib import Path

from issue_migration import build_plan
from provision_minimum import MINIMUM, fingerprint
from validate import LABEL_DIR, read_json


def select(proposal, dispositions):
    if not isinstance(proposal, dict) or proposal.get('mode') != 'proposal-only' or proposal.get('executable') is not False:
        raise ValueError('invalid source proposal')
    if fingerprint({k: v for k, v in proposal.items() if k != 'proposalSha256'}) != proposal.get('proposalSha256'):
        raise ValueError('source proposal fingerprint mismatch')
    if proposal['inputDigests']['dispositionsSha256'] != fingerprint(dispositions):
        raise ValueError('source dispositions fingerprint mismatch')
    entries = {entry['name'].casefold(): entry for entry in dispositions['entries']}
    if len(entries) != len(dispositions['entries']):
        raise ValueError('ambiguous legacy dispositions')
    rows = proposal['itemProposal']['items']
    selections = []
    for row in rows:
        if row.get('kind') != 'issue' or row.get('state') != 'open' or row.get('investigationReasons') or row.get('cardinalityConflicts'):
            continue
        candidates = row.get('addCandidates')
        if not isinstance(candidates, list):
            continue
        additions = sorted({c['name'] for c in candidates if isinstance(c, dict) and c.get('name') in MINIMUM
                            and isinstance(c.get('evidenceLegacyLabels'), list) and c['evidenceLegacyLabels']
                            and all(isinstance(x, str) and x in row['preState']['labels']
                                    and x.casefold() in entries
                                    and c['name'] in entries[x.casefold()]['suggestedTargets']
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
        choices = select(proposal, dispositions)
        if choices:
            build_plan(proposal, choices, read_json(LABEL_DIR / 'registry.json'), dispositions)
        print(json.dumps(choices, indent=2, sort_keys=True))
        return 0
    except (OSError, KeyError, TypeError, ValueError) as error:
        print(f'cannot select candidates: {error}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
