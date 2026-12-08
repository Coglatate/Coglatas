import { HttpParams, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { FrontendFeatureFlagsService } from '../feature-flags/frontend-feature-flags.service';
import { AuthSessionFacade } from './auth-session.facade';
import { GOOGLE_SIGN_IN_NAVIGATION, GoogleSignInService } from './google-sign-in.service';

describe('GoogleSignInService', () => {
  const navigate = vi.fn();
  let service: GoogleSignInService;
  let flags: FrontendFeatureFlagsService;
  let http: HttpTestingController;

  function target(): string {
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({
      client_id: 'synthetic-client',
      redirect_uri: document.location.origin + '/api/auth/google/callback',
      response_type: 'code',
      code_challenge_method: 'S256',
      state: 'synthetic-state',
      nonce: 'synthetic-nonce',
      code_challenge: 'synthetic-challenge'
    }).toString();
    return url.href;
  }

  function begin(invite?: string) {
    const error = vi.fn();
    service.begin(invite).subscribe({ error });
    http.expectOne('/api/security/csrf-token').flush({ token: 'synthetic-csrf', headerName: 'X-CSRF-Token' });
    const request = http.expectOne('/api/auth/google/start');
    expect(request.request.method).toBe('POST');
    expect(request.request.withCredentials).toBe(true);
    expect(request.request.headers.get('X-CSRF-Token')).toBe('synthetic-csrf');
    expect(request.request.body).toBeInstanceOf(HttpParams);
    expect((request.request.body as HttpParams).keys()).toEqual(invite === undefined ? [] : ['inviteToken']);
    if (invite !== undefined) expect((request.request.body as HttpParams).get('inviteToken')).toBe(invite);
    expect(request.request.urlWithParams).toBe('/api/auth/google/start');
    return { request, error };
  }

  beforeEach(() => {
    navigate.mockReset();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(), provideHttpClientTesting(),
        { provide: AuthSessionFacade, useValue: { csrfCacheKey: () => 'test-tenant' } },
        { provide: GOOGLE_SIGN_IN_NAVIGATION, useValue: navigate }
      ]
    });
    service = TestBed.inject(GoogleSignInService);
    flags = TestBed.inject(FrontendFeatureFlagsService);
    flags.setForTesting({});
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('defaults to disabled without making an authentication request', () => {
    const error = vi.fn();
    service.begin().subscribe({ error });
    expect(error).toHaveBeenCalledOnce();
    expect(navigate).not.toHaveBeenCalled();
    http.expectNone('/api/security/csrf-token');
    http.expectNone('/api/auth/google/start');
  });

  it.each([undefined, 'synthetic-invite'])('starts a protected browser navigation (invite=%s)', (invite) => {
    flags.setForTesting({ 'authentication.google': true });
    const { request, error } = begin(invite);
    const authorizationUrl = target();
    request.flush({ authorizationUrl });
    expect(error).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledExactlyOnceWith(authorizationUrl);
    expect(window.localStorage.getItem('synthetic-invite')).toBeNull();
    expect(window.sessionStorage.getItem('synthetic-invite')).toBeNull();
  });

  it.each([
    'wrong-origin', 'wrong-path', 'wrong-callback', 'duplicate-state', 'missing-pkce', 'invalid-type'
  ])('rejects an unapproved authorization response (%s)', (scenario) => {
    flags.setForTesting({ 'authentication.google': true });
    const { request, error } = begin();
    const url = new URL(target());
    switch (scenario) {
      case 'wrong-origin': url.hostname = 'unapproved.example.test'; break;
      case 'wrong-path': url.pathname = '/other'; break;
      case 'wrong-callback': url.searchParams.set('redirect_uri', 'https://unapproved.example.test/'); break;
      case 'duplicate-state': url.searchParams.append('state', 'duplicate'); break;
      case 'missing-pkce': url.searchParams.delete('code_challenge'); break;
    }
    request.flush({ authorizationUrl: scenario === 'invalid-type' ? 42 : url.href });
    expect(error).toHaveBeenCalledOnce();
    expect(navigate).not.toHaveBeenCalled();
  });
});
