import { HttpClient, HttpContext } from '@angular/common/http';
import { Observable, catchError, defer, map, of } from 'rxjs';

import { HTTP_CURRENT_REQUEST_GUARD } from '../../../core/api/http-current-request.context';
import { AuthSessionFacade } from '../../../core/auth/auth-session.facade';
import { isWorkspaceAdmissionToken } from './workspace-admission-fragment';

export interface WorkspaceAdmissionOwnReceipt {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly status: 'eligible' | 'pending' | 'approved' | 'rejected';
  readonly requestId: string | null;
}

const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const id = (value: unknown): value is string =>
  typeof value === 'string' && value.length === 36 && guid.test(value) && value !== '00000000-0000-0000-0000-000000000000';
const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

/** Strict allowlist projection; never retain arbitrary response fields. */
export function parseOwnAdmissionReceipt(envelope: unknown): WorkspaceAdmissionOwnReceipt | null {
  const body = object(object(envelope)?.['data']);
  if (!body) return null;
  const workspaceId = body['workspaceId'], name = body['workspaceName'], status = body['status'], requestId = body['requestId'];
  if (!id(workspaceId) || typeof name !== 'string' || !name.trim() || name.length > 160 ||
      (status !== 'eligible' && status !== 'pending' && status !== 'approved' && status !== 'rejected') ||
      (status === 'eligible' ? requestId !== null : !id(requestId))) return null;

  return { workspaceId, workspaceName: name, status, requestId: requestId as string | null };
}

/**
 * Explicitly constructed route-local transport candidate; no root service,
 * provider, route or network activity on construction. The parent supplies
 * a generation guard, invalidated before tenant/actor replacement or leaving
 * the route. The normal authenticated HttpClient interceptor supplies CSRF.
 * Never automatically retry a command or surface a raw backend error.
 */
export class WorkspaceAdmissionApplicantApi {
  constructor(private readonly http: HttpClient, private readonly auth: AuthSessionFacade) {}

  captureCurrentContext(): () => boolean {
    return this.auth.captureCurrentRequestGuard();
  }

  readOwn(token: string, isCurrent: () => boolean): Observable<WorkspaceAdmissionOwnReceipt | null> {
    return this.post('/api/admission/own', token, isCurrent, parseOwnAdmissionReceipt);
  }

  submit(token: string, workspaceId: string, isCurrent: () => boolean): Observable<boolean> {
    if (!id(workspaceId)) return of(false);
    // The server resolves Workspace and applicant from current scope and hash.
    // The Workspace here validates the receipt; it is not sent in the body.
    return this.post('/api/admission/submit', token, isCurrent, envelope => {
      const data = object(object(envelope)?.['data']);
      return data?.['workspaceId'] === workspaceId && id(data['requestId']) &&
        (data['status'] === 'Pending' || data['status'] === 0);
    }).pipe(map(value => value === true));
  }

  private post<T>(path: '/api/admission/own' | '/api/admission/submit', token: string,
    isCurrent: () => boolean, project: (response: unknown) => T | null): Observable<T | null> {
    return defer(() => {
      const sessionCurrent = this.auth.captureCurrentRequestGuard();
      const current = () => sessionCurrent() && isCurrent();
      if (!isWorkspaceAdmissionToken(token) || !current()) return of(null);
      const context = new HttpContext().set(HTTP_CURRENT_REQUEST_GUARD, current);
      return this.http.post<unknown>(path, { token }, { context, withCredentials: true }).pipe(
        map(response => current() ? project(response) : null)
      );
    }).pipe(catchError(() => of(null)));
  }
}
