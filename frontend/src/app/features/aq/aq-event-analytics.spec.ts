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

async function open(read: ReturnType<typeof vi.fn>) {
  let clearProtected = () => {};
  TestBed.configureTestingModule({ providers: [
    provideRouter([{ path: 'manage/:eventId/analytics', component: AqEventAnalytics }]),
    { provide: AqApi, useValue: { read, eventScope: (id: string) => of({ id, projectId: 'project', title: 'Spring Event' }) } },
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
  expect(read).toHaveBeenLastCalledWith('presentations/first/feedback-summary');
  expect(root.querySelector('[role=status]')?.textContent).toContain('Responses 17');
  expect(root.querySelector('app-aq-question-summary-card h3')?.textContent).toBe('Rating');
  expect(root.querySelector('[href="/aq/feedback/first"]')).not.toBeNull();
  expect(root.querySelector('[href="/aq/manage/event/exports"]')).not.toBeNull();
});

it('preserves catalogue cursors and clears a late summary when protected state is reset', async () => {
  const delayed = new Subject();
  const read = vi.fn().mockReturnValueOnce(of({ items: [], nextCursor: 'next' }))
    .mockReturnValueOnce(of({ items: [row('first', 'Protected title')] })).mockReturnValueOnce(delayed);
  const { root, select, harness, clearProtected } = await open(read);
  root.querySelector('button')!.click();
  harness.detectChanges();
  expect(read).toHaveBeenLastCalledWith('me/presentation-feedback', { pageSize: '100', cursor: 'next' });
  select('first');
  clearProtected();
  delayed.next({ responses: 99, questions: [] });
  harness.detectChanges();

  expect(root.querySelector('[role=alert]')?.textContent).toContain('Event analytics are unavailable.');
  expect(root.textContent).not.toMatch(/Protected title|Spring Event|99/);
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
  expect(read).toHaveBeenLastCalledWith('presentations/first/feedback-summary');
  expect(root.querySelector('[role=status]')?.textContent).toContain('Responses 12');
  expect(document.activeElement).toBe(root.querySelector('select'));
});
