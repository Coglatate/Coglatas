#!/usr/bin/env python3
"""Read native review decision into an explicitly non-authoritative label proposal."""
import argparse
import json
import re
import subprocess

REPOSITORY_ID = 1261244608
QUERY = '''query($number: Int!) {
  repository(owner: "Coglatate", name: "Coglatas") {
    databaseId
    pullRequest(number: $number) {
      number state isDraft headRefOid updatedAt reviewDecision
    }
  }
}'''


def read_snapshot(number, run=subprocess.run):
    if type(number) is not int or number <= 0:
        raise ValueError('invalid pull request number')
    result = run(['gh', 'api', 'graphql', '-f', 'query=' + QUERY,
                  '-F', 'number=' + str(number)], capture_output=True, text=True,
                 check=True, timeout=30)
    document = json.loads(result.stdout)
    if not isinstance(document, dict) or document.get('errors'):
        raise ValueError('GraphQL request failed')
    try:
        repo = document['data']['repository']
        pr = repo['pullRequest']
        if repo['databaseId'] != REPOSITORY_ID or type(pr['number']) is not int or pr['number'] != number:
            raise ValueError('repository or pull request identity mismatch')
        if pr['state'] not in ('OPEN', 'CLOSED', 'MERGED') or type(pr['isDraft']) is not bool:
            raise ValueError('invalid pull request lifecycle')
        if not isinstance(pr['headRefOid'], str) or not re.fullmatch('[0-9a-f]{40}', pr['headRefOid']):
            raise ValueError('invalid head revision')
        if not isinstance(pr['updatedAt'], str) or not pr['updatedAt']:
            raise ValueError('invalid update time')
        if pr['reviewDecision'] not in (None, 'APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED'):
            raise ValueError('invalid review decision')
        return {key: pr[key] for key in ('number', 'state', 'isDraft', 'headRefOid', 'updatedAt', 'reviewDecision')}
    except (KeyError, TypeError) as exc:
        raise ValueError('incomplete GraphQL response') from exc


def project(first, second):
    """Reject observed changes; a stable pair is not an atomic snapshot or write permission."""
    if first != second:
        return {'status': 'unknown', 'reason': 'pull request changed between reads', 'proposedLabel': None}
    if first['state'] != 'OPEN':
        return {'status': 'inactive', 'reason': 'pull request is closed or merged', 'proposedLabel': None}
    if first['isDraft']:
        return {'status': 'draft', 'reason': 'draft review is deferred', 'proposedLabel': 'review: deferred'}
    labels = {'APPROVED': 'review: approved', 'CHANGES_REQUESTED': 'review: changes-requested',
              'REVIEW_REQUIRED': 'review: required'}
    decision = first['reviewDecision']
    if decision is None:
        return {'status': 'unknown', 'reason': 'GitHub did not report a native review decision', 'proposedLabel': None}
    return {'status': 'observed', 'reason': 'GitHub native review decision', 'proposedLabel': labels[decision]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('number', type=int)
    number = parser.parse_args().number
    first = read_snapshot(number)
    second = read_snapshot(number)
    print(json.dumps({'repositoryId': REPOSITORY_ID, 'pullRequest': number,
                      'headRefOid': second['headRefOid'], 'result': project(first, second)}, sort_keys=True))


if __name__ == '__main__':
    main()
