"""Use native label events to attribute an observed additive write."""
from datetime import datetime, timezone

from apply_initial_pr import REPOSITORY


def capture(api, number, label):
    if type(number) is not int or number < 1 or not isinstance(label, str) or not label:
        raise ValueError('invalid label event target')
    events = {}
    seen = set()
    for page in range(1, 11):
        batch = api([f'repos/{REPOSITORY}/issues/{number}/events?per_page=100&page={page}'])
        if not isinstance(batch, list) or len(batch) > 100:
            raise ValueError('invalid native label event page')
        for event in batch:
            if (not isinstance(event, dict) or type(event.get('id')) is not int
                    or event['id'] < 1 or event['id'] in seen):
                raise ValueError('invalid or repeated event identity')
            seen.add(event['id'])
            if event.get('event') not in ('labeled', 'unlabeled'):
                continue
            definition = event.get('label')
            if not isinstance(definition, dict) or not isinstance(definition.get('name'), str):
                raise ValueError('missing native label event name')
            if definition['name'].casefold() != label.casefold():
                continue
            try:
                actor = event['actor']['id']
                stamp = event['created_at']
                datetime.strptime(stamp, '%Y-%m-%dT%H:%M:%SZ')
            except (KeyError, ValueError, TypeError) as error:
                raise ValueError('incomplete native label event') from error
            if not actor or type(actor) is not int or actor < 1:
                raise ValueError('invalid native label event actor')
            events[event['id']] = {'event': event['event'], 'actorId': actor,
                                   'label': definition['name'], 'createdAt': stamp}
        if len(batch) < 100:
            return events
    raise ValueError('native event page budget exhausted')


def attributed_addition(before, after, label, actor_id, started, ended):
    if type(actor_id) is not int or actor_id < 1 or type(started) is not int or type(ended) is not int or not 0 <= started <= ended:
        raise ValueError('invalid receipt attribution scope')
    if any(after.get(key) != value for key, value in before.items()):
        raise ValueError('prior native evidence changed')
    delta = set(after) - set(before)
    if len(delta) != 1:
        raise ValueError('expected exactly one new native label event')
    event_id = next(iter(delta))
    event = after[event_id]
    instant = datetime.strptime(event['createdAt'], '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
    if (event['event'] != 'labeled' or event['label'] != label or event['actorId'] != actor_id
            or not started <= instant.timestamp() <= ended):
        raise ValueError('native event does not establish the approved actor and operation')
    return {'eventId': event_id, **event}
