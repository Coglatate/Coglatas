import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { of, Subject, throwError } from 'rxjs';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade, type RealtimeCatchUpCallback } from '../../core/realtime/realtime.facade';
import { AqApi } from './aq-api';
import { AqEventPresentations } from './aq-event-presentations';

const path = 'events/event/presentations';
const first = {
  presentation: {
    id: 'first', eventId: 'event', title: 'First talk', venue: 'Hall',
    startAt: '2099-12-13T09:00:00Z', endAt: '2099-12-13T10:00:00Z',
  },
};
const second = { presentation: { ...first.presentation, id: 'second', title: 'Second talk' } };

async function open(read: ReturnType<typeof vi.fn>, command = vi.fn().mockReturnValue(of(first))) {
  let clear = () => {};
  let catchUp: RealtimeCatchUpCallback = () => {};
  const eventScope = vi.fn().mockReturnValue(of({ id: 'event', projectId: 'project', title: 'Annual Event' }));
  TestBed.configureTestingModule({ providers: [
    provideRouter([{ path: 'aq/manage/:eventId/presentations', component: AqEventPresentations }]),
    { provide: AqApi, useValue: { eventScope, read, command } },
    { provide: I18nService, useValue: { locale: () => 'en', localeTag: () => 'en-US' } },
    { provide: RealtimeFacade, useValue: {
      registerProtectedStateClearer: (_key: string, callback: () => void) => { clear = callback; return () => undefined; },
      registerCatchUp: (_key: string, callback: RealtimeCatchUpCallback) => { catchUp = callback; return () => undefined; },
    } },
  ] });
  const harness = await RouterTestingHarness.create('/aq/manage/event/presentations');
  const root = harness.routeNativeElement!;
  function submit(form: HTMLFormElement): void {
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    harness.detectChanges();
  }
  function create(end = '2026-12-13T11:00'): void {
    const form = root.querySelector<HTMLFormElement>('section[aria-labelledby="aq-event-presentation-create"] form')!;
    const [title, venue, start, finish] = [...form.querySelectorAll('input')];
    title.value = ' New talk ';
    venue.value = ' Lab ';
    start.value = '2026-12-13T10:00';
    finish.value = end;
    submit(form);
  }
  return { harness, root, submit, create, command, reconnect: () => catchUp({ deniedOwners: new Set() }), invalidate: () => { clear(); harness.detectChanges(); } };
}

it('uses the Event-scoped server search and chronological cursor while exposing distinct links', async () => {
  const read = vi.fn().mockReturnValueOnce(of({ items: [first] }))
    .mockReturnValueOnce(of({ items: [first], nextCursor: 'cursor' }))
    .mockReturnValueOnce(of({ items: [first, second] }));
  const { harness, root, submit } = await open(read);
  expect(read).toHaveBeenLastCalledWith(path, { order: 'schedule' });
  expect(root.textContent).toContain('Scheduled');
  expect(root.querySelector('[aria-label="Presentation details · First talk"]')?.getAttribute('href'))
    .toBe('/aq/manage/event/presentations/first');
  expect(root.querySelector('[aria-label="Open feedback · First talk"]')?.getAttribute('href'))
    .toBe('/aq/feedback/first');
  expect(root.querySelector('a[href="/aq/manage/event/evaluation-forms"]')?.textContent).toBe('Evaluation forms');

  const search = root.querySelector<HTMLInputElement>('input[type=search]')!;
  search.value = ' Hall ';
  submit(search.form!);
  expect(read).toHaveBeenLastCalledWith(path, { order: 'schedule', search: 'Hall' });
  root.querySelector<HTMLButtonElement>('.aq-more')!.click();
  harness.detectChanges();
  expect(read).toHaveBeenLastCalledWith(path, { order: 'schedule', search: 'Hall', cursor: 'cursor' });
  expect([...root.querySelectorAll('li h2')].map(heading => heading.textContent)).toEqual(['First talk', 'Second talk']);
});

it('rejects an invalid schedule and refreshes the catalogue after a confirmed creation', async () => {
  const read = vi.fn().mockReturnValue(of({ items: [first] }));
  const { root, create, command } = await open(read);
  create('2026-12-13T09:00');
  expect(command).not.toHaveBeenCalled();
  expect(root.querySelector('[role=alert]')?.textContent).toContain('make sure the start is before the end');

  create();
  expect(command).toHaveBeenCalledExactlyOnceWith('POST', path, {
    schedule: { title: 'New talk', venue: 'Lab',
      startAt: new Date('2026-12-13T10:00').toISOString(), endAt: new Date('2026-12-13T11:00').toISOString() },
  });
  expect(read).toHaveBeenCalledTimes(2);
  expect(root.querySelector('[role=status]')?.textContent).toContain('Presentation added.');
});

it('keeps a presentation in progress submittable during realtime catch-up', async () => {
  const pending = new Subject<unknown>();
  const read = vi.fn().mockReturnValueOnce(of({ items: [first] })).mockReturnValue(pending);
  const { harness, root, reconnect, create, command } = await open(read);
  const title = root.querySelector<HTMLInputElement>('input[maxlength="200"]')!;
  title.value = 'New presentation';
  const refreshing = reconnect();
  harness.detectChanges();

  expect(title.matches(':disabled')).toBe(false);
  expect(read).toHaveBeenCalledTimes(2);
  create();
  expect(command).toHaveBeenCalledTimes(1);
  pending.next({ items: [first, second] });
  pending.complete();
  await refreshing;
});

it('reconciles an unconfirmed create through a read and preserves the entered fields', async () => {
  const read = vi.fn().mockReturnValue(of({ items: [first] }));
  const command = vi.fn().mockReturnValue(throwError(() => new HttpErrorResponse({ status: 503 })));
  const { root, create } = await open(read, command);
  create();
  expect(command).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledTimes(2);
  expect(root.querySelector('[role=alert]')?.textContent).toContain('Creation could not be confirmed');
  expect(root.querySelector<HTMLInputElement>('input[maxlength="200"]')?.value).toBe(' New talk ');
});

it('cancels old catalogue data when current actor authority is cleared', async () => {
  const pending = new Subject<unknown>();
  const read = vi.fn().mockReturnValueOnce(of({ items: [first], nextCursor: 'cursor' })).mockReturnValueOnce(pending);
  const { harness, root, invalidate } = await open(read);

  root.querySelector<HTMLButtonElement>('.aq-more')!.click();
  invalidate();
  pending.next({ items: [second] });
  harness.detectChanges();

  expect(root.textContent).not.toContain('First talk');
  expect(root.textContent).not.toContain('Second talk');
  expect(root.querySelector('form')).toBeNull();
  expect(root.querySelector('[role=alert]')?.textContent).toContain('Presentation catalogue unavailable');
});

it('withholds creation and navigation when the server returns an unexpected Event presentation', async () => {
  const read = vi.fn().mockReturnValue(of({ items: [{ presentation: { ...first.presentation, eventId: 'another-event' } }] }));
  const { root } = await open(read);
  expect(root.querySelector('[role=alert]')?.textContent).toContain('Presentation catalogue unavailable');
  expect(root.textContent).not.toContain('First talk');
  expect(root.querySelector('form')).toBeNull();
});
