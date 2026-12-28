import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AuthSessionFacade, COGLATAS_AUTH_SESSION_MOCK, DEFAULT_AUTH_SESSION } from '../../../core/auth/auth-session.facade';
import { authSessionInterceptor } from '../../../core/auth/auth-session.interceptor';
import { WorkspaceAdmissionApplicantApi, WorkspaceAdmissionOwnReceipt, parseOwnAdmissionReceipt } from './workspace-admission-applicant.api';
import { WorkspaceAdmissionApplicantState } from './workspace-admission-applicant-state';

const token = 'a'.repeat(64);
const workspaceId = '00000000-0000-4000-8000-000000000001';
const requestId = '00000000-0000-4000-8000-000000000002';
const receipt = (status: WorkspaceAdmissionOwnReceipt['status']): WorkspaceAdmissionOwnReceipt => ({
  workspaceId, workspaceName: 'Synthetic workspace', status, requestId: status === 'eligible' ? null : requestId
});

describe('WorkspaceAdmissionApplicantApi and state', () => {
  let http: HttpTestingController;
  let auth: AuthSessionFacade;
  let api: WorkspaceAdmissionApplicantApi;
  let active: boolean;
  let state: WorkspaceAdmissionApplicantState;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(withInterceptors([authSessionInterceptor])),
        provideHttpClientTesting(), { provide: COGLATAS_AUTH_SESSION_MOCK, useValue: DEFAULT_AUTH_SESSION }]
    });
    http = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthSessionFacade);
    api = new WorkspaceAdmissionApplicantApi(TestBed.inject(HttpClient), auth);
    active = true;
    state = new WorkspaceAdmissionApplicantState(api, token, () => active);
  });

  afterEach(() => {
    state.dispose();
    http.verify();
  });

  function csrf(): void {
    http.expectOne('/api/security/csrf-token').flush({ token: 'synthetic-csrf', headerName: 'X-CSRF-Token' });
  }

  function expectTokenPost(path: string) {
    const request = http.expectOne(path);
    expect(request.request.method).toBe('POST');
    expect(request.request.urlWithParams).toBe(path);
    expect(request.request.body).toEqual({ token });
    expect(request.request.withCredentials).toBe(true);
    expect(request.request.headers.get('X-CSRF-Token')).toBe('synthetic-csrf');
    return request;
  }

  it('projects only allowed receipt fields and rejects malformed identity/status', () => {
    expect(parseOwnAdmissionReceipt({ data: { ...receipt('pending'), tokenHash: token, applicantUserId: requestId } }))
      .toEqual(receipt('pending'));
    expect(parseOwnAdmissionReceipt({ data: { ...receipt('pending'), requestId: null } })).toBeNull();
    expect(parseOwnAdmissionReceipt({ data: { ...receipt('eligible'), requestId } })).toBeNull();
    expect(parseOwnAdmissionReceipt({ data: { ...receipt('pending'), status: 'other' } })).toBeNull();
  });

  it('does not dispatch a token if the parent changes during CSRF acquisition', () => {
    state.refresh();
    active = false;
    csrf();
    http.expectNone('/api/admission/own');
    expect(state.projection()).toBeNull();
    expect(state.working()).toBe(false);
  });

  it('does not dispatch under a replacement auth snapshot even for the same user', () => {
    const results: unknown[] = [];
    api.readOwn(token, () => true).subscribe(value => results.push(value));
    auth.setMockSession({ ...DEFAULT_AUTH_SESSION });
    csrf();
    http.expectNone('/api/admission/own');
    expect(results).toEqual([null]);
  });

  it('never reuses an old state owner after an authenticated snapshot replacement', () => {
    state.refresh();
    csrf();
    expectTokenPost('/api/admission/own').flush({ data: receipt('eligible') });
    const intent = state.projection()!;
    auth.setMockSession({ ...DEFAULT_AUTH_SESSION });
    state.submit(intent);
    state.refresh();
    http.expectNone('/api/admission/submit');
    http.expectNone('/api/admission/own');
    expect(state.projection()).toBeNull();
  });

  it('submits exactly once for a current explicit projection then reads the authoritative result', () => {
    state.refresh();
    csrf();
    expectTokenPost('/api/admission/own').flush({ data: receipt('eligible') });
    const intent = state.projection()!;
    state.submit({ ...intent, projectionId: 'old-projection' });
    http.expectNone('/api/admission/submit');
    state.submit(intent);
    state.submit(intent);
    expect(state.projection()).toBeNull();
    expectTokenPost('/api/admission/submit').flush({ data: { workspaceId, requestId, status: 'Pending' } });
    expectTokenPost('/api/admission/own').flush({ data: receipt('pending') });
    expect(state.projection()?.status).toBe('pending');
    expect(JSON.stringify(state.projection())).not.toContain(token);
    state.submit(intent);
    http.expectNone('/api/admission/submit');
  });

  it('reconciles an uncertain submit without automatically repeating the mutation', () => {
    state.refresh();
    csrf();
    expectTokenPost('/api/admission/own').flush({ data: receipt('eligible') });
    state.submit(state.projection()!);
    expectTokenPost('/api/admission/submit').flush({ error: { message: 'Synthetic failure' } },
      { status: 500, statusText: 'Server Error' });
    expectTokenPost('/api/admission/own').flush({ data: receipt('approved') });
    expect(state.projection()?.status).toBe('approved');
    http.expectNone('/api/admission/submit');
  });

  it('does not retry a guarded CSRF rejection or publish server error content', () => {
    const results: unknown[] = [];
    api.submit(token, workspaceId, () => active).subscribe(value => results.push(value));
    csrf();
    expectTokenPost('/api/admission/submit').flush({ error: 'CSRF rejected ' + token },
      { status: 403, statusText: 'Forbidden' });
    http.expectNone('/api/security/csrf-token');
    http.expectNone('/api/admission/submit');
    expect(results).toEqual([false]);
  });

  it('disposes in-flight reads and refuses future work after navigation', () => {
    state.refresh();
    csrf();
    const request = expectTokenPost('/api/admission/own');
    state.dispose();
    expect(request.cancelled).toBe(true);
    expect(state.projection()).toBeNull();
    state.refresh();
    http.expectNone('/api/admission/own');
  });

  it('discards stale responses and never switches the previously established workspace after failure', () => {
    state.refresh();
    csrf();
    expectTokenPost('/api/admission/own').flush({ data: receipt('eligible') });
    state.refresh();
    expectTokenPost('/api/admission/own').flush(null);
    state.refresh();
    expectTokenPost('/api/admission/own').flush({ data: { ...receipt('eligible'), workspaceId: requestId } });
    expect(state.projection()?.status).toBe('unavailable');
    state.refresh();
    const old = expectTokenPost('/api/admission/own');
    active = false;
    old.flush({ data: receipt('pending') });
    expect(state.projection()).toBeNull();
  });
});
