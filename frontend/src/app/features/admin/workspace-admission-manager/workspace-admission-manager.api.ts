import { HttpClient, HttpContext } from '@angular/common/http';
import { Observable, catchError, defer, map, of } from 'rxjs';
import { HTTP_CURRENT_REQUEST_GUARD } from '../../../core/api/http-current-request.context';
import { AuthSessionFacade } from '../../../core/auth/auth-session.facade';
import { AdmissionReviewBatch, AdmissionReviewRow } from '../workspace-admission-review/workspace-admission-review.component';
import {
  WorkspaceAdmissionIssuedShare, WorkspaceAdmissionLinkDraft, validWorkspaceAdmissionShare
} from '../workspace-admission-share/workspace-admission-share.component';

export interface AdmissionLinkRow {
  readonly linkId: string;
  readonly issuedAtUtc: string;
  readonly expiresAtUtc: string;
  readonly revokedAtUtc: string | null;
  readonly requestLimit: number;
  readonly submittedRequestCount: number;
  readonly versionNo: number;
}

export interface AdmissionLinkCursor {
  readonly issuedAtUtc: string;
  readonly linkId: string;
}

export interface AdmissionRequestCursor {
  readonly requestedAtUtc: string;
  readonly linkId: string;
  readonly requestId: string;
}

export interface AdmissionManagerPage<T, C> {
  readonly workspaceId: string;
  readonly items: readonly T[];
  readonly nextCursor: C | null;
}

const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
export const admissionId = (value: unknown): value is string =>
  typeof value === 'string' && value.length === 36 && guid.test(value) &&
  value !== '00000000-0000-0000-0000-000000000000';
const bounded = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
const version = (value: unknown): value is number => bounded(value, 1, Number.MAX_SAFE_INTEGER);
const utc = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 40 && /(?:Z|\+00:00)$/u.test(value) &&
  Number.isFinite(Date.parse(value));
const obj = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const data = (value: unknown) => obj(obj(value)?.['data']);

function linkCursor(value: unknown): AdmissionLinkCursor | null {
  const row = obj(value);
  return row && utc(row['issuedAtUtc']) && admissionId(row['linkId'])
    ? { issuedAtUtc: row['issuedAtUtc'], linkId: row['linkId'] } : null;
}

function requestCursor(value: unknown): AdmissionRequestCursor | null {
  const row = obj(value);
  return row && utc(row['requestedAtUtc']) && admissionId(row['linkId']) && admissionId(row['requestId'])
    ? { requestedAtUtc: row['requestedAtUtc'], linkId: row['linkId'], requestId: row['requestId'] } : null;
}

function page<T, C>(envelope: unknown, workspaceId: string, parseRow: (value: unknown) => T | null,
  parseCursor: (value: unknown) => C | null, key: (row: T) => string,
  cursorMatchesLast: (cursor: C, last: T) => boolean): AdmissionManagerPage<T, C> | null {
  const body = data(envelope);
  if (!body || body['workspaceId'] !== workspaceId || !Array.isArray(body['items']) ||
      body['items'].length > 50) return null;
  const items: T[] = [];
  const seen = new Set<string>();
  for (const value of body['items']) {
    const row = parseRow(value);
    if (row === null || seen.has(key(row).toLowerCase())) return null;
    seen.add(key(row).toLowerCase());
    items.push(row);
  }
  const next = body['nextCursor'] === null ? null : parseCursor(body['nextCursor']);
  if (body['nextCursor'] !== null && (!next || items.length !== 50 || !cursorMatchesLast(next, items[items.length - 1])))
    return null;
  return { workspaceId, items, nextCursor: next };
}

export function parseAdmissionLinks(envelope: unknown, workspaceId: string):
  AdmissionManagerPage<AdmissionLinkRow, AdmissionLinkCursor> | null {
  return page<AdmissionLinkRow, AdmissionLinkCursor>(envelope, workspaceId, value => {
    const row = obj(value);
    const rawRevokedAtUtc = row?.['revokedAtUtc'];
    const revokedAtUtc = utc(rawRevokedAtUtc) ? rawRevokedAtUtc : null;
    if (!row || !admissionId(row['linkId']) || !utc(row['issuedAtUtc']) ||
        !utc(row['expiresAtUtc']) || Date.parse(row['expiresAtUtc']) <= Date.parse(row['issuedAtUtc']) ||
        (rawRevokedAtUtc !== null && revokedAtUtc === null) ||
        !bounded(row['requestLimit'], 1, 500) ||
        !bounded(row['submittedRequestCount'], 0, row['requestLimit']) || !version(row['versionNo'])) return null;
    return { linkId: row['linkId'], issuedAtUtc: row['issuedAtUtc'], expiresAtUtc: row['expiresAtUtc'],
      revokedAtUtc, requestLimit: row['requestLimit'],
      submittedRequestCount: row['submittedRequestCount'], versionNo: row['versionNo'] };
  }, linkCursor, row => row.linkId,
  (cursor, last) => cursor.linkId === last.linkId && cursor.issuedAtUtc === last.issuedAtUtc);
}

export function parseAdmissionRequests(envelope: unknown, workspaceId: string, missingName: string):
  AdmissionManagerPage<AdmissionReviewRow, AdmissionRequestCursor> | null {
  return page<AdmissionReviewRow, AdmissionRequestCursor>(envelope, workspaceId, value => {
    const row = obj(value);
    if (!row || !admissionId(row['requestId']) || !admissionId(row['linkId']) ||
        !utc(row['requestedAtUtc']) || !utc(row['reviewUntilUtc']) ||
        Date.parse(row['requestedAtUtc']) >= Date.parse(row['reviewUntilUtc']) ||
        !version(row['requestVersion']) || !version(row['linkVersion']) ||
        typeof row['reviewAllowed'] !== 'boolean' ||
        (row['status'] !== 'Pending' && row['status'] !== 'Approved' && row['status'] !== 'Rejected'))
      return null;
    const name = row['applicantName'] === null ? missingName : row['applicantName'];
    if (typeof name !== 'string' || !name.trim() || name.length > 256) return null;
    return { requestId: row['requestId'], linkId: row['linkId'], applicantName: name,
      requestedAtUtc: row['requestedAtUtc'], reviewUntilUtc: row['reviewUntilUtc'],
      status: row['status'], requestVersion: row['requestVersion'], linkVersion: row['linkVersion'],
      reviewAllowed: row['reviewAllowed'] && row['status'] === 'Pending' };
  }, requestCursor, row => row.requestId,
  (cursor, last) => cursor.requestId === last.requestId && cursor.linkId === last.linkId &&
    cursor.requestedAtUtc === last.requestedAtUtc);
}

/** Transport only. Server authority and versions remain mandatory for every call. */
export class WorkspaceAdmissionManagerApi {
  constructor(private readonly http: HttpClient, private readonly auth: AuthSessionFacade,
    private readonly origin: string) {}

  captureCurrentContext(): () => boolean {
    return this.auth.captureCurrentRequestGuard();
  }

  listLinks(workspaceId: string, after: AdmissionLinkCursor | null, isCurrent: () => boolean) {
    if (!admissionId(workspaceId) || (after !== null && !linkCursor(after))) return of(null);
    const params: Record<string, string> = after ? { take: '50', afterIssuedAtUtc: after.issuedAtUtc, afterLinkId: after.linkId } : { take: '50' };
    return this.send('GET', workspaceId, '/links', null, params, isCurrent,
      response => parseAdmissionLinks(response, workspaceId));
  }

  listRequests(workspaceId: string, after: AdmissionRequestCursor | null, missingName: string, isCurrent: () => boolean) {
    if (!admissionId(workspaceId) || (after !== null && !requestCursor(after))) return of(null);
    const params: Record<string, string> = after ? { take: '50', afterRequestedAtUtc: after.requestedAtUtc,
      afterLinkId: after.linkId, afterRequestId: after.requestId } : { take: '50' };
    return this.send('GET', workspaceId, '/requests', null, params, isCurrent,
      response => parseAdmissionRequests(response, workspaceId, missingName));
  }

  issue(draft: WorkspaceAdmissionLinkDraft, isCurrent: () => boolean): Observable<WorkspaceAdmissionIssuedShare | null> {
    if (!bounded(draft.requestLimit, 1, 500) || !bounded(draft.validForDays, 1, 30)) return of(null);
    return this.send('POST', draft.workspaceId, '/links',
      { requestLimit: draft.requestLimit, validForDays: draft.validForDays }, {}, isCurrent, response => {
        const row = data(response);
        if (!row || row['workspaceId'] !== draft.workspaceId || row['requestLimit'] !== draft.requestLimit ||
            !admissionId(row['linkId']) || row['versionNo'] !== 1 || typeof row['url'] !== 'string' ||
            typeof row['pngBase64'] !== 'string' || !utc(row['expiresAtUtc'])) return null;
        const share = { workspaceId: draft.workspaceId, contextId: draft.contextId,
          requestLimit: draft.requestLimit, url: row['url'], pngBase64: row['pngBase64'], expiresAtUtc: row['expiresAtUtc'] };
        return validWorkspaceAdmissionShare(share, draft.workspaceId, draft.contextId, this.origin, Date.now()) ? share : null;
      });
  }

  revoke(workspaceId: string, row: AdmissionLinkRow, isCurrent: () => boolean): Observable<boolean> {
    if (!admissionId(row.linkId) || !version(row.versionNo) || row.revokedAtUtc !== null) return of(false);
    return this.send('POST', workspaceId, '/links/' + encodeURIComponent(row.linkId) + '/revoke',
      { expectedLinkVersionNo: row.versionNo }, {}, isCurrent,
      response => data(response)?.['revoked'] === true).pipe(map(result => result === true));
  }

  review(batch: AdmissionReviewBatch, isCurrent: () => boolean): Observable<boolean> {
    if ((batch.decision !== 'approve' && batch.decision !== 'reject') ||
        batch.items.length < 1 || batch.items.length > 50) return of(false);
    const ids = new Set<string>(), links = new Map<string, number>();
    for (const row of batch.items) {
      if (!admissionId(row.requestId) || !admissionId(row.linkId) || !version(row.expectedRequestVersion) ||
          !version(row.expectedLinkVersion) || ids.has(row.requestId.toLowerCase())) return of(false);
      ids.add(row.requestId.toLowerCase());
      const link = row.linkId.toLowerCase(), known = links.get(link);
      if (known !== undefined && known !== row.expectedLinkVersion) return of(false);
      links.set(link, row.expectedLinkVersion);
    }
    return this.send('POST', batch.workspaceId, '/requests/review', {
      approve: batch.decision === 'approve',
      items: batch.items.map(row => ({ requestId: row.requestId, linkId: row.linkId,
        expectedRequestVersionNo: row.expectedRequestVersion, expectedLinkVersionNo: row.expectedLinkVersion }))
    }, {}, isCurrent, response => data(response)?.['reviewed'] === true).pipe(map(result => result === true));
  }

  private send<T>(method: 'GET' | 'POST', workspaceId: string, path: string, body: unknown,
    params: Record<string, string>, isCurrent: () => boolean, project: (response: unknown) => T | null): Observable<T | null> {
    return defer(() => {
      const sessionCurrent = this.auth.captureCurrentRequestGuard();
      const current = () => sessionCurrent() && isCurrent();
      if (!admissionId(workspaceId) || !current()) return of(null);
      return this.http.request<unknown>(method, '/api/workspaces/' + encodeURIComponent(workspaceId) + '/admission' + path,
        { params, body, withCredentials: true, context: new HttpContext().set(HTTP_CURRENT_REQUEST_GUARD, current) })
        .pipe(map(response => current() ? project(response) : null));
    }).pipe(catchError(() => of(null)));
  }
}
