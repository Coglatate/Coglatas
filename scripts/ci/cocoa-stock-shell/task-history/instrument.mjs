import assert from 'node:assert/strict';

const actions = [
  ['workspace', "      await dual.goto('/app/workspaces');"],
  ['task', '      await dual.goto(taskRoute);'],
  ['back', '      await dual.goBack();'],
  ['forward', '      await dual.goForward();'],
];

export function instrumentTaskHistory(stock) {
  const edits = [];
  let source = stock;
  function replace(before, after) {
    const index = source.indexOf(before);
    assert.ok(index >= 0 && source.indexOf(before, index + before.length) < 0, 'Stock observation anchor changed.');
    source = source.slice(0, index) + after + source.slice(index + before.length);
    edits.unshift({ before, after });
  }
  const importAnchor = "import { tracePostLoginWorkspace } from './post-login-workspace-trace.mjs';";
  replace(importAnchor, importAnchor + " import { observeTaskHistory, snapshotLegacyConversation } from './task-history-observer.mjs';");
  const fallback = '    const control = await page.request.get(detailPath, { maxRedirects: 0 });';
  replace(fallback, `    const legacySnapshot = key === 'legacyConversation' ? await snapshotLegacyConversation(page, origin, route, alphaMain, target, config.alpha.workspaceIds[0]) : null; ${fallback.trimStart()}`);
  const observation = '      detailStatus: control.status(), browserResponses: responses,';
  replace(observation, '      ...(legacySnapshot && { beforeControl: legacySnapshot }), ' + observation.trimStart());
  const signIn = '  const dualUser = await signIn(dual, dualMember);';
  replace(signIn, '  const historyObserver = await observeTaskHistory(dual, origin, taskRoute); ' + signIn.trimStart());
  const group = "  await check('U-22 Task deep link and history', async () => {";
  const close = '  await dual.context().close();';
  const groupStart = source.indexOf(group);
  const groupEnd = source.indexOf(close, groupStart);
  assert.ok(groupStart >= 0 && groupEnd > groupStart);
  const history = source.slice(groupStart, groupEnd);
  let observed = history;
  for (const [stage, action] of actions) {
    assert.equal(observed.split(action).length, 2);
    observed = observed.replace(action, `      historyObserver.mark('${stage}-start'); ${action.trimStart()} historyObserver.mark('${stage}-return');`);
  }
  replace(history, observed);
  replace(close + '\n}\n\ntry {', close + ' historyObserver.finish(process.env.COGLATAS_SHELL_TASK_HISTORY_OBSERVATION);\n}\n\ntry {');
  assert.equal(source.split('\n').length, stock.split('\n').length, 'Stock source line numbers changed.');
  const original = edits.reduce((restored, edit) => {
    assert.equal(restored.split(edit.after).length, 2);
    return restored.replace(edit.after, edit.before);
  }, source);
  assert.equal(original, stock, 'Stock actions or gates changed.');
  return source;
}
