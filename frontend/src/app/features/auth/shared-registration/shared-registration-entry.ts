export interface SharedRegistrationEntry {
  readonly token: string | null;
  readonly tenantId?: string;
}

const LANDING = '/app/register/invite';
let pending: SharedRegistrationEntry | null = null;

export function isSharedRegistrationToken(value: unknown): value is string {
  return typeof value === 'string' && value.length === 64 && /^[0-9a-f]{64}$/u.test(value);
}

export function isSharedRegistrationTenant(value: unknown): value is string {
  return typeof value === 'string' &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u.test(value) &&
    value !== '00000000-0000-0000-0000-000000000000';
}

/** Remove the fragment and query before initial Angular routing. Never accept query credentials. */
export function consumeSharedRegistrationEntry(
  location: Pick<Location, 'pathname' | 'hash' | 'search'>,
  history: Pick<History, 'replaceState'>
): SharedRegistrationEntry | null {
  if (location.pathname !== LANDING || !location.hash.startsWith('#shared')) return null;
  const fragment = location.hash;
  const query = location.search;
  try {
    history.replaceState(null, '', LANDING);
  } catch {
    return { token: null };
  }
  if (query || !fragment.startsWith('#shared=')) return { token: null };
  const parts = fragment.slice(8).split('&');
  const token = parts[0];
  if (!isSharedRegistrationToken(token)) return { token: null };
  if (parts.length === 1) return { token };
  const tenantId = parts[1]?.startsWith('tenant=') ? parts[1].slice(7) : null;
  return parts.length === 2 && isSharedRegistrationTenant(tenantId)
    ? { token, tenantId } : { token: null };
}

export function captureSharedRegistrationEntry(
  location: Pick<Location, 'pathname' | 'hash' | 'search'>,
  history: Pick<History, 'replaceState'>
): void {
  pending = consumeSharedRegistrationEntry(location, history);
}

export function hasSharedRegistrationEntry(): boolean {
  return pending !== null;
}

export function takeSharedRegistrationEntry(): SharedRegistrationEntry | null {
  const entry = pending;
  pending = null;
  return entry;
}

export function sharedRegistrationUrl(origin: string, token: unknown, tenantId?: unknown): string | null {
  if (!isSharedRegistrationToken(token) || (tenantId != null && !isSharedRegistrationTenant(tenantId))) return null;
  try {
    const base = new URL(origin);
    if (base.origin !== origin || !['http:', 'https:'].includes(base.protocol)) return null;
    return base.origin + LANDING + '#shared=' + token + (tenantId ? '&tenant=' + tenantId : '');
  } catch {
    return null;
  }
}
