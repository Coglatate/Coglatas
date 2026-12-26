import type { AuthSessionSnapshot } from '../../../core/auth/auth-session.facade';

export function capabilityGrantTenant(session: AuthSessionSnapshot): string | null {
  const tenant = session.currentTenant;
  return session.isAuthenticated && session.currentUser && tenant?.isAvailable &&
    !tenant.isPlatformScope && ['Owner', 'Admin', '0', '1'].includes(tenant.currentUserRole ?? '')
    ? tenant.tenantId : null;
}
