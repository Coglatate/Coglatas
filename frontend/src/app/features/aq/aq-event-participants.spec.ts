import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { of, Subject, throwError } from 'rxjs';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { AqApi } from './aq-api';
import { AqEventParticipants } from './aq-event-participants';

const path = 'events/event/presentations';
const first = { presentation: { id: 'first', eventId: 'event', title: 'First talk', venue: null, startAt: '2026-12-13T09:00:00Z' } };
const second = { presentation: { ...first.presentation, id: 'second', title: 'Second talk' } };

async function open(read: ReturnType<typeof vi.fn>) {
  let clear = () => {};
  const eventScope = vi.fn().mockReturnValue(of({ id: 'event', projectId: 'project', title: 'Annual Event' }));
  const projectWorkspaceMembers = vi.fn().mockReturnValue(of([{ userId: 'member', displayName: 'Project Member' }]));
  const command = vi.fn().mockReturnValue(of({ versionNo: 5, assignments: [], pendingPresenters: [] }));
  TestBed.configureTestingModule({ providers: [
    provideRouter([{ path: 'manage/:eventId/participants', component: AqEventParticipants }]),
    { provide: AqApi, useValue: { read, eventScope, projectWorkspaceMembers, command } },
    { provide: I18nService, useValue: { locale: () => 'en', localeTag: () => 'en-US' } },
    { provide: RealtimeFacade, useValue: {
      registerProtectedStateClearer: (_key: string, callback: () => void) => { clear = callback; return () => undefined; },
      registerCatchUp: () => () => undefined,
    } },
  ] });
  const harness = await RouterTestingHarness.create('/manage/event/participants');
  const root = harness.routeNativeElement!;
  const settle = async () => { await harness.fixture.whenStable(); harness.detectChanges(); };
  const click = (selector: string) => {
    root.querySelector<HTMLButtonElement>(selector)!.click();
    harness.detectChanges();
  };
  await settle();
  return { root, harness, settle, click, command, projectWorkspaceMembers, invalidate: () => { clear(); harness.detectChanges(); } };
}

it('pages Event presentations and removes an assignment through the canonical Presentation editor', async () => {
  const read = vi.fn().mockReturnValueOnce(of({ items: [first], nextCursor: 'next' }))
    .mockReturnValueOnce(of({ items: [first, second] }))
    .mockReturnValueOnce(of({ versionNo: 4, assignments: [{ role: 'presenter', personRef: 'member' }], pendingPresenters: [] }));
  const { root, click, settle, command, projectWorkspaceMembers } = await open(read);
  expect(read).toHaveBeenLastCalledWith(path, { order: 'schedule' });
  click('button.aq-more');
  expect(read).toHaveBeenLastCalledWith(path, { order: 'schedule', cursor: 'next' });
  expect(root.querySelectorAll('li h3')).toHaveLength(2);
  const selector = 'button[aria-label="Assign participants · Second talk"]';
  click(selector);
  expect(read).toHaveBeenLastCalledWith('presentations/second/participants');
  expect(projectWorkspaceMembers).toHaveBeenCalledExactlyOnceWith('project');
  await settle();
  expect(root.textContent).toContain('Project Member');
  click('[data-testid="aq-remove-participant"]');
  root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  expect(command).toHaveBeenCalledExactlyOnceWith('PUT', 'presentations/second/participants', {
    expectedVersionNo: 4, assignments: [], pendingPresenters: [],
  });
  [...root.querySelectorAll<HTMLButtonElement>('app-aq-participant-editor button')]
    .find(button => button.textContent?.trim() === 'Close assignment editor')!.click();
  await settle();
  expect(root.querySelector('app-aq-participant-editor')).toBeNull();
  expect(document.activeElement).toBe(root.querySelector(selector));
});

it('clears Event data and ignores a pending cursor response when authorization changes', async () => {
  const page = new Subject<{ items: typeof first[] }>();
  const read = vi.fn().mockReturnValueOnce(of({ items: [first], nextCursor: 'next' })).mockReturnValueOnce(page);
  const { root, harness, click, invalidate } = await open(read);
  click('button.aq-more');
  invalidate();
  page.next({ items: [second] });
  harness.detectChanges();
  expect(root.textContent).toContain('The Event participants workspace is unavailable.');
  expect(root.textContent).not.toContain('First talk');
  expect(root.textContent).not.toContain('Second talk');
});

it('keeps Presentation listing separate from assignment authority', async () => {
  const read = vi.fn().mockReturnValueOnce(of({ items: [first] }))
    .mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 403 })));
  const { root, click, settle, projectWorkspaceMembers, command } = await open(read);
  click('button[aria-label="Assign participants · First talk"]');
  await settle();
  expect(root.textContent).toContain('Participant management is unavailable for this presentation.');
  expect(root.textContent).toContain('First talk');
  expect(root.querySelector('app-aq-participant-editor')).toBeNull();
  expect(projectWorkspaceMembers).not.toHaveBeenCalled();
  expect(command).not.toHaveBeenCalled();
});
