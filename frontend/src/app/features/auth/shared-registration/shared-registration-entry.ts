export interface SharedRegistrationEntry {
  readonly token: string | null;
}

const LANDING = '/app/register/invite';
let pending: SharedRegistrationEntry | null = null;

export function isSharedRegistrationToken(value: unknown): value is string {
  return typeof value === 'string' && value.length === 64 && /^[0-9a-f]{64}$/u.test(value);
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
  const token = fragment.startsWith('#shared=') ? fragment.slice(8) : null;
  return { token: !query && isSharedRegistrationToken(token) ? token : null };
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

export function sharedRegistrationUrl(origin: string, token: unknown): string | null {
  if (!isSharedRegistrationToken(token)) return null;
  try {
    const base = new URL(origin);
    if (base.origin !== origin || !['http:', 'https:'].includes(base.protocol)) return null;
    return base.origin + LANDING + '#shared=' + token;
  } catch {
    return null;
  }
}
