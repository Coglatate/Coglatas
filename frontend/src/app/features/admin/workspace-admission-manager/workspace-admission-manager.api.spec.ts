import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AuthSessionFacade, COGLATAS_AUTH_SESSION_MOCK, DEFAULT_AUTH_SESSION } from '../../../core/auth/auth-session.facade';
import { authSessionInterceptor } from '../../../core/auth/auth-session.interceptor';
import { AdmissionReviewBatch, AdmissionReviewRow } from '../workspace-admission-review/workspace-admission-review.component';
import { AdmissionLinkRow, WorkspaceAdmissionManagerApi, parseAdmissionLinks, parseAdmissionRequests } from './workspace-admission-manager.api';
import { WorkspaceAdmissionManagerState } from './workspace-admission-manager-state';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const linkId = '00000000-0000-4000-8000-000000000002';
const requestId = '00000000-0000-4000-8000-000000000003';
const path = '/api/workspaces/' + workspaceId + '/admission';
const origin = 'https://portal.example.test';
const token = 'a'.repeat(64);
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aW5kAAAAASUVORK5CYII=';
const now = '2026-12-14T00:00:00Z', until = '2026-12-21T00:00:00Z';
const link: AdmissionLinkRow = { linkId, issuedAtUtc: now, expiresAtUtc: until, revokedAtUtc: null, requestLimit: 10,
  submittedRequestCount: 1, versionNo: 2 };
const row: AdmissionReviewRow = { linkId, requestId, applicantName: 'Synthetic applicant', requestedAtUtc: now,
  reviewUntilUtc: until, status: 'Pending', requestVersion: 1, linkVersion: 2, reviewAllowed: true };
const envelope = (items: readonly unknown[], nextCursor: unknown = null) => ({ data: { workspaceId, items, nextCursor } });

describe('WorkspaceAdmissionManagerApi and state', () => {
  let http: HttpTestingController;
  let auth: AuthSessionFacade;
  let api: WorkspaceAdmissionManagerApi;
  let state: WorkspaceAdmissionManagerState;
  let active: boolean;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse(now));
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(withInterceptors([authSessionInterceptor])),
        provideHttpClientTesting(), { provide: COGLATAS_AUTH_SESSION_MOCK, useValue: DEFAULT_AUTH_SESSION }]
    });
    http = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthSessionFacade);
    api = new WorkspaceAdmissionManagerApi(TestBed.inject(HttpClient), auth, origin);
    active = true;
    state = new WorkspaceAdmissionManagerState(api, workspaceId, () => 'Unavailable applicant', () => active);
  });

  afterEach(() => {
    state.dispose();
    http.verify();
    vi.useRealTimers();
  });

  function list(links: readonly AdmissionLinkRow[] = [link], rows: readonly AdmissionReviewRow[] = [row]): void {
    const l = http.expectOne(path + '/links?take=50');
    const r = http.expectOne(path + '/requests?take=50');
    expect(l.request.withCredentials).toBe(true);
    expect(r.request.withCredentials).toBe(true);
    l.flush(envelope(links));
    r.flush(envelope(rows));
  }

  function load(): void {
    state.refresh();
    list();
    expect(state.status()).toBe('ready');
  }

  function csrf(): void {
    http.expectOne('/api/security/csrf-token').flush({ token: 'synthetic-csrf', headerName: 'X-CSRF-Token' });
  }

  function review(): AdmissionReviewBatch {
    return { workspaceId, contextId: state.contextId, pageId: state.page()!.pageId, decision: 'approve',
      items: [{ requestId, linkId, expectedRequestVersion: 1, expectedLinkVersion: 2 }] };
  }

  it('strictly projects page rows, omits secrets and refuses malformed metadata or cursors', () => {
    expect(parseAdmissionLinks(envelope([{ ...link, tokenHash: token, url: token }]), workspaceId)?.items)
      .toEqual([link]);
    expect(parseAdmissionLinks(envelope([link, link]), workspaceId)).toBeNull();
    expect(parseAdmissionLinks(envelope([{ ...link, submittedRequestCount: 11 }]), workspaceId)).toBeNull();
    expect(parseAdmissionLinks(envelope([link], { issuedAtUtc: now, linkId }), workspaceId)).toBeNull();
    expect(parseAdmissionRequests(envelope([{ ...row, applicantName: null, email: 'synthetic@example.invalid' }]),
      workspaceId, 'Unavailable applicant')?.items[0].applicantName).toBe('Unavailable applicant');
    expect(parseAdmissionRequests(envelope([{ ...row, requestVersion: 0 }]), workspaceId, 'Unknown')).toBeNull();
  });

  it('projects explicit null and valid UTC revocation timestamps and rejects malformed values', () => {
    expect(parseAdmissionLinks(envelope([link]), workspaceId)?.items[0].revokedAtUtc).toBeNull();
    expect(parseAdmissionLinks(envelope([{ ...link, revokedAtUtc: now }]), workspaceId)?.items[0].revokedAtUtc)
      .toBe(now);
    for (const revokedAtUtc of [undefined, '', 'invalid', '2026-12-14T00:00:00+09:00', 0, false, {}]) {
      expect(parseAdmissionLinks(envelope([{ ...link, revokedAtUtc }]), workspaceId)).toBeNull();
    }
  });

  it('keeps manager actions closed until both current authorized reads succeed', () => {
    state.refresh();
    http.expectOne(path + '/links?take=50').flush(envelope([link]));
    expect(state.context().canReview).toBe(false);
    http.expectOne(path + '/requests?take=50').flush({ error: 'denied' }, { status: 404, statusText: 'Not Found' });
    expect(state.status()).toBe('unavailable');
    expect(state.links()).toBeNull();
    expect(state.page()).toBeNull();
    state.issue({ workspaceId, contextId: state.contextId, requestLimit: 10, validForDays: 7 });
    http.expectNone('/api/security/csrf-token');
  });

  it('sends exact current review versions and reconciles without optimistic decisions', () => {
    load();
    const intent = review();
    state.review({ ...intent, pageId: 'stale-page' });
    state.review({ ...intent, items: [{ ...intent.items[0], expectedLinkVersion: 1 }] });
    http.expectNone('/api/security/csrf-token');
    state.review(intent);
    state.review(intent);
    csrf();
    const post = http.expectOne(path + '/requests/review');
    expect(post.request.headers.get('X-CSRF-Token')).toBe('synthetic-csrf');
    expect(post.request.body).toEqual({ approve: true,
      items: [{ requestId, linkId, expectedRequestVersionNo: 1, expectedLinkVersionNo: 2 }] });
    expect(state.page()).toBeNull();
    post.flush({ data: { reviewed: true } });
    list([link], [{ ...row, status: 'Approved', reviewAllowed: false, requestVersion: 2 }]);
    expect(state.command()).toBe('confirmed');
    expect(state.page()?.rows[0].status).toBe('Approved');
    expect(state.page()?.pageId).not.toBe(intent.pageId);
  });

  it('reconciles an uncertain revoke and does not repeat the mutation', () => {
    load();
    state.revoke(linkId, 1);
    http.expectNone('/api/security/csrf-token');
    state.revoke(linkId, 2);
    csrf();
    const post = http.expectOne(path + '/links/' + linkId + '/revoke');
    expect(post.request.body).toEqual({ expectedLinkVersionNo: 2 });
    post.flush({ error: 'Synthetic failure' }, { status: 500, statusText: 'Server Error' });
    list([{ ...link, revokedAtUtc: now, versionNo: 3 }], [row]);
    expect(state.command()).toBe('uncertain');
    expect(state.links()?.items[0].revokedAtUtc).toBe(now);
    http.expectNone(path + '/links/' + linkId + '/revoke');
  });

  it('retains the valid creation-only response until dismissal without reissuing', () => {
    load();
    const draft = { workspaceId, contextId: state.contextId, requestLimit: 10, validForDays: 7 };
    state.issue(draft);
    csrf();
    const post = http.expectOne(path + '/links');
    expect(post.request.body).toEqual({ requestLimit: 10, validForDays: 7 });
    post.flush({ data: { linkId, workspaceId, requestLimit: 10, versionNo: 1, expiresAtUtc: until,
      url: origin + '/app/join/workspace#token=' + token, pngBase64: png } }, { status: 201, statusText: 'Created' });
    expect(state.share()?.url).toContain(token);
    expect(state.page()).toBeNull();
    expect(state.canIssue()).toBe(true);
    state.issue(draft);
    http.expectNone(path + '/links');
    state.dismissShare();
    expect(state.share()).toBeNull();
    list();
    expect(state.status()).toBe('ready');
  });

  it('refuses a mismatched origin on the creation-only response', () => {
    load();
    state.issue({ workspaceId, contextId: state.contextId, requestLimit: 10, validForDays: 7 });
    csrf();
    http.expectOne(path + '/links').flush({ data: { linkId, workspaceId, requestLimit: 10, versionNo: 1,
      expiresAtUtc: until, url: 'https://foreign.example.test/app/join/workspace#token=' + token, pngBase64: png } });
    expect(state.share()).toBeNull();
    expect(state.command()).toBe('uncertain');
    expect(state.status()).toBe('unavailable');
  });

  it('does not dispatch after authenticated snapshot replacement during CSRF acquisition', () => {
    load();
    state.review(review());
    auth.setMockSession({ ...DEFAULT_AUTH_SESSION });
    csrf();
    http.expectNone(path + '/requests/review');
    expect(state.page()).toBeNull();
    expect(state.share()).toBeNull();
  });

  it('disposes in-flight reads on navigation and refuses late responses after scope invalidation', () => {
    state.refresh();
    const l = http.expectOne(path + '/links?take=50');
    const r = http.expectOne(path + '/requests?take=50');
    active = false;
    l.flush(envelope([link]));
    expect(r.cancelled).toBe(true);
    expect(state.links()).toBeNull();
    expect(state.page()).toBeNull();
    state.refresh();
    http.expectNone(path + '/links?take=50');
  });
});
