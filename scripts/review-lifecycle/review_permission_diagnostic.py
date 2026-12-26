#!/usr/bin/env python3
"""Print only allowlisted repository permission metadata from an installation GET."""
import json
import subprocess

REPOSITORY_ID = 1261244608
ALLOWED = {'admin', 'maintain', 'push', 'triage', 'pull', 'issues', 'pull_requests', 'contents'}


def summarize(response):
    if not isinstance(response, dict) or not isinstance(response.get('repositories'), list):
        raise ValueError('installation metadata unavailable')
    matches = [repo for repo in response['repositories'] if isinstance(repo, dict) and repo.get('id') == REPOSITORY_ID]
    if len(matches) != 1:
        raise ValueError('expected repository absent or ambiguous')
    permissions = matches[0].get('permissions')
    if not isinstance(permissions, dict):
        return {'status': 'permission-metadata-unavailable', 'permissions': {}}
    safe = {}
    for key in sorted(ALLOWED):
        value = permissions.get(key)
        if type(value) is bool or (isinstance(value, str) and value in ('none', 'read', 'write', 'admin')):
            safe[key] = value
    return {'status': 'observed' if safe else 'permission-metadata-unavailable', 'permissions': safe}


def main():
    try:
        # Fixed GET only. Do not echo stdout, stderr, token, or raw responses.
        result = subprocess.run(['gh', 'api', '--method', 'GET', '/installation/repositories?per_page=100'],
                                capture_output=True, text=True, timeout=30, check=True)
        print(json.dumps(summarize(json.loads(result.stdout)), sort_keys=True))
    except (OSError, ValueError, subprocess.SubprocessError):
        print(json.dumps({'status': 'permission-metadata-unavailable', 'permissions': {}}))


if __name__ == '__main__': main()
