import assert from 'node:assert/strict';
import test from 'node:test';
import { assertKeyboardGeometry, installMobileMessagingFixture, screenPoint } from './android-composer-keyboard-trial.mjs';

const node = (name, bounds, owner = 'com.android.chrome') => (
  `<node text="${name}" package="${owner}" class="android.widget.EditText" content-desc="" bounds="${bounds}"/>`
);

test('Android coordinates require one visible, matching native accessibility target', () => {
  const draft = { className: 'android.widget.EditText', packageName: 'com.android.chrome' };
  const visible = node('', '[20,500][260,540]');
  const zero = node('', '[0,0][0,0]');
  assert.deepEqual(screenPoint(visible + zero, draft), [140, 520]);
  assert.equal(screenPoint(visible.repeat(2), draft), null);
  assert.equal(screenPoint(node('A', '[5,5][20,20]', 'keyboard'), draft), null);
  assert.deepEqual(screenPoint(node('A', '[5,5][20,20]', 'keyboard'),
    { packageName: 'keyboard', name: 'A' }), [12, 12]);
  assert.deepEqual(screenPoint(node('Message', '[20,500][260,540]') + node('Search or type URL', '[5,5][20,20]'),
    { ...draft, names: ['Message', 'Enter a message'] }), [140, 520]);
});

test('viewport evidence distinguishes visual-only from simultaneous resize and rejects invalid geometry', () => {
  const before = {
    viewportMeta: 'width=device-width, initial-scale=1, interactive-widget=resizes-content',
    visualHeight: 800, layoutWidth: 393, layoutHeight: 800,
  };
  const during = {
    ...before, visualHeight: 420, layoutHeight: 420, scale: 1, focused: true, draftUsable: true, sendUsable: true,
  };
  assert.equal(assertKeyboardGeometry(before, during), 'layout-and-visual');
  assert.equal(assertKeyboardGeometry(before, { ...during, layoutHeight: 800 }), 'visual-only');
  assert.throws(() => assertKeyboardGeometry(before, { ...during, layoutHeight: 755 }), /clear layout/);
  assert.throws(() => assertKeyboardGeometry(before, { ...during, scale: 2 }), /unzoomed/);
  assert.throws(() => assertKeyboardGeometry(before, { ...during, sendUsable: false }), /hit-testable/);
  assert.throws(() => assertKeyboardGeometry(before, { ...during, viewportMeta: '' }), /expected/);
});

test('synthetic DM fixture only fulfills the selected conversation writes and blocks outside traffic', async () => {
  const handlers = new Map();
  const origin = 'http://127.0.0.1:4173';
  const receipt = { externalRequestsBlocked: 0, unexpectedWritesBlocked: 0, fixtureReadMarkers: 0 };
  const sent = [];
  await installMobileMessagingFixture({
    addInitScript: () => {},
    route: (pattern, handler) => handlers.set(pattern, handler),
  }, origin, sent, receipt);
  const invoke = async (handler, url, method) => {
    let result;
    await handler({
      request: () => ({
        url: () => url, method: () => method, headers: () => ({ 'x-csrf-token': 'csrf-message-mobile' }),
        postDataJSON: () => ({ body: 'A', clientRequestId: 'synthetic' }),
      }),
      abort: () => { result = 'aborted'; },
      fallback: () => { result = 'fallback'; },
      fulfill: () => { result = 'fulfilled'; },
    });
    return result;
  };
  const guard = handlers.get('**/*');
  const conversations = handlers.get(`${origin}/api/conversations**`);
  assert.equal(await invoke(guard, 'https://example.invalid/', 'GET'), 'aborted');
  assert.equal(await invoke(guard, `${origin}/api/unexpected`, 'POST'), 'aborted');
  assert.equal(await invoke(conversations, `${origin}/api/conversations/other/messages`, 'POST'), 'fallback');
  assert.equal(await invoke(conversations, `${origin}/api/conversations/mobile-dm-1/read`, 'POST'), 'fulfilled');
  assert.equal(await invoke(conversations, `${origin}/api/conversations/mobile-dm-1/messages`, 'POST'), 'fulfilled');
  assert.deepEqual(sent, [{ body: 'A', csrfPresent: true }]);
  assert.deepEqual(receipt, { externalRequestsBlocked: 1, unexpectedWritesBlocked: 1, fixtureReadMarkers: 1 });
});
