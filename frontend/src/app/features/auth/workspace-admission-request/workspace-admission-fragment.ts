/**
 * Consume only the canonical admission landing fragment. The caller must run
 * this before routing/analytics, and must not forward the original URL.
 * The returned value is transient memory; never put it in a projection,
 * navigation state, browser storage, or log.
 */
export function consumeWorkspaceAdmissionFragment(
  location: Pick<Location, 'pathname' | 'search' | 'hash'>,
  history: Pick<History, 'replaceState'>
): string | null {
  if (location.pathname !== '/app/join/workspace') return null;
  const fragment = location.hash;
  const query = location.search;
  if (fragment || query) {
    try {
      // Discard query, fragment and any previous navigation-state secret.
      history.replaceState(null, '', location.pathname);
    } catch {
      // Never dispatch a credential if URL sanitization failed.
      return null;
    }
  }
  return !query && fragment.startsWith('#token=') && isWorkspaceAdmissionToken(fragment.slice(7))
    ? fragment.slice(7) : null;
}

export function isWorkspaceAdmissionToken(token: unknown): token is string {
  return typeof token === 'string' && token.length === 64 && /^[0-9a-f]{64}$/u.test(token);
}
