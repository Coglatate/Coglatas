import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { EMPTY, of } from 'rxjs';
import { AuthSessionFacade } from '../../core/auth/auth-session.facade';
import { authSessionInterceptor } from '../../core/auth/auth-session.interceptor';
import { CsrfTokenService } from '../../core/auth/csrf-token.service';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { AqManagement } from './aq-management';

describe('AqManagement reception initialization', () => {
  const eventPath = '/api/v1/core/events/event';
  const settingsPath = eventPath + '/feedback-settings';
  const notFound = { status: 404, statusText: 'Not Found' };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'manage/:eventId', component: AqManagement }]),
        provideHttpClient(withInterceptors([authSessionInterceptor])),
        provideHttpClientTesting(),
        { provide: RealtimeFacade, useValue: {
          durableEvents$: EMPTY,
          registerCatchUp: () => () => {},
          registerProtectedStateClearer: () => () => {},
          registerSubscription: () => () => {},
        } },
        { provide: AuthSessionFacade, useValue: {
          csrfCacheKey: () => 'synthetic-organizer',
          currentUser: () => ({ userId: 'synthetic-organizer' }),
          currentTenant: () => ({ tenantId: 'synthetic-tenant', isAvailable: true }),
        } },
        { provide: CsrfTokenService, useValue: {
          ensureToken: () => of({ headerName: 'X-CSRF-TOKEN', token: 'synthetic-token' }),
        } },
      ],
    });
  });

  afterEach(() => TestBed.inject(HttpTestingController).verify());

  async function openManagement(writable = true): Promise<RouterTestingHarness> {
    const harness = await RouterTestingHarness.create('/manage/event');
    const lifecycle = TestBed.inject(HttpTestingController).expectOne({ method: 'GET', url: eventPath + '/lifecycle' });
    if (writable) lifecycle.flush({ data: { state: 'published', title: 'Event', revision: 'reviewed' } });
    else lifecycle.flush({ error: 'NotFound' }, notFound);
    return harness;
  }

  function flushManagementLists(writable: boolean): void {
    const http = TestBed.inject(HttpTestingController);
    const presentations = http.expectOne({ method: 'GET', url: eventPath + '/presentations' });
    const campaigns = http.expectOne({ method: 'GET', url: eventPath + '/survey-campaigns' });
    const approvals = http.expectOne({ method: 'GET', url: eventPath + '/feedback-invitations/approval-queue' });
    const forms = http.expectOne(request =>
      request.method === 'GET' && request.url === '/api/v1/core/forms' && request.params.get('eventId') === 'event');
    http.expectOne({ method: 'GET', url: '/api/events/event' }).flush({ projectId: 'project' });
    for (const list of [campaigns, presentations, approvals, forms]) {
      if (list.cancelled) continue;
      if (writable) list.flush({ data: { items: [] } });
      else list.flush({ error: 'NotFound' }, notFound);
    }
  }

  function enterValue(input: HTMLInputElement, value: string): void {
    input.value = value;
    input.dispatchEvent(new Event('input'));
  }

  it('initializes the reception window for an authorized organizer and reloads its controls', async () => {
    const harness = await openManagement();
    const http = TestBed.inject(HttpTestingController);
    http.expectOne({ method: 'GET', url: settingsPath }).flush({ error: 'NotFound' }, notFound);
    flushManagementLists(true);
    harness.detectChanges();

    const root = harness.routeNativeElement!;
    const form = root.querySelector<HTMLFormElement>('h2 + form')!;
    const inputs = form.querySelectorAll<HTMLInputElement>('input[type="text"]');
    expect(inputs).toHaveLength(3);
    const [start, end, zone] = inputs;
    const startAt = '2026-11-29T08:00:00+09:00';
    const endAt = '2026-11-29T09:30:00+09:00';
    enterValue(start, 'invalid start');
    enterValue(end, endAt);
    enterValue(zone, 'Asia/Tokyo');
    form.requestSubmit();
    harness.detectChanges();
    const rejection = form.querySelector<HTMLElement>('[role=alert]')!;
    expect(rejection.id).toBe('aq-initial-reception-error');
    expect(start.getAttribute('aria-invalid')).toBe('true');
    expect(start.getAttribute('aria-describedby')).toBe('aq-initial-reception-hint ' + rejection.id);
    expect(end.getAttribute('aria-invalid')).toBeNull();
    expect(zone.getAttribute('aria-invalid')).toBeNull();
    http.expectNone({ method: 'PATCH', url: settingsPath });

    const i18n = TestBed.inject(I18nService);
    const originalLocale = i18n.locale();
    try {
      i18n.setLocale('en');
      harness.detectChanges();
      expect(form.lang).toBe('en');
      expect(start.labels?.[0].textContent).toContain('Responses open');
      expect(rejection.textContent).toContain('an end time after the start time');
      expect(start.getAttribute('aria-describedby')).toBe('aq-initial-reception-hint ' + rejection.id);
      i18n.setLocale('ja');
      harness.detectChanges();
      expect(form.lang).toBe('ja');
      expect(start.labels?.[0].textContent).toContain('受付開始');
      expect(rejection.textContent).toContain('終了を開始より後');
      http.expectNone({ method: 'PATCH', url: settingsPath });
    } finally {
      i18n.setLocale(originalLocale);
    }

    enterValue(start, startAt);
    form.requestSubmit();

    const patch = http.expectOne({ method: 'PATCH', url: settingsPath });
    expect(patch.request.headers.get('X-CSRF-TOKEN')).toBe('synthetic-token');
    expect(patch.request.withCredentials).toBe(true);
    expect(patch.request.body).toEqual({
      expectedVersionNo: 1, startAt, endAt,
      timeZone: 'Asia/Tokyo',
      publicFields: ['title', 'time', 'venue', 'timeZone'],
    });
    const initialized = {
      versionNo: 2, programCodeState: 'unissued',
      settings: {
        startAt: new Date(startAt).toISOString(), endAt: new Date(endAt).toISOString(),
        timeZone: 'Asia/Tokyo', nameMode: 'anonymous',
        publicFields: ['title', 'time', 'venue', 'timeZone'], programTargets: [],
        programPublished: false, receptionStopped: false, resultsStopped: false, accountBindingAllowed: false,
      },
    };
    patch.flush({ data: initialized });
    http.expectOne({ method: 'GET', url: settingsPath }).flush({ data: initialized });
    flushManagementLists(true);
    harness.detectChanges();

    expect(root.textContent).not.toContain('受付の初期設定');
    expect(root.querySelector('#aq-management-reception')).not.toBeNull();
    const preferencePath = eventPath + '/reception-notice-subscription';
    http.expectOne({ method: 'GET', url: preferencePath })
      .flush({ data: { available: true, enabled: false, versionNo: 0 } });
    harness.detectChanges();
    const toggle = root.querySelector<HTMLButtonElement>('app-aq-reception-notice-toggle [role="switch"]')!;
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    toggle.click();
    const preference = http.expectOne({ method: 'PUT', url: preferencePath });
    expect(preference.request.headers.get('X-CSRF-TOKEN')).toBe('synthetic-token');
    expect(preference.request.body).toEqual({ expectedVersionNo: 0, enabled: true });
    preference.flush({ data: { available: true, enabled: true, versionNo: 1 } });
    harness.detectChanges();
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(root.querySelector('[role="alert"]')).toBeNull();

    const presentation = root.querySelector<HTMLFormElement>('[data-testid="aq-create-presentation"]')!;
    const [presentationTitle, , presentationStart, presentationEnd] = presentation.querySelectorAll<HTMLInputElement>('input');
    expect(presentationStart.value).toBe('');
    expect(presentationEnd.value).toBe('');
    enterValue(presentationTitle, 'New presentation');
    enterValue(presentationStart, '2026-11-29T09:30');
    enterValue(presentationEnd, '2026-11-29T08:00');
    presentation.requestSubmit();
    harness.detectChanges();
    expect(root.querySelector('[aria-labelledby="aq-management-presentations"] [role="alert"]')).not.toBeNull();
    expect(root.querySelector('.aq-management > [role="alert"]')).toBeNull();
    http.expectNone({ method: 'POST', url: eventPath + '/presentations' });
  });

  it('keeps reception setup unavailable when management scope is denied', async () => {
    const harness = await openManagement(false);
    const http = TestBed.inject(HttpTestingController);
    http.expectOne({ method: 'GET', url: settingsPath }).flush({ error: 'NotFound' }, notFound);
    flushManagementLists(false);
    harness.detectChanges();

    const root = harness.routeNativeElement!;
    expect(root.textContent).not.toContain('受付の初期設定');
    expect(root.querySelector('#aq-management-reception')).toBeNull();
    expect(root.querySelector('[role="alert"]')).not.toBeNull();
    http.expectNone({ method: 'PATCH', url: settingsPath });
  });

  it('reviews the event pause and requires a fresh review after a conflicting update', async () => {
    const harness = await openManagement();
    const http = TestBed.inject(HttpTestingController);
    const settings = (versionNo: number, receptionStopped: boolean) => ({
      versionNo, programCodeState: 'unissued',
      settings: {
        startAt: '2026-11-28T23:00:00Z', endAt: '2026-11-29T00:30:00Z', timeZone: 'Asia/Tokyo',
        nameMode: 'anonymous', publicFields: [], programTargets: [],
        programPublished: false, receptionStopped, resultsStopped: false, accountBindingAllowed: false,
      },
    });
    const reload = (versionNo: number, receptionStopped: boolean) => {
      http.expectOne({ method: 'GET', url: settingsPath }).flush({ data: settings(versionNo, receptionStopped) });
      flushManagementLists(true);
      harness.detectChanges();
      http.match({ method: 'GET', url: eventPath + '/reception-notice-subscription' })
        .forEach(request => request.flush({ data: { available: true, enabled: false, versionNo: 0 } }));
      harness.detectChanges();
    };
    const root = harness.routeNativeElement!;
    const state = () => root.querySelector<HTMLElement>('.aq-event-reception-state')!;
    const review = () => state().querySelector<HTMLButtonElement>('[data-testid="aq-review-event-reception"]');
    const confirm = () => state().querySelector<HTMLButtonElement>('[data-testid="aq-confirm-event-reception"]');
    reload(2, false);
    expect(state().querySelector('time')?.dateTime).toBe('2026-11-28T23:00:00Z');
    review()!.click();
    harness.detectChanges();
    expect(state().textContent).toContain('すべてのアンケート');
    http.expectNone({ method: 'PATCH', url: settingsPath });
    confirm()!.click();
    const pause = http.expectOne({ method: 'PATCH', url: settingsPath });
    expect(pause.request.body).toEqual({ expectedVersionNo: 2, receptionStopped: true });
    pause.flush({ error: { code: 'RowVersionConflict' } }, { status: 409, statusText: 'Conflict' });
    harness.detectChanges();
    expect(state().querySelector('[role="alert"]')).not.toBeNull();
    expect(review()).toBeNull();
    expect(confirm()).toBeNull();
    state().querySelector('button')!.click();
    reload(3, true);

    expect(state().textContent).toContain('回答受付を停止しています');
    review()!.click();
    harness.detectChanges();
    expect(state().textContent).toContain('発表ごとの設定');
    confirm()!.click();
    const resume = http.expectOne({ method: 'PATCH', url: settingsPath });
    expect(resume.request.body).toEqual({ expectedVersionNo: 3, receptionStopped: false });
    resume.flush({ data: settings(4, false) });
    reload(4, false);
    expect(state().textContent).toContain('下記の期間に従います');
  });
});
