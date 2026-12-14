import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { of, Subject, throwError } from 'rxjs';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { AqApi } from './aq-api';
import { AqEventAnalytics } from './aq-event-analytics';

function row(id: string, title: string, eventId = 'event') {
  return { presentation: { id, title, eventId } };
}

const scope = { scopeCount: 1, exhaustedCount: 0, unreconciledCount: 0 };

async function open(read: (path: string, params?: unknown) => unknown, capacity = vi.fn().mockReturnValue(of({
  cumulativeAcceptedCount: '0', capacityTotalsAgree: true, campaigns: scope, targets: scope,
}))) {
  let clearProtected = () => {};
  TestBed.configureTestingModule({ providers: [
    provideRouter([{ path: 'manage/:eventId/analytics', component: AqEventAnalytics }]),
    { provide: AqApi, useValue: {
      read: (path: string, params?: unknown) => {
        if (path.endsWith('/survey-capacity-health')) return capacity(path);
        return params === undefined ? read(path) : read(path, params);
      },
      eventScope: (id: string) => of({ id, projectId: 'project', title: 'Spring Event' }),
    } },
    { provide: I18nService, useValue: { locale: () => 'en', localeTag: () => 'en-US' } },
    { provide: RealtimeFacade, useValue: {
      registerProtectedStateClearer: (_key: string, clear: () => void) => { clearProtected = clear; return () => {}; },
      registerCatchUp: () => () => {},
    } },
  ] });
  const harness = await RouterTestingHarness.create('/manage/event/analytics');
  const root = harness.routeNativeElement!;
  return {
    root, harness, clearProtected: () => { clearProtected(); harness.detectChanges(); },
    select: (id: string) => {
      const selector = root.querySelector('select')!;
      selector.value = id;
      selector.dispatchEvent(new Event('change'));
      harness.detectChanges();
    },
  };
}

it('uses the authorized presentation summary and shows only presentation options in the selected Event', async () => {
  const read = vi.fn().mockReturnValueOnce(of({ items: [row('first', 'Design'), row('other', 'Other Event', 'other')] }))
    .mockReturnValueOnce(of({ responses: 17, questions: [{ fieldKey: 'rating', labels: ['Rating'], denominator: 11 }] }));
  const { root, select } = await open(read);
  expect(root.textContent).toContain('Spring Event');
  expect(root.textContent).not.toContain('Other Event');
  expect(read).toHaveBeenCalledTimes(1);

  select('first');
  expect(read).toHaveBeenLastCalledWith('presentations/first/feedback-summary', { includeVersions: 'true' });
  expect(root.querySelector('[role=status]')?.textContent).toContain('Responses 17');
  expect(root.querySelector('app-aq-question-summary-card h3')?.textContent).toBe('Rating');
  expect(root.querySelector('[href="/aq/feedback/first"]')).not.toBeNull();
  expect(root.querySelector('[href="/aq/manage/event/exports"]')).not.toBeNull();
});

it('requests an exact publication summary and clears the version filter when the presentation changes', async () => {
  const versions = { items: [
    { versionRef: 'new-publication', publishedAtUtc: '2026-12-14T01:00:00Z' },
    { versionRef: 'older-publication', publishedAtUtc: '2026-12-13T01:00:00Z' },
  ], hasMore: false };
  const read = vi.fn().mockReturnValueOnce(of({ items: [row('first', 'Design'), row('second', 'Research')] }))
    .mockReturnValueOnce(of({ responses: 17, questions: [], publicationVersions: versions }))
    .mockReturnValueOnce(of({ responses: 3, questions: [], publicationVersions: versions }))
    .mockReturnValueOnce(of({ responses: 0, questions: [], publicationVersions: { items: [], hasMore: false } }));
  const { root, harness, select } = await open(read);
  select('first');
  const version = root.querySelector<HTMLSelectElement>('#aq-analytics-version')!;
  version.value = 'older-publication';
  version.dispatchEvent(new Event('change'));
  harness.detectChanges();
  expect(read).toHaveBeenLastCalledWith('presentations/first/feedback-summary', {
    includeVersions: 'true', versionRef: 'older-publication',
  });
  expect(root.querySelector('.aq-analytics-count')?.textContent).toContain('Responses 3');
  select('second');
  expect(read).toHaveBeenLastCalledWith('presentations/second/feedback-summary', { includeVersions: 'true' });
  expect(root.querySelector('#aq-analytics-version')).toBeNull();
});

it('appends older publications without replacing the summary or dropping the older selection', async () => {
  const current = { versionRef: 'recent', publishedAtUtc: '2026-12-14T01:00:00Z' };
  const older = { versionRef: 'historical', publishedAtUtc: '2026-12-13T01:00:00Z' };
  const read = vi.fn().mockReturnValueOnce(of({ items: [row('first', 'Design')] }))
    .mockReturnValueOnce(of({ responses: 21, questions: [], publicationVersions: { items: [current], hasMore: true } }))
    .mockReturnValueOnce(of({ responses: 99, questions: [], publicationVersions: { items: [older], hasMore: false } }))
    .mockReturnValueOnce(of({ responses: 3, questions: [], publicationVersions: { items: [current], hasMore: true } }));
  const { root, harness, select } = await open(read);
  select('first');
  [...root.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Load older publications')!.click();
  harness.detectChanges();
  expect(read).toHaveBeenLastCalledWith('presentations/first/feedback-summary', { includeVersions: 'true', versionsAfter: 'recent' });
  expect(root.querySelector('.aq-analytics-count')?.textContent).toContain('Responses 21');
  const version = root.querySelector<HTMLSelectElement>('#aq-analytics-version')!;
  version.value = 'historical';
  version.dispatchEvent(new Event('change'));
  harness.detectChanges();
  expect(read).toHaveBeenLastCalledWith('presentations/first/feedback-summary', { includeVersions: 'true', versionRef: 'historical' });
  expect(version.value).toBe('historical');
  expect(root.querySelector('.aq-analytics-count')?.textContent).toContain('Responses 3');
});

it('preserves catalogue cursors and clears a late summary when protected state is reset', async () => {
  const delayed = new Subject();
  const read = vi.fn().mockReturnValueOnce(of({ items: [], nextCursor: 'next' }))
    .mockReturnValueOnce(of({ items: [row('first', 'Protected title')] })).mockReturnValueOnce(delayed);
  const { root, select, harness, clearProtected } = await open(read);
  root.querySelector<HTMLButtonElement>('.aq-analytics-filter button')!.click();
  harness.detectChanges();
  expect(read).toHaveBeenLastCalledWith('me/presentation-feedback', { pageSize: '100', cursor: 'next' });
  select('first');
  clearProtected();
  delayed.next({ responses: 99, questions: [] });
  harness.detectChanges();

  expect(root.querySelector('[role=alert]')?.textContent).toContain('Event analytics are unavailable.');
  expect(root.textContent).not.toMatch(/Protected title|Spring Event|99/);
});

it('keeps publication options and retries the exact version after a transient summary error', async () => {
  const versions = {
    items: [{ versionRef: 'reviewed-publication', publishedAtUtc: '2026-12-14T01:00:00Z' }],
    hasMore: false,
  };
  const read = vi.fn().mockReturnValueOnce(of({ items: [row('first', 'Design')] }))
    .mockReturnValueOnce(of({ responses: 17, questions: [], publicationVersions: versions }))
    .mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 503 })))
    .mockReturnValueOnce(of({ responses: 3, questions: [], publicationVersions: versions }))
    .mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 404 })));
  const { root, harness, select } = await open(read);
  select('first');
  const version = root.querySelector<HTMLSelectElement>('#aq-analytics-version')!;
  version.value = 'reviewed-publication';
  version.dispatchEvent(new Event('change'));
  harness.detectChanges();
  expect(root.querySelector('#aq-analytics-version')).toBe(version);
  expect(root.querySelector('.aq-analytics-count')).toBeNull();
  expect(root.querySelector('[href^="/aq/feedback/"]')).toBeNull();

  const retry = [...root.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Retry presentation summary')!;
  retry.click();
  harness.detectChanges();
  expect(read).toHaveBeenLastCalledWith('presentations/first/feedback-summary', {
    includeVersions: 'true', versionRef: 'reviewed-publication',
  });
  expect(version.value).toBe('reviewed-publication');
  expect(root.querySelector('.aq-analytics-count')?.textContent).toContain('Responses 3');

  version.value = '';
  version.dispatchEvent(new Event('change'));
  harness.detectChanges();
  expect(root.querySelector('#aq-analytics-version')).toBeNull();
  expect(root.querySelector('.aq-analytics-count')).toBeNull();
});

it('keeps the current analytics and retries the same catalogue cursor after a transient pagination error', async () => {
  const paging = new Subject();
  const read = vi.fn().mockReturnValueOnce(of({ items: [row('first', 'Design')], nextCursor: 'next' }))
    .mockReturnValueOnce(of({ responses: 17, questions: [] }))
    .mockReturnValueOnce(paging)
    .mockReturnValueOnce(of({ items: [row('second', 'Research')], nextCursor: 'later' }));
  const { root, harness, select } = await open(read);
  select('first');
  const more = root.querySelector<HTMLButtonElement>('.aq-analytics-filter button')!;
  more.focus();
  more.click();
  harness.detectChanges();
  expect(more.getAttribute('aria-disabled')).toBe('true');
  more.click();
  expect(read).toHaveBeenCalledTimes(3);
  paging.error(new HttpErrorResponse({ status: 503 }));
  harness.detectChanges();
  expect(root.querySelector('[role=alert]')?.textContent).toContain('More presentations could not be loaded.');
  expect(root.querySelector('.aq-analytics-count')?.textContent).toContain('Responses 17');
  expect(root.textContent).toContain('Lifetime acceptances');
  expect(document.activeElement).toBe(more);
  more.click();
  harness.detectChanges();
  expect(read).toHaveBeenLastCalledWith('me/presentation-feedback', { pageSize: '100', cursor: 'next' });
  expect(root.querySelector('[role=alert]')).toBeNull();
  expect(root.textContent).toContain('Research');
  expect(root.querySelector('select')?.value).toBe('first');
});

it.each([401, 403, 404])('clears protected analytics on catalogue pagination denial %s', async status => {
  const read = vi.fn().mockReturnValueOnce(of({ items: [row('first', 'Protected title')], nextCursor: 'next' }))
    .mockReturnValueOnce(of({ responses: 17, questions: [] }))
    .mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status })));
  const { root, harness, select } = await open(read);
  select('first');
  root.querySelector<HTMLButtonElement>('.aq-analytics-filter button')!.click();
  harness.detectChanges();
  expect(root.querySelector('[role=alert]')?.textContent).toContain('Event analytics are unavailable.');
  expect(root.textContent).not.toMatch(/Protected title|Spring Event|Lifetime acceptances|Responses 17/);
});

it('does not show a prior summary or expose a response link when the next presentation summary is denied', async () => {
  const read = vi.fn().mockReturnValueOnce(of({ items: [row('first', 'Design'), row('second', 'Research')] }))
    .mockReturnValueOnce(of({ responses: 17, questions: [] }))
    .mockReturnValueOnce(throwError(() => new Error('denied')));
  const { root, select } = await open(read);
  select('first');
  select('second');
  expect(root.querySelector('[role=alert]')?.textContent).toContain('The presentation summary is unavailable.');
  expect(root.textContent).not.toContain('Responses 17');
  expect(root.querySelector('[href^="/aq/feedback/"]')).toBeNull();
});

it('retries the same authorized presentation after a summary error and restores focus to the picker', async () => {
  const read = vi.fn().mockReturnValueOnce(of({ items: [row('first', 'Design')] }))
    .mockReturnValueOnce(throwError(() => new Error('temporary'))).mockReturnValueOnce(of({ responses: 12, questions: [] }));
  const { root, harness, select } = await open(read);
  select('first');
  const retry = [...root.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Retry presentation summary')!;
  retry.focus();
  retry.click();
  harness.detectChanges();
  expect(read).toHaveBeenLastCalledWith('presentations/first/feedback-summary', { includeVersions: 'true' });
  expect(root.querySelector('[role=status]')?.textContent).toContain('Responses 12');
  expect(document.activeElement).toBe(root.querySelector('select'));
});

it('shows the exact authoritative lifetime count independently of the presentation catalogue', async () => {
  const read = vi.fn().mockReturnValue(of({ items: [], nextCursor: 'next' }));
  const capacity = vi.fn().mockReturnValue(of({
    cumulativeAcceptedCount: '9007199254740993', capacityTotalsAgree: true,
    campaigns: scope, targets: { ...scope, exhaustedCount: 1 },
    feedback: { responses: '0', respondingPresentations: '0', partial: true },
    openModerationReports: '2',
    assignments: { presentations: 6, withoutPresenter: 2, withoutReviewer: 3, pendingRoster: 1 },
  }));
  const { root } = await open(read, capacity);
  expect(capacity).toHaveBeenCalledExactlyOnceWith('events/event/survey-capacity-health');
  const operations = root.querySelector('.aq-analytics-capacity')!;
  const metrics = new Map([...operations.querySelectorAll('dl div')].map(row =>
    [row.querySelector('dt')?.textContent, row.querySelector('dd')?.textContent]));
  expect(metrics.get('Lifetime acceptances')).toBe('9,007,199,254,740,993');
  expect(metrics.get('Current Event responses')).toBe('0');
  expect(metrics.get('Presentations with responses')).toBe('0');
  expect(metrics.get('Open reports in accessible results')).toBe('2');
  expect(operations.querySelector('[role=status]')?.textContent).toContain('These totals cover available results.');
  const assignments = root.querySelector('[aria-labelledby="aq-event-assignments-title"]')!;
  expect([...assignments.querySelectorAll('dd')].map(value => value.textContent)).toEqual(['6', '2', '3', '1']);
  expect(read).toHaveBeenCalledExactlyOnceWith('me/presentation-feedback', { pageSize: '100' });
});

it.each([
  [null, 'The lifetime acceptance count is pending reconciliation.'],
  [false, 'Campaign and target acceptance counts disagree.'],
])('withholds the lifetime count when reconciliation status is %s', async (capacityTotalsAgree, message) => {
  const read = vi.fn().mockReturnValue(of({ items: [] }));
  const capacity = vi.fn().mockReturnValue(of({
    cumulativeAcceptedCount: '117', capacityTotalsAgree, campaigns: scope, targets: scope,
  }));
  const { root } = await open(read, capacity);
  const operations = root.querySelector('.aq-analytics-capacity')!;
  expect(operations.querySelector('[role=status]')?.textContent).toBe(message);
  expect(operations.textContent).not.toContain('117');
});

it('discards an outstanding capacity projection when protected state is cleared', async () => {
  const pending = new Subject();
  const read = vi.fn().mockReturnValue(of({ items: [row('first', 'Design')] }));
  const { root, harness, clearProtected } = await open(read, vi.fn().mockReturnValue(pending));
  expect(root.querySelector('.aq-analytics-capacity [role=status]')?.textContent)
    .toBe('Loading event response capacity…');
  clearProtected();
  pending.next({ cumulativeAcceptedCount: '12', capacityTotalsAgree: true, campaigns: scope, targets: scope });
  harness.detectChanges();
  expect(root.querySelector('.aq-analytics-capacity')).toBeNull();
});

it('shows the server reception window and refreshes its status without resetting the presentation catalogue', async () => {
  const result = { cumulativeAcceptedCount: '0', capacityTotalsAgree: true, campaigns: scope, targets: scope };
  const reception = {
    state: 'open', startsAtUtc: '2026-12-14T06:00:00Z', endsAtUtc: '2026-12-14T07:30:00Z',
    remainingSeconds: 5400, timeZoneId: 'Asia/Tokyo',
  };
  const capacity = vi.fn().mockReturnValueOnce(of({ ...result, reception }))
    .mockReturnValueOnce(of({ ...result, reception: { ...reception, state: 'manualStop', remainingSeconds: null } }));
  const read = vi.fn().mockReturnValue(of({ items: [row('first', 'Design')] }));
  const { root, harness } = await open(read, capacity);
  const window = () => root.querySelector('[aria-labelledby="aq-event-reception-window"]')!;
  expect(window().textContent).toContain('1 hr, 30 min');
  expect(window().querySelector('time')?.dateTime).toBe(reception.startsAtUtc);
  const refresh = [...root.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Refresh reception status')!;
  refresh.click();
  harness.detectChanges();
  expect(window().textContent).toContain('Event reception stopped');
  expect(window().textContent).not.toContain('Time remaining at last check');
  expect(root.querySelector('option[value="first"]')?.textContent).toBe('Design');
  expect(read).toHaveBeenCalledTimes(1);
});

it('keeps authorized presentation options available when capacity is denied', async () => {
  const read = vi.fn().mockReturnValue(of({ items: [row('first', 'Design')] }));
  const capacity = vi.fn().mockReturnValue(throwError(() => new Error('denied')));
  const { root } = await open(read, capacity);
  expect(root.querySelector('.aq-analytics-capacity [role=status]')?.textContent)
    .toBe('Event response capacity is unavailable.');
  expect(root.querySelector('option[value="first"]')?.textContent).toBe('Design');
});
