import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { of, Subject, throwError } from 'rxjs';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { AqApi } from './aq-api';
import { AqEventSchedule } from './aq-event-schedule';

const event = { id: 'event', projectId: 'project', title: 'Spring presentations', canManage: true,
  startsAt: '2026-12-13T09:00:00Z', endsAt: '2026-12-13T12:00:00Z' };
const early = { presentation: { id: 'first', eventId: 'event', title: 'First talk', venue: 'Hall',
  startAt: '2026-12-13T09:00:00Z', endAt: '2026-12-13T09:30:00Z' }, versionNo: 4 };
const later = { presentation: { id: 'last', eventId: 'event', title: 'Later talk', venue: null,
  startAt: '2026-12-13T10:00:00Z', endAt: '2026-12-13T10:30:00Z' }, versionNo: 2 };
const path = 'events/event/presentations';

async function open(read = vi.fn().mockReturnValue(of({ items: [early] })),
  command = vi.fn(), eventScope = vi.fn().mockReturnValue(of(event))) {
  let catchUp: () => Promise<void> = () => Promise.resolve();
  let invalidate: () => void = () => undefined;
  const updateEventDetails = vi.fn().mockReturnValue(of(event));
  TestBed.configureTestingModule({ providers: [
    provideRouter([{ path: 'manage/:eventId/schedule', component: AqEventSchedule }]),
    { provide: AqApi, useValue: { read, command, eventScope, updateEventDetails } },
    { provide: I18nService, useValue: { locale: () => 'en', localeTag: () => 'en-US' } },
    { provide: RealtimeFacade, useValue: {
      registerProtectedStateClearer: (_key: string, callback: () => void) => { invalidate = callback; return () => undefined; },
      registerCatchUp: (_key: string, callback: () => Promise<void>) => { catchUp = callback; return () => undefined; },
    } },
  ] });
  const harness = await RouterTestingHarness.create('/manage/event/schedule');
  const root = harness.routeNativeElement!;
  const settle = async () => { await harness.fixture.whenStable(); harness.detectChanges(); };
  const button = (label: string) => [...root.querySelectorAll('button')].find(control => control.textContent?.trim() === label)!;
  const click = (label: string) => { button(label).click(); harness.detectChanges(); };
  await settle();
  return { root, harness, settle, click, updateEventDetails, catchUp: () => catchUp(), invalidate: () => { invalidate(); harness.detectChanges(); } };
}

function submit(form: HTMLFormElement): void {
  form.dispatchEvent(new Event('submit', { cancelable: true }));
}

it('edits only Event dates and reads a chronological agenda through the canonical cursor', async () => {
  const read = vi.fn().mockReturnValueOnce(of({ items: [early], nextCursor: 'next' }))
    .mockReturnValueOnce(of({ items: [later] })).mockReturnValue(of({ items: [early, later] }));
  const { root, click, settle, updateEventDetails } = await open(read);
  expect(read).toHaveBeenLastCalledWith(path, { order: 'schedule' });
  click('Show more presentations');
  expect(read).toHaveBeenLastCalledWith(path, { order: 'schedule', cursor: 'next' });
  expect([...root.querySelectorAll('li h3')].map(title => title.textContent)).toEqual(['First talk', 'Later talk']);
  click('Edit event dates');
  const form = root.querySelector('form')!;
  expect(form.elements.namedItem('title')).toBeNull();
  form.querySelectorAll<HTMLInputElement>('input')[1].value = '2026-12-13T13:00';
  submit(form);
  await settle();
  expect(updateEventDetails).toHaveBeenCalledExactlyOnceWith('event', { endsAt: '2026-12-13T13:00:00.000Z' });
  expect(root.textContent).toContain('Event dates saved.');
});

it('keeps unsaved Event date edits mounted when realtime reconnects', async () => {
  const refreshed = new Subject<{ items: typeof early[] }>();
  const read = vi.fn().mockReturnValueOnce(of({ items: [early] })).mockReturnValueOnce(refreshed).mockReturnValue(of({ items: [early] }));
  const { root, harness, click, settle, catchUp, updateEventDetails } = await open(read);
  click('Edit event dates');
  const form = root.querySelector('form')!;
  const end = form.querySelector<HTMLInputElement>('input[name="end"]')!;
  end.value = '2026-12-13T13:00';

  const reconnect = catchUp();
  harness.detectChanges();
  try {
    expect(root.querySelector('form')).toBe(form);
  } finally {
    refreshed.next({ items: [early] });
    refreshed.complete();
    await reconnect;
  }
  expect(end.value).toBe('2026-12-13T13:00');
  submit(form);
  await settle();
  expect(updateEventDetails).toHaveBeenCalledExactlyOnceWith('event', { endsAt: '2026-12-13T13:00:00.000Z' });
});

it('applies the presentation row version and refreshes the agenda after rescheduling', async () => {
  const moved = { ...early, presentation: { ...early.presentation, startAt: '2026-12-13T11:00:00.000Z',
    endAt: '2026-12-13T11:30:00.000Z', venue: 'New Hall' }, versionNo: 5 };
  const command = vi.fn().mockReturnValue(of(moved));
  const read = vi.fn().mockReturnValueOnce(of({ items: [early, later] })).mockReturnValue(of({ items: [later, moved] }));
  const { root, click, settle } = await open(read, command);
  click('Reschedule');
  const form = root.querySelector<HTMLFormElement>('li form')!;
  const [start, end, venue] = form.querySelectorAll<HTMLInputElement>('input');
  start.value = '2026-12-13T11:00';
  end.value = '2026-12-13T11:30';
  venue.value = 'New Hall';
  submit(form);
  await settle();
  expect(command).toHaveBeenCalledExactlyOnceWith('PATCH', path + '/first', {
    expectedVersionNo: 4, schedule: { title: 'First talk', startAt: moved.presentation.startAt,
      endAt: moved.presentation.endAt, venue: 'New Hall' },
  });
  expect([...root.querySelectorAll('li h3')].map(title => title.textContent)).toEqual(['Later talk', 'First talk']);
  expect(root.textContent).toContain('Presentation changes saved.');
});

it('invalidates in-flight agenda responses on authorization changes', async () => {
  const result = new Subject<{ items: typeof early[] }>();
  const read = vi.fn().mockReturnValueOnce(of({ items: [early], nextCursor: 'next' })).mockReturnValueOnce(result);
  const { root, harness, click, invalidate } = await open(read);
  click('Show more presentations');
  invalidate();
  result.next({ items: [later] });
  harness.detectChanges();
  expect(root.textContent).toContain('The event schedule is unavailable.');
  expect(root.textContent).not.toContain('First talk');
  expect(root.textContent).not.toContain('Later talk');
});

it('requires the operator to reload after a presentation schedule conflict', async () => {
  const command = vi.fn().mockReturnValue(throwError(() => new HttpErrorResponse({ status: 409 })));
  const { root, harness, click } = await open(undefined, command);
  click('Reschedule');
  const form = root.querySelector<HTMLFormElement>('li form')!;
  form.querySelectorAll<HTMLInputElement>('input')[2].value = 'Conflicting hall';
  submit(form);
  harness.detectChanges();
  submit(form);
  expect(command).toHaveBeenCalledTimes(1);
  expect(root.textContent).toContain('This presentation has changed.');
});

it('keeps Event editing hidden when the protected agenda is denied', async () => {
  const read = vi.fn().mockReturnValue(throwError(() => new HttpErrorResponse({ status: 404 })));
  const { root } = await open(read);
  expect(root.textContent).toContain('The event schedule is unavailable.');
  expect(root.querySelector('app-aq-event-details-editor')).toBeNull();
  expect(root.textContent).not.toContain(event.title);
});

it('restores focus to the rebuilt schedule action after canceling', async () => {
  const { root, click, settle } = await open();
  click('Reschedule');
  await settle();
  expect(document.activeElement).toBe(root.querySelector('li input[type="datetime-local"]'));
  click('Cancel editing');
  await settle();
  expect(document.activeElement).toBe(root.querySelector('button[data-presentation-id="first"]'));
});
