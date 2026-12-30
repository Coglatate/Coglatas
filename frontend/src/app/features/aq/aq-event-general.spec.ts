import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { of, Subject, throwError } from 'rxjs';

import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { AqApi } from './aq-api';
import { AqEventGeneral } from './aq-event-general';

const event = { id: 'event', projectId: 'project', title: 'Spring presentations', canManage: true,
  status: 'published', location: 'Main hall', description: 'Session details.',
  startsAt: '2026-12-13T09:00:00Z', endsAt: '2026-12-13T12:00:00Z' };

async function open(eventScope = vi.fn().mockReturnValue(of(event)), updateEventDetails = vi.fn()) {
  let invalidate: () => void = () => undefined;
  let catchUp: () => void = () => undefined;
  TestBed.configureTestingModule({ providers: [
    provideRouter([{ path: 'aq/manage/:eventId/general', component: AqEventGeneral }]),
    { provide: AqApi, useValue: { eventScope, updateEventDetails } },
    { provide: I18nService, useValue: { locale: () => 'en', localeTag: () => 'en-US' } },
    { provide: RealtimeFacade, useValue: {
      registerProtectedStateClearer: (_key: string, callback: () => void) => { invalidate = callback; return () => undefined; },
      registerCatchUp: (_key: string, callback: () => void) => { catchUp = callback; return () => undefined; },
    } },
  ] });
  const harness = await RouterTestingHarness.create('/aq/manage/event/general');
  const root = harness.routeNativeElement!;
  const click = (label: string) => {
    [...root.querySelectorAll('button')].find(control => control.textContent?.trim() === label)!.click();
    harness.detectChanges();
  };
  return { root, click, harness, invalidate, catchUp, eventScope, updateEventDetails };
}

function submit(form: HTMLFormElement): void {
  form.dispatchEvent(new Event('submit', { cancelable: true }));
}

it('saves only General Information and reloads the authorized Event', async () => {
  const updated = { ...event, title: 'New title', description: '', location: 'Room 2' };
  const eventScope = vi.fn().mockReturnValueOnce(of(event)).mockReturnValueOnce(of(updated));
  const update = vi.fn().mockReturnValue(of(updated));
  const { root, click, harness } = await open(eventScope, update);
  expect(root.querySelector('h1')?.textContent).toBe('General information');
  expect(root.querySelector('a[href="/aq/manage/event/schedule"]')).not.toBeNull();
  expect(root.textContent).toContain(event.description);
  click('Edit event details');
  const form = root.querySelector('form')!;
  expect(form.querySelector('input[type="datetime-local"]')).toBeNull();
  const title = form.elements.namedItem('title') as HTMLInputElement;
  title.value = ' ';
  submit(form);
  harness.detectChanges();
  expect(root.querySelector('[role="alert"]')?.textContent).toContain('Enter an event title.');
  expect(update).not.toHaveBeenCalled();

  title.value = ' New title ';
  (form.elements.namedItem('description') as HTMLTextAreaElement).value = '';
  (form.elements.namedItem('location') as HTMLInputElement).value = ' Room 2 ';
  submit(form);
  harness.detectChanges();
  expect(update).toHaveBeenCalledExactlyOnceWith('event', { title: 'New title', description: '', location: 'Room 2' });
  expect(eventScope.mock.calls).toEqual([['event'], ['event']]);
  expect(root.textContent).toContain('Event details saved.');
  expect(root.textContent).toContain('New title');
});

it('allows authorized reading with no management action', async () => {
  const { root } = await open(vi.fn().mockReturnValue(of({ ...event, canManage: false })));
  expect(root.textContent).toContain(event.title);
  expect(root.textContent).toContain(event.location);
  expect(root.querySelector('app-aq-event-details-editor')).toBeNull();
});

it('ignores a pending read after authority changes and can reauthorize on retry', async () => {
  const read = new Subject<typeof event>();
  const { root, click, harness, invalidate } = await open(vi.fn().mockReturnValueOnce(read)
    .mockReturnValueOnce(of({ ...event, title: 'Current event' })));
  invalidate();
  read.next(event);
  harness.detectChanges();
  expect(root.querySelector('[role="alert"]')?.textContent).toContain('unavailable');
  expect(root.textContent).not.toContain(event.title);
  click('Reload event details');
  expect(root.textContent).toContain('Current event');
});

it('clears protected metadata when a read is denied or misbound', async () => {
  const scope = vi.fn().mockReturnValueOnce(of({ ...event, id: 'wrong-event' }))
    .mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 403 })));
  const { root, click } = await open(scope);
  expect(root.querySelector('[role="alert"]')?.textContent).toContain('unavailable');
  expect(root.querySelector('app-aq-event-details-editor')).toBeNull();
  expect(root.textContent).not.toContain(event.title);
  click('Reload event details');
  expect(root.querySelector('[role="alert"]')?.textContent).toContain('unavailable');
});

it('keeps unsent changes through catch-up and suppresses a late save after authority changes', async () => {
  const pending = new Subject<typeof event>();
  const update = vi.fn().mockReturnValue(pending);
  const { root, click, catchUp, invalidate, harness, eventScope } = await open(undefined, update);
  click('Edit event details');
  const form = root.querySelector('form')!;
  const title = form.elements.namedItem('title') as HTMLInputElement;
  title.value = 'Unsaved title';
  catchUp();
  harness.detectChanges();
  expect(title.value).toBe('Unsaved title');
  expect(eventScope).toHaveBeenCalledTimes(1);
  submit(form);
  invalidate();
  pending.next(event);
  harness.detectChanges();
  expect(update).toHaveBeenCalledOnce();
  expect(eventScope).toHaveBeenCalledTimes(1);
  expect(root.textContent).not.toContain('Event details saved.');
  expect(root.textContent).not.toContain(event.title);
});
