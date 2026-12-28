import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { of, Subject, throwError } from 'rxjs';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { AqApi } from './aq-api';
import { AqEventExports } from './aq-event-exports';

function presentation(id: string, eventId: string, exportAggregate: boolean, exportDetail: boolean) {
  return { presentation: { id, eventId, title: id }, capabilities: { exportAggregate, exportDetail } };
}

async function open(read: ReturnType<typeof vi.fn>, eventScope = vi.fn((id: string) =>
  of({ id, projectId: 'project', title: id === 'event' ? 'Spring presentations' : 'Winter presentations' }))) {
  let invalidate: () => void = () => undefined;
  TestBed.configureTestingModule({ providers: [
    provideRouter([{ path: 'manage/:eventId/exports', component: AqEventExports }]),
    { provide: AqApi, useValue: { read, eventScope } },
    { provide: I18nService, useValue: { locale: () => 'en', localeTag: () => 'en-US' } },
    { provide: RealtimeFacade, useValue: {
      registerProtectedStateClearer: (_key: string, callback: () => void) => { invalidate = callback; return () => undefined; },
      registerCatchUp: () => () => undefined,
    } },
  ] });
  const harness = await RouterTestingHarness.create('/manage/event/exports');
  return {
    harness, root: harness.routeNativeElement!,
    invalidate: () => { invalidate(); harness.detectChanges(); },
  };
}

it('shows server-authorized export modes for the selected Event across explicitly loaded pages', async () => {
  const read = vi.fn().mockReturnValueOnce(of({
    items: [presentation('Summary talk', 'event', true, false), presentation('Unauthorised talk', 'event', false, false),
      presentation('Other Event talk', 'other', true, true)],
    nextCursor: 'later',
  })).mockReturnValueOnce(of({ items: [presentation('Detail talk', 'event', false, true)] }));
  const { root, harness } = await open(read);
  expect(root.textContent).toContain('Spring presentations');
  expect(root.textContent).not.toContain('Unauthorised talk');
  expect(root.textContent).not.toContain('Other Event talk');
  expect(read).toHaveBeenCalledExactlyOnceWith('me/presentation-feedback', { pageSize: '100' });
  root.querySelector('button')!.click();
  harness.detectChanges();
  expect(read).toHaveBeenLastCalledWith('me/presentation-feedback', { pageSize: '100', cursor: 'later' });
  expect([...root.querySelectorAll('li a')].map(link => link.getAttribute('href'))).toEqual([
    '/aq/feedback/Summary%20talk#aq-feedback-export', '/aq/feedback/Detail%20talk#aq-feedback-export',
  ]);
  expect([...root.querySelectorAll('li p')].map(text => text.textContent?.trim())).toEqual(['Summary', 'Individual responses']);
});

it('clears and cancels pending Event data on a protected state boundary', async () => {
  const page = new Subject<unknown>();
  const read = vi.fn().mockReturnValueOnce(of({ items: [presentation('Sensitive talk', 'event', true, false)], nextCursor: 'later' }))
    .mockReturnValueOnce(page).mockReturnValue(of({ items: [] }));
  const { root, harness, invalidate } = await open(read);
  root.querySelector('button')!.click();
  invalidate();
  page.next({ items: [presentation('Late talk', 'event', true, true)] });
  page.complete();
  harness.detectChanges();
  expect(root.textContent).toContain('Event exports are unavailable.');
  expect(root.textContent).not.toMatch(/Sensitive talk|Late talk|Spring presentations/);
  await harness.navigateByUrl('/manage/other/exports');
  expect(root.textContent).toContain('Winter presentations');
  expect(root.textContent).toContain('No presentations with export access');
});

it('fails closed when the Event scope cannot be read', async () => {
  const read = vi.fn().mockReturnValue(of({ items: [presentation('Protected talk', 'event', true, true)] }));
  const eventScope = vi.fn(() => throwError(() => new HttpErrorResponse({ status: 404 })));
  const { root } = await open(read, eventScope);
  expect(root.querySelector('[role=alert]')?.textContent).toContain('Event exports are unavailable.');
  expect(root.querySelector('li')).toBeNull();
});

it('retries the same page after a temporary failure without losing authorized export links or focus', async () => {
  const pending = new Subject<unknown>();
  const read = vi.fn().mockReturnValueOnce(of({ items: [presentation('Summary talk', 'event', true, false)], nextCursor: 'later' }))
    .mockReturnValueOnce(pending)
    .mockReturnValueOnce(of({ items: [presentation('Detail talk', 'event', false, true)] }));
  const { root, harness } = await open(read);
  const pager = root.querySelector('button')!;
  pager.focus();
  pager.click();
  harness.detectChanges();
  expect(pager.getAttribute('aria-disabled')).toBe('true');
  pager.click();
  expect(read).toHaveBeenCalledTimes(2);

  pending.error(new HttpErrorResponse({ status: 503 }));
  harness.detectChanges();
  expect(root.querySelector('[role=alert]')?.textContent).toContain('More presentations could not be loaded.');
  expect(root.querySelector('li a')?.getAttribute('href')).toBe('/aq/feedback/Summary%20talk#aq-feedback-export');
  expect(document.activeElement).toBe(pager);

  pager.click();
  harness.detectChanges();
  expect(read).toHaveBeenLastCalledWith('me/presentation-feedback', { pageSize: '100', cursor: 'later' });
  expect(root.querySelectorAll('li a')).toHaveLength(2);
  expect(root.querySelector('[role=alert]')).toBeNull();
  expect(document.activeElement).toBe(root.querySelector('h1'));
});

it.each([401, 403, 404])('discards the previously authorized export list when a later page is denied with %s', async status => {
  const read = vi.fn().mockReturnValueOnce(of({ items: [presentation('Protected talk', 'event', true, true)], nextCursor: 'later' }))
    .mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status })));
  const { root, harness } = await open(read);
  root.querySelector('button')!.click();
  harness.detectChanges();
  expect(root.querySelector('[role=alert]')?.textContent).toContain('Event exports are unavailable.');
  expect(root.querySelectorAll('li a')).toHaveLength(0);
  expect(root.textContent).not.toMatch(/Protected talk|Spring presentations/);
});
