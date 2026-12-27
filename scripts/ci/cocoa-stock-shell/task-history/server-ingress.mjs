const serverPaths = new Map([['/api/notifications', 'notification-read'], ['/app/workspaces', 'workspace-document']]);
const category = 'Microsoft.AspNetCore.Hosting.Diagnostics';

export async function readServerIngress(lines) {
  const open = new Map();
  const requests = [];
  let candidates = 0;
  let unjoined = 0;
  let malformedClock = 0;
  for await (const line of lines) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (row?.Category !== category || ![1, 2].includes(row.EventId) || row.State?.Method !== 'GET') continue;
    const route = serverPaths.get((row.State.PathBase ?? '') + (row.State.Path ?? ''));
    if (!route) continue;
    candidates++;
    const epochMs = Date.parse(row.Timestamp);
    if (!Number.isFinite(epochMs)) { malformedClock++; continue; }
    const requestKey = row.Scopes?.find(scope => typeof scope?.RequestId === 'string')?.RequestId;
    if (row.EventId === 1) {
      const previous = requestKey ? open.get(requestKey) : null;
      if (previous) unjoined++;
      const candidate = { request: requests.length + 1, route, epochMs };
      requests.push(candidate);
      if (requestKey) open.set(requestKey, candidate);
      else unjoined++;
      continue;
    }
    const start = requestKey ? open.get(requestKey) : null;
    const status = Number(row.State.StatusCode);
    if (!start || start.route !== route || !Number.isSafeInteger(status) || status < 100 || status > 599) {
      unjoined++;
      continue;
    }
    open.delete(requestKey);
    start.completedMs = epochMs;
    start.status = status;
  }
  return { requests, candidates, unjoined, malformedClock };
}
