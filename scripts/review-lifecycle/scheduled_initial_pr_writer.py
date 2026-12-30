"""Bind a native scheduled observation to one durable initial PR admission."""
import re
import time

from actions_initial_pr import apply_one
from actions_label_journal import finish, reserve
from apply_initial_pr import LABEL
from initial_pr_canary_admission import QUARANTINED_PR_NUMBERS
from lifecycle_additive_ledger import digest
from label_receipt_evidence import attributed_addition, capture
from scheduled_pr_observation_evidence import verify_live


def apply_scheduled(api, journal, registry, run_id, artifact_id, archive, number, *,
                    authorize, read_native, post_label, actor_id, retain_receipt, clock=time.time):
    """Run one scheduled candidate with authorization supplied by the trusted host.

    The host checks deployed source, pinned standing approval, revocation, item
    eligibility and writer exclusion every time authorize is called. It supplies
    the explicit PR-scoped credential through post_label.
    """
    if (type(number) is not int or number < 1 or number in QUARANTINED_PR_NUMBERS | {3639, 3690}
            or type(actor_id) is not int or actor_id < 1
            or not all(callable(value) for value in (authorize, read_native, post_label, retain_receipt, clock))):
        raise ValueError('ineligible target or missing trusted runtime controls')
    observation = verify_live(run_id, artifact_id, archive, api=api)
    plans = [item for item in observation['candidates'] if item['number'] == number]
    if len(plans) != 1:
        raise ValueError('target is not in the verified scheduled observation')
    retained = plans[0]
    if retained['registrySha256'] != digest(registry):
        raise ValueError('scheduled registry projection is stale')

    def authorization():
        now = int(clock())
        current_window = now // observation['windowSeconds']
        if not current_window - 1 <= observation['window'] <= current_window:
            raise ValueError('scheduled observation is outside its freshness window')
        grant = authorize(retained, now)
        if (not isinstance(grant, dict) or set(grant) != {'policySha256', 'limits'}
                or not isinstance(grant['policySha256'], str)
                or not re.fullmatch(r'[0-9a-f]{64}', grant['policySha256'])):
            raise ValueError('standing policy authorization unavailable')
        return now, grant

    now, grant = authorization()
    policy_sha = grant['policySha256']
    limits = grant['limits'].copy()
    admission = reserve(journal, retained['planSha256'], policy_sha, number, now, limits)
    attempted = False
    event_baseline = capture(api, number, LABEL)
    post_started = None

    def guard():
        _, current = authorization()
        if current != {'policySha256': policy_sha, 'limits': limits} or journal.read()[0] != admission:
            raise ValueError('standing policy or journal admission changed before POST')

    def post_once(actual_number, name):
        nonlocal attempted, post_started
        if attempted or actual_number != number or name != LABEL:
            raise ValueError('POST differs from the single retained admission')
        guard()
        post_started = int(clock())
        attempted = True
        post_label(actual_number, name)

    result = apply_one(api, registry, retained, observation['mainSha'], revision_guard=guard,
                       read_native=read_native, post_label=post_once)
    if result['status'] == 'applied-and-verified':
        if not attempted or result.get('planSha256') != retained['planSha256']:
            raise ValueError('verified outcome does not match the attempted admission')
        event = attributed_addition(event_baseline, capture(api, number, LABEL), LABEL,
                                    actor_id, post_started, int(clock()))
        receipt = {'repositoryId': retained['repositoryId'], 'number': number, 'headSha': retained['headSha'],
                   'planSha256': retained['planSha256'], 'policySha256': policy_sha,
                   'observationRunId': run_id, 'observationArtifactId': artifact_id,
                   'admissionCommit': admission, 'nativeLabelEvent': event}
        if retain_receipt(receipt) is not True:
            raise ValueError('independent label receipt was not retained')
        finish(journal, admission, retained['planSha256'], 'verified')
        result = {**result, 'receiptSha256': digest(receipt)}
    elif result['status'] == 'skipped-drift' and not attempted:
        finish(journal, admission, retained['planSha256'], 'cancelled-before-post')
    # An exception, unsuccessful POST or uncertain postcondition leaves pending
    # intent in the protected journal for independent recovery.
    return result
