import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { vi } from 'vitest';

import { routes } from '../../../app.routes';
import {
  COGLATAS_AUTH_SESSION_MOCK,
  ANONYMOUS_AUTH_SESSION
} from '../../../core/auth/auth-session.facade';
import { authSessionInterceptor } from '../../../core/auth/auth-session.interceptor';
import { COGLATAS_INVITE_REGISTRATION_SCENARIO, InviteRegistrationFacade } from '../invite-registration.facade';
import { INVITE_REGISTRATION_SCENARIOS } from '../invite-registration.mock';
import { InviteRegistrationScenario } from '../invite-registration.types';
import { InviteRegistrationFormComponent } from '../invite-registration-form/invite-registration-form.component';
import { InviteRegistrationPageComponent } from './invite-registration-page.component';

const routeWithToken = (token: string | null) => ({
  snapshot: {
    queryParamMap: convertToParamMap(token ? { token } : {})
  }
});

const renderPage = async (
  scenario: InviteRegistrationScenario = INVITE_REGISTRATION_SCENARIOS.defaultValid,
  token: string | null = 'safe-test-token'
): Promise<ComponentFixture<InviteRegistrationPageComponent>> => {
  await TestBed.configureTestingModule({
    imports: [InviteRegistrationPageComponent],
    providers: [
      provideRouter(routes),
      { provide: COGLATAS_INVITE_REGISTRATION_SCENARIO, useValue: scenario },
      { provide: ActivatedRoute, useValue: routeWithToken(token) }
    ]
  }).compileComponents();

  const fixture = TestBed.createComponent(InviteRegistrationPageComponent);
  fixture.detectChanges();
  return fixture;
};

const renderPageWithApi = async (
  token: string | null = 'safe-api-token',
  observeHistory = false
) => {
  await TestBed.configureTestingModule({
    imports: [InviteRegistrationPageComponent],
    providers: [
      provideRouter(routes),
      provideHttpClient(withInterceptors([authSessionInterceptor])),
      provideHttpClientTesting(),
      {
        provide: COGLATAS_AUTH_SESSION_MOCK,
        useValue: ANONYMOUS_AUTH_SESSION
      },
      { provide: ActivatedRoute, useValue: routeWithToken(token) }
    ]
  }).compileComponents();

  const router = TestBed.inject(Router);
  if (observeHistory) {
    const query = token ? '?token=' + encodeURIComponent(token) + '&ref=mail' : '?ref=mail';
    Object.defineProperty(router, 'url', { configurable: true, get: () => '/register/invite' + query });
  }
  const navigation = observeHistory ? vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true) : null;
  const fixture = TestBed.createComponent(InviteRegistrationPageComponent);
  fixture.detectChanges();
  return { fixture, httpMock: TestBed.inject(HttpTestingController), navigation };
};

const textContent = (fixture: ComponentFixture<InviteRegistrationPageComponent>): string =>
  (fixture.nativeElement as HTMLElement).textContent ?? '';

// Validation is a POST, so the CSRF token is fetched first and cached for later requests.
const expectValidation = (httpMock: HttpTestingController, token: string) => {
  httpMock.expectOne('/api/security/csrf-token').flush({
    token: 'csrf-register',
    headerName: 'X-CSRF-Token'
  });
  const request = httpMock.expectOne('/api/invites/validate');
  expect(request.request.method).toBe('POST');
  expect(request.request.body).toEqual({ token });
  expect(request.request.urlWithParams).not.toContain(token);
  return request;
};

const getForm = (fixture: ComponentFixture<InviteRegistrationPageComponent>): InviteRegistrationFormComponent =>
  fixture.debugElement.query(By.directive(InviteRegistrationFormComponent)).componentInstance as InviteRegistrationFormComponent;

describe('InviteRegistrationPageComponent', () => {
  beforeEach(() => window.localStorage.setItem('coglatas.locale', 'en'));
  afterEach(() => window.localStorage.removeItem('coglatas.locale'));
  afterEach(() => TestBed.resetTestingModule());

  it('configures the /app/register/invite Angular route segment', () => {
    expect(routes.some((route) => route.path === 'register/invite')).toBe(true);
  });

  it('shows a safe unusable-link state when the token is absent', async () => {
    const fixture = await renderPage(INVITE_REGISTRATION_SCENARIOS.defaultValid, null);

    expect(textContent(fixture)).toContain('This invite link is incomplete. Ask for a new invite URL.');
    expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="invite-registration-form"]')).toBeNull();
  });

  it('does not render the token value', async () => {
    const token = 'SENSITIVE-INVITE-TOKEN-123';
    const fixture = await renderPage(INVITE_REGISTRATION_SCENARIOS.defaultValid, token);

    expect((fixture.nativeElement as HTMLElement).innerHTML).not.toContain(token);
    expect(textContent(fixture)).not.toContain(token);
  });

  it('replaces the current history entry to remove the invite token from the URL', async () => {
    await TestBed.configureTestingModule({
      imports: [InviteRegistrationPageComponent],
      providers: [
        provideRouter(routes),
        { provide: COGLATAS_INVITE_REGISTRATION_SCENARIO, useValue: INVITE_REGISTRATION_SCENARIOS.defaultValid },
        { provide: ActivatedRoute, useValue: routeWithToken('SENSITIVE-INVITE-TOKEN-123') }
      ]
    }).compileComponents();
    const router = TestBed.inject(Router);
    Object.defineProperty(router, 'url', {
      configurable: true,
      get: () => '/register/invite?token=SENSITIVE-INVITE-TOKEN-123&ref=mail'
    });
    const navigateSpy = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);

    TestBed.createComponent(InviteRegistrationPageComponent).detectChanges();

    expect(navigateSpy).toHaveBeenCalledTimes(1);
    const [target, extras] = navigateSpy.mock.calls[0];
    expect(router.serializeUrl(target as never)).toBe('/register/invite?ref=mail');
    expect(extras).toEqual({ replaceUrl: true });
  });

  it('renders email as display-only', async () => {
    const fixture = await renderPage();

    const email = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>('[data-testid="invite-email"]');
    expect(email?.readOnly).toBe(true);
    expect(email?.value).toBe('mock-invitee@example.invalid');
  });

  it('validates a real invite token and renders the registration form', async () => {
    const { fixture, httpMock } = await renderPageWithApi('safe-api-token');

    expectValidation(httpMock, 'safe-api-token').flush({
      valid: true,
      email: 'new-user@example.invalid',
      role: 'Member',
      tenantName: 'Coglatas Portal',
      workspaceName: 'Default Workspace',
      expiresAt: '2026-07-13T00:00:00Z'
    });
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="invite-registration-form"]')).not.toBeNull();
    expect(textContent(fixture)).toContain('new-user@example.invalid');
    expect(textContent(fixture)).toContain('Member');
    expect(textContent(fixture)).toContain('Default Workspace');
    httpMock.verify();
  });

  it('shows a clear unusable-link state for an invalid token', async () => {
    const { fixture, httpMock } = await renderPageWithApi('bad-token');

    expectValidation(httpMock, 'bad-token').flush(
      {
        title: 'Invite validation failed.',
        detail: 'Invite is invalid.'
      },
      { status: 400, statusText: 'Bad Request' }
    );
    fixture.detectChanges();

    const panel = (fixture.nativeElement as HTMLElement).querySelector('[data-testid="invite-token-state-panel"]');
    expect(panel?.getAttribute('data-status')).toBe('invalid');
    expect(textContent(fixture)).toContain('Invite is invalid.');
    expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="invite-registration-form"]')).toBeNull();
    httpMock.verify();
  });

  it('shows distinct expired, revoked, and already-used token states', async () => {
    const expired = await renderPageWithApi('expired-token');
    expectValidation(expired.httpMock, 'expired-token').flush(
      { detail: 'Invite has expired.' },
      { status: 400, statusText: 'Bad Request' }
    );
    expired.fixture.detectChanges();
    expect(
      (expired.fixture.nativeElement as HTMLElement)
        .querySelector('[data-testid="invite-token-state-panel"]')
        ?.getAttribute('data-status')
    ).toBe('expired');
    expired.httpMock.verify();

    TestBed.resetTestingModule();
    const revoked = await renderPageWithApi('revoked-token');
    expectValidation(revoked.httpMock, 'revoked-token').flush(
      { detail: 'Invite was revoked.' },
      { status: 400, statusText: 'Bad Request' }
    );
    revoked.fixture.detectChanges();
    expect(
      (revoked.fixture.nativeElement as HTMLElement)
        .querySelector('[data-testid="invite-token-state-panel"]')
        ?.getAttribute('data-status')
    ).toBe('revoked');
    revoked.httpMock.verify();

    TestBed.resetTestingModule();
    const used = await renderPageWithApi('used-token');
    expectValidation(used.httpMock, 'used-token').flush(
      { detail: 'Invite has already been used.' },
      { status: 400, statusText: 'Bad Request' }
    );
    used.fixture.detectChanges();
    expect(
      (used.fixture.nativeElement as HTMLElement)
        .querySelector('[data-testid="invite-token-state-panel"]')
        ?.getAttribute('data-status')
    ).toBe('alreadyAccepted');
    used.httpMock.verify();
  });

  it('accepts a valid invite, bootstraps the authenticated session, and navigates to workspaces', async () => {
    const { fixture, httpMock } = await renderPageWithApi('safe-api-token');
    const router = TestBed.inject(Router);
    const navigateSpy = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);

    expectValidation(httpMock, 'safe-api-token').flush({
      valid: true,
      email: 'new-user@example.invalid',
      role: 'Member',
      tenantName: 'Coglatas Portal',
      workspaceName: 'Default Workspace',
      expiresAt: '2026-07-13T00:00:00Z'
    });
    fixture.detectChanges();

    const form = getForm(fixture);
    form.form.setValue({
      displayName: 'New User',
      password: 'Password123',
      confirmPassword: 'Password123'
    });
    form.submit();

    const acceptRequest = httpMock.expectOne('/api/invites/accept');
    expect(acceptRequest.request.withCredentials).toBe(true);
    expect(acceptRequest.request.headers.get('X-CSRF-Token')).toBe('csrf-register');
    expect(acceptRequest.request.body).toEqual({
      token: 'safe-api-token',
      displayName: 'New User',
      password: 'Password123'
    });
    acceptRequest.flush({ ok: true });

    httpMock.expectOne('/api/auth/me').flush({
      userId: 'user-a',
      displayName: 'New User',
      email: 'new-user@example.invalid',
      systemRole: 'User',
      status: 'Active',
      capabilities: ['workspace:view'],
      currentWorkspace: {
        id: 'workspace-a',
        name: 'Workspace A'
      },
      workspaces: [
        {
          id: 'workspace-a',
          name: 'Workspace A'
        }
      ]
    });
    httpMock.expectOne('/api/tenants/current').flush({
      tenantId: 'tenant-a',
      tenantSlug: 'tenant-a',
      isAvailable: true,
      isPlatformScope: false,
      displayName: 'Tenant A',
      status: 'Active',
      currentUserRole: 'Member',
      appMode: 'SaaS',
      allowTenantSwitching: true
    });
    fixture.detectChanges();

    expect(navigateSpy).toHaveBeenCalledWith('/workspaces');
    expect(TestBed.inject(InviteRegistrationFacade).bootstrapActions()).toEqual([
      'clearAnonymousState',
      'fetchCurrentUser',
      'fetchCurrentTenant',
      'fetchNavigation',
      'fetchCsrfToken',
      'navigateTargetWorkspace'
    ]);
    httpMock.verify();
  });

  it('does not create fake signed-in UI when invite acceptance fails', async () => {
    const { fixture, httpMock } = await renderPageWithApi('safe-api-token');
    const router = TestBed.inject(Router);
    const navigateSpy = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);

    expectValidation(httpMock, 'safe-api-token').flush({
      valid: true,
      email: 'new-user@example.invalid',
      role: 'Member',
      tenantName: 'Coglatas Portal',
      workspaceName: 'Default Workspace',
      expiresAt: '2026-07-13T00:00:00Z'
    });
    fixture.detectChanges();

    const form = getForm(fixture);
    form.form.setValue({
      displayName: 'New User',
      password: 'Password123',
      confirmPassword: 'Password123'
    });
    form.submit();

    httpMock.expectOne('/api/invites/accept').flush(
      {
        detail: 'Invite was revoked.'
      },
      { status: 400, statusText: 'Bad Request' }
    );
    fixture.detectChanges();

    expect(textContent(fixture)).toContain('Invite was revoked.');
    expect(navigateSpy).not.toHaveBeenCalled();
    expect(TestBed.inject(InviteRegistrationFacade).bootstrapActions()).toEqual([]);
    httpMock.expectNone('/api/auth/me');
    httpMock.verify();
  });

  it('does not trim password before submit model construction', async () => {
    const fixture = await renderPage();
    const form = getForm(fixture);

    form.form.setValue({
      displayName: ' Mock Invitee ',
      password: '  mock-password  ',
      confirmPassword: '  mock-password  '
    });
    form.submit();
    fixture.detectChanges();

    expect(TestBed.inject(InviteRegistrationFacade).submittedModel()?.password).toBe('  mock-password  ');
    expect(TestBed.inject(InviteRegistrationFacade).submittedModel()?.displayName).toBe('Mock Invitee');
  });

  it('blocks submit when confirm password does not match', async () => {
    const fixture = await renderPage();
    const form = getForm(fixture);

    form.form.setValue({
      displayName: 'Mock Invitee',
      password: 'mock-password-a',
      confirmPassword: 'mock-password-b'
    });
    form.submit();
    fixture.detectChanges();

    expect(TestBed.inject(InviteRegistrationFacade).submittedModel()).toBeNull();
    expect(textContent(fixture)).toContain('Passwords must match.');
  });

  it.each(['display-name', 'password', 'confirm-password'])('marks required %s invalid only after blur', async (field) => {
    const fixture = await renderPage();
    const root = fixture.nativeElement as HTMLElement;
    const control = root.querySelector<HTMLInputElement>(`[data-testid="invite-${field}"]`)!;

    expect(control.hasAttribute('aria-invalid')).toBe(false);
    control.dispatchEvent(new Event('blur'));
    fixture.detectChanges();

    expect(control.getAttribute('aria-invalid')).toBe('true');
    const error = root.querySelector(`#invite-${field}-error[role="alert"]`);
    expect(error?.textContent?.trim()).toBeTruthy();
    expect(control.getAttribute('aria-describedby')?.split(' ')).toContain(`invite-${field}-error`);
  });

  it('marks only the confirmation invalid for a mismatch and clears the state on correction', async () => {
    const fixture = await renderPage();
    const form = getForm(fixture);
    form.form.controls.displayName.setValue('Invite recipient');
    form.form.controls.password.setValue('Matching-password-01');
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const confirmation = root.querySelector<HTMLInputElement>('[data-testid="invite-confirm-password"]')!;
    const submit = root.querySelector<HTMLButtonElement>('[data-testid="invite-submit"]')!;
    confirmation.value = 'Different-password-02';
    confirmation.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(confirmation.hasAttribute('aria-invalid')).toBe(false);

    confirmation.dispatchEvent(new Event('blur'));
    fixture.detectChanges();
    expect(confirmation.getAttribute('aria-invalid')).toBe('true');
    expect(root.querySelector('[data-testid="invite-password"]')?.hasAttribute('aria-invalid')).toBe(false);
    expect(confirmation.getAttribute('aria-describedby')).toBe('invite-confirm-password-error');
    expect(root.querySelectorAll('#invite-confirm-password-error')).toHaveLength(1);
    expect(root.querySelector('#invite-confirm-password-error[role="alert"]')?.textContent).toContain('Passwords must match.');
    expect(submit.disabled).toBe(true);

    confirmation.value = 'Matching-password-01';
    confirmation.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(confirmation.hasAttribute('aria-invalid')).toBe(false);
    expect(confirmation.hasAttribute('aria-describedby')).toBe(false);
    expect(root.querySelector('#invite-confirm-password-error')).toBeNull();
    expect(submit.disabled).toBe(false);
  });

  it('links each visible field error to one alert and removes the link on correction', async () => {
    const fixture = await renderPage();
    const registration = getForm(fixture);
    const root = fixture.nativeElement as HTMLElement;
    const links = [
      { field: 'display-name', help: [] },
      { field: 'password', help: ['invite-password-help'] },
      { field: 'confirm-password', help: [] }
    ];

    registration.form.markAllAsTouched();
    fixture.detectChanges();

    for (const { field, help } of links) {
      const id = `invite-${field}-error`;
      const input = root.querySelector(`[data-testid="invite-${field}"]`)!;
      expect(input.getAttribute('aria-describedby')?.split(' ')).toEqual([...help, id]);
      expect(root.querySelectorAll(`#${id}`)).toHaveLength(1);
      expect(root.querySelector(`#${id}`)?.getAttribute('role')).toBe('alert');
      expect(root.querySelector(`#${id}`)?.textContent?.trim()).toBeTruthy();
    }

    registration.form.setValue({ displayName: 'Invite recipient', password: 'Matching-password-01', confirmPassword: 'Matching-password-01' });
    fixture.detectChanges();

    for (const { field, help } of links) {
      const input = root.querySelector(`[data-testid="invite-${field}"]`)!;
      expect(input.getAttribute('aria-describedby')).toBe(help.join(' ') || null);
      expect(root.querySelector(`#invite-${field}-error`)).toBeNull();
    }
  });

  it('does not render registration submit in legacy backend transaction gated state', async () => {
    const fixture = await renderPage(INVITE_REGISTRATION_SCENARIOS.backendTransactionGated);

    const submit = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('[data-testid="invite-submit"]');
    expect(submit).toBeNull();
    expect(textContent(fixture)).toContain('This invite flow is blocked by an older backend contract.');
  });

  it('does not reveal target tenant or workspace details in invalid, expired, or revoked states', async () => {
    const invalid = await renderPage(INVITE_REGISTRATION_SCENARIOS.invalidToken);
    expect(textContent(invalid)).not.toContain('Mock Tenant');
    expect(textContent(invalid)).not.toContain('Mock Workspace');

    TestBed.resetTestingModule();
    const expired = await renderPage(INVITE_REGISTRATION_SCENARIOS.expiredToken);
    expect(textContent(expired)).not.toContain('Mock Tenant');
    expect(textContent(expired)).not.toContain('Mock Workspace');

    TestBed.resetTestingModule();
    const revoked = await renderPage(INVITE_REGISTRATION_SCENARIOS.revokedToken);
    expect(textContent(revoked)).not.toContain('Mock Tenant');
    expect(textContent(revoked)).not.toContain('Mock Workspace');
  });

  it('keeps mobile layout free of hidden alternate actions', async () => {
    const fixture = await renderPage();
    (fixture.nativeElement as HTMLElement).style.width = '320px';
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="invite-admin-action"]')).toBeNull();
    expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="invite-login-action"]')).toBeNull();
    expect((fixture.nativeElement as HTMLElement).querySelectorAll('button').length).toBe(1);
  });

  describe('Token URL removal', () => {
    it.each([true, false])('replaces history before the validation response (valid=%s)', async (valid) => {
      const token = 'sensitive-token-12345';
      const { fixture, httpMock, navigation } = await renderPageWithApi(token, true);
      expect(navigation).toHaveBeenCalledTimes(1);
      const call = navigation?.mock.calls[0];
      expect(call?.[0].toString()).toBe('/register/invite?ref=mail');
      expect(call?.[1]).toEqual({ replaceUrl: true });

      const validation = expectValidation(httpMock, token);
      if (valid) {
        validation.flush({
          valid: true,
          email: 'user@example.invalid',
          role: 'Member',
          tenantName: 'Test Tenant',
          workspaceName: 'Test Workspace',
          expiresAt: '2026-07-13T00:00:00Z'
        });
      } else {
        validation.flush({ detail: 'Invite is invalid.' }, { status: 400, statusText: 'Bad Request' });
      }
      fixture.detectChanges();
      expect(navigation).toHaveBeenCalledTimes(1);
      expect((fixture.nativeElement as HTMLElement).innerHTML).not.toContain(token);
      httpMock.verify();
    });

    it('does not attempt URL removal when token is absent', async () => {
      const { httpMock, navigation } = await renderPageWithApi(null, true);
      expect(navigation).not.toHaveBeenCalled();
      httpMock.verify();
    });

    it('validates the token via POST request body, not GET query string', async () => {
      const { httpMock } = await renderPageWithApi('body-token-test');

      // Assert: The validation request uses POST with token in body
      const csrfRequest = httpMock.expectOne('/api/security/csrf-token');
      csrfRequest.flush({ token: 'csrf-test', headerName: 'X-CSRF-Token' });

      const validateRequest = httpMock.expectOne('/api/invites/validate');

      // Critical security assertion: Token is in POST body, not URL
      expect(validateRequest.request.method).toBe('POST');
      expect(validateRequest.request.body).toEqual({ token: 'body-token-test' });
      expect(validateRequest.request.url).toBe('/api/invites/validate');
      expect(validateRequest.request.urlWithParams).not.toContain('token=');
      expect(validateRequest.request.urlWithParams).not.toContain('body-token-test');

      validateRequest.flush({
        valid: true,
        email: 'user@example.invalid',
        role: 'Member',
        tenantName: 'Test Tenant',
        workspaceName: 'Test Workspace',
        expiresAt: '2026-07-13T00:00:00Z'
      });

      httpMock.verify();
    });

    it('does not expose the token in the DOM after validation', async () => {
      const sensitiveToken = 'VERY-SENSITIVE-TOKEN-0123456789abcdef0123456789abcdef0123456789';
      const { fixture, httpMock } = await renderPageWithApi(sensitiveToken);

      expectValidation(httpMock, sensitiveToken).flush({
        valid: true,
        email: 'user@example.invalid',
        role: 'Member',
        tenantName: 'Test Tenant',
        workspaceName: 'Test Workspace',
        expiresAt: '2026-07-13T00:00:00Z'
      });
      fixture.detectChanges();

      // Assert: The token should not appear anywhere in the rendered HTML
      const html = (fixture.nativeElement as HTMLElement).innerHTML;
      expect(html).not.toContain(sensitiveToken);
      expect(textContent(fixture)).not.toContain(sensitiveToken);

      httpMock.verify();
    });

    it('keeps the token in memory only for registration submission', async () => {
      const { fixture, httpMock } = await renderPageWithApi('memory-only-token');
      const router = TestBed.inject(Router);
      vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);

      expectValidation(httpMock, 'memory-only-token').flush({
        valid: true,
        email: 'user@example.invalid',
        role: 'Member',
        tenantName: 'Test Tenant',
        workspaceName: 'Test Workspace',
        expiresAt: '2026-07-13T00:00:00Z'
      });
      fixture.detectChanges();

      const form = getForm(fixture);
      form.form.setValue({
        displayName: 'Test User',
        password: 'Password123',
        confirmPassword: 'Password123'
      });
      form.submit();

      // Assert: The token is submitted in the accept request body
      const acceptRequest = httpMock.expectOne('/api/invites/accept');
      expect(acceptRequest.request.body).toEqual({
        token: 'memory-only-token',
        displayName: 'Test User',
        password: 'Password123'
      });

      // The token is in the request body, not the URL
      expect(acceptRequest.request.url).toBe('/api/invites/accept');
      expect(acceptRequest.request.urlWithParams).not.toContain('token=');
      expect(acceptRequest.request.urlWithParams).not.toContain('memory-only-token');

      acceptRequest.flush({ ok: true });
      httpMock.expectOne('/api/auth/me').flush({
        userId: 'user-a',
        displayName: 'Test User',
        email: 'user@example.invalid',
        systemRole: 'User',
        status: 'Active',
        capabilities: ['workspace:view'],
        currentWorkspace: { id: 'workspace-a', name: 'Workspace A' },
        workspaces: [{ id: 'workspace-a', name: 'Workspace A' }]
      });
      httpMock.expectOne('/api/tenants/current').flush({
        tenantId: 'tenant-a',
        tenantSlug: 'tenant-a',
        isAvailable: true,
        isPlatformScope: false,
        displayName: 'Tenant A',
        status: 'Active',
        currentUserRole: 'Member',
        appMode: 'SaaS',
        allowTenantSwitching: true
      });

      httpMock.verify();
    });
  });
});
