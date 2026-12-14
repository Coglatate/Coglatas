import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { EMPTY, of, Subject, throwError } from 'rxjs';
import { I18nService } from '../../core/i18n/i18n.service';
import { type ProtectedStateClearReason, RealtimeFacade } from '../../core/realtime/realtime.facade';
import { AqApi } from './aq-api';
import { AqEventFeedback } from './aq-event-feedback';

const catalogue = 'me/presentation-feedback';
const inbox = 'feedback/inbox';
const workspace = (id: string, eventId = 'event') => ({
  presentation: { id, eventId, title: 'Talk ' + id },
  capabilities: { exportAggregate: true, exportDetail: false },
});
const response = (id: string, content: string) => ({
  submission: {
    id: 'response-' + id, presentationId: id, submittedAt: '2026-12-13T10:00:00Z',
    answers: [
      { id: 'visible-' + id, visibility: 'visible', value: content },
      { id: 'hidden-' + id, visibility: 'hidden', value: 'Hidden response text' },
    ],
  },
  readerState: { isRead: false, observedRevision: 2 },
});

async function open(read: ReturnType<typeof vi.fn>) {
  const clearers = new Map<string, (reason?: ProtectedStateClearReason) => void>();
  let refresh = () => Promise.resolve();
  const eventScope = vi.fn().mockReturnValue(of({ id: 'event', title: 'Annual Event' }));
  const command = vi.fn().mockReturnValue(of({}));
  TestBed.configureTestingModule({ providers: [
    provideRouter([{ path: 'aq/manage/:eventId/feedback', component: AqEventFeedback }]),
    { provide: AqApi, useValue: { eventScope, read, command } },
    { provide: I18nService, useValue: {
      locale: () => 'en', localeTag: () => 'en-US', formatNumber: String, formatDateTime: String,
    } },
    { provide: RealtimeFacade, useValue: {
      registerProtectedStateClearer: (key: string, callback: (reason?: ProtectedStateClearReason) => void) => {
        clearers.set(key, callback);
        return () => clearers.delete(key);
      },
      registerCatchUp: (key: string, callback: () => Promise<void>) => {
        if (key.startsWith('event-feedback-catch-up')) refresh = callback;
        return () => undefined;
      },
      durableEvents$: EMPTY,
      initialSynchronizationSettled: () => true,
    } },
  ] });
  const harness = await RouterTestingHarness.create('/aq/manage/event/feedback');
  const root = harness.routeNativeElement!;
  const picker = () => root.querySelector<HTMLSelectElement>('select[aria-describedby="aq-event-feedback-presentation-help"]')!;
  function select(id: string): void {
    const control = picker();
    control.value = id;
    control.dispatchEvent(new Event('change'));
    harness.detectChanges();
    TestBed.tick();
    harness.detectChanges();
  }
  return { root, harness, command, picker, select, refresh: () => refresh(), clear: (reason?: ProtectedStateClearReason) => {
    clearers.forEach(clear => clear(reason));
    harness.detectChanges();
  } };
}

it('lists only this Event across authorized pages and opens its scoped review inbox', async () => {
  const read = vi.fn()
    .mockReturnValueOnce(of({ items: [workspace('outside', 'outside-event')], nextCursor: 'more' }))
    .mockReturnValueOnce(of({ items: [workspace('inside')] }))
    .mockReturnValue(of({ items: [response('inside', 'Visible response')], unreadCount: 1 }));
  const { root, harness, picker, select, command } = await open(read);
  expect(root.textContent).not.toContain('Talk outside');
  expect(root.textContent).not.toContain('No feedback presentations');
  expect(root.querySelector('select')).toBeNull();
  expect(read).toHaveBeenCalledExactlyOnceWith(catalogue, { pageSize: '100' });

  root.querySelector<HTMLButtonElement>('.aq-more')!.click();
  harness.detectChanges();
  expect(read).toHaveBeenLastCalledWith(catalogue, { pageSize: '100', cursor: 'more' });
  expect([...picker().options].map(option => option.value)).toEqual(['', 'inside']);
  select('inside');

  const review = root.querySelector('app-aq-feedback-inbox')!;
  expect(read).toHaveBeenLastCalledWith(inbox, { presentationId: 'inside' });
  expect(review.querySelector('.aq-meta')?.textContent).toBe('Talk inside');
  expect(review.textContent).toContain('Visible response');
  expect(review.textContent).not.toContain('Hidden response text');
  expect(review.querySelector('a')?.getAttribute('href')).toBe('/aq/feedback/inside#aq-feedback-individual');
  [...review.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Mark as read')!.click();
  expect(command).toHaveBeenCalledExactlyOnceWith('PATCH', 'feedback/submissions/response-inside/read-state', {
    isRead: true, observedRevision: 2,
  });
  expect(read).toHaveBeenLastCalledWith(inbox, { presentationId: 'inside' });
});

it('separates review access from aggregate access and export capability', async () => {
  const read = vi.fn().mockReturnValueOnce(of({ items: [workspace('inside')] }))
    .mockReturnValue(throwError(() => new HttpErrorResponse({ status: 403 })));
  const { root, select } = await open(read);
  select('inside');

  expect(root.querySelector('[role=alert]')?.textContent).toContain('You do not have access to review individual responses');
  expect(root.querySelector('a[href="/aq/manage/event/analytics"]')).not.toBeNull();
  expect(root.querySelector('a[href^="/aq/feedback/"]')).toBeNull();
  expect(root.querySelector<HTMLSelectElement>('app-aq-feedback-inbox select')?.disabled).toBe(true);
  expect(read.mock.calls.map(([path]) => path)).toEqual([catalogue, inbox]);
});

it('discards the previous inbox response after selecting another presentation or clearing authority', async () => {
  const pending = new Subject<unknown>();
  const read = vi.fn().mockReturnValueOnce(of({ items: [workspace('first'), workspace('second')] }))
    .mockReturnValueOnce(pending)
    .mockReturnValue(of({ items: [response('second', 'Second talk response')], unreadCount: 1 }));
  const { root, select, clear, harness } = await open(read);

  select('first');
  select('second');
  expect(read).toHaveBeenLastCalledWith(inbox, { presentationId: 'second' });
  expect(root.textContent).toContain('Second talk response');

  pending.next({ items: [response('first', 'Stale response')], unreadCount: 1 });
  harness.detectChanges();
  expect(root.textContent).not.toContain('Stale response');

  clear();
  expect(root.textContent).not.toContain('Second talk response');
  expect(root.querySelector('app-aq-feedback-inbox')).toBeNull();
  expect(root.querySelector('select')).toBeNull();
});

it('rejects an inbox result for a different presentation before exposing the response', async () => {
  const read = vi.fn().mockReturnValueOnce(of({ items: [workspace('inside')] }))
    .mockReturnValue(of({ items: [response('outside', 'Wrong presentation')], unreadCount: 1 }));
  const { root, select } = await open(read);
  select('inside');
  expect(root.querySelector('[role=alert]')?.textContent).toContain('Unable to complete the inbox action');
  expect(root.textContent).not.toContain('Wrong presentation');
});

it('keeps a pending Inbox mounted during an authorized catalogue reconnect and removes vanished selections', async () => {
  const directory = new Subject();
  const pending = new Subject();
  const read = vi.fn().mockReturnValueOnce(of({ items: [workspace('inside')] }))
    .mockReturnValueOnce(pending)
    .mockReturnValueOnce(directory)
    .mockReturnValueOnce(of({ items: [workspace('another')] }));
  const { root, select, harness, refresh } = await open(read);
  select('inside');
  const inboxElement = root.querySelector('app-aq-feedback-inbox');
  const catchingUp = refresh();
  harness.detectChanges();
  expect(root.querySelector('app-aq-feedback-inbox')).toBe(inboxElement);
  directory.next({ items: [workspace('inside')] });
  directory.complete();
  await catchingUp;

  pending.next({ items: [response('inside', 'Current response')], unreadCount: 1 });
  harness.detectChanges();
  expect(root.querySelector('app-aq-feedback-inbox')).toBe(inboxElement);
  expect(root.textContent).toContain('Current response');
  await refresh();
  harness.detectChanges();
  expect(root.querySelector('app-aq-feedback-inbox')).toBeNull();
  expect(root.textContent).not.toContain('Current response');
});
it('restores only the reauthorized selection after a same-actor boundary and forgets a prior actor selection', async () => {
  const read = vi.fn((path: string) => path === catalogue
    ? of({ items: [workspace('inside')] })
    : of({ items: [response('inside', 'Visible only after authorized review')], unreadCount: 1 }));
  const { root, select, harness, refresh, clear } = await open(read);
  select('inside');

  clear('authorization');
  expect(root.querySelector('app-aq-feedback-inbox')).toBeNull();
  expect(root.textContent).not.toContain('Visible only after authorized review');
  await refresh();
  harness.detectChanges();
  TestBed.tick();
  harness.detectChanges();
  expect(root.textContent).toContain('Visible only after authorized review');

  clear('session');
  await refresh();
  harness.detectChanges();
  expect(root.querySelector('app-aq-feedback-inbox')).toBeNull();
  expect(root.textContent).not.toContain('Visible only after authorized review');
});