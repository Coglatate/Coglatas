import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { of, Subject, throwError } from 'rxjs';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { AqApi } from './aq-api';
import { AqPresentationDetail } from './aq-presentation-detail';

const event = { id: 'event', title: 'Research Event', projectId: 'project' };
const path = 'events/event/presentations/talk';
const detail = { versionNo: 7, presentation: { id: 'talk', eventId: 'event', title: 'Original talk',
  startAt: '2026-12-13T11:00:00.123456Z', endAt: '2026-12-13T11:30:00Z', venue: 'Hall' } };

async function setup({ read = vi.fn().mockReturnValue(of(detail)), command = vi.fn(),
  eventScope = vi.fn().mockReturnValue(of(event)) } = {}) {
  let clear: () => void = () => undefined;
  let catchUp: () => void = () => undefined;
  const projectWorkspaceMembers = vi.fn().mockReturnValue(of([{ userId: 'staff', displayName: 'Researcher' }]));
  TestBed.configureTestingModule({ providers: [
    provideRouter([{ path: 'manage/:eventId/presentations/:presentationId', component: AqPresentationDetail }]),
    { provide: AqApi, useValue: { read, command, eventScope, projectWorkspaceMembers } },
    { provide: I18nService, useValue: { locale: () => 'en', localeTag: () => 'en-US' } },
    { provide: RealtimeFacade, useValue: {
      registerProtectedStateClearer: (_key: string, callback: () => void) => { clear = callback; return () => undefined; },
      registerCatchUp: (_key: string, callback: () => void) => { catchUp = callback; return () => undefined; },
    } },
  ] });
  const harness = await RouterTestingHarness.create('/manage/event/presentations/talk');
  const root = harness.routeNativeElement!;
  const click = (label: string) => {
    const button = [...root.querySelectorAll('button')].find(control => control.textContent?.trim() === label);
    expect(button).toBeDefined();
    button!.click();
    harness.detectChanges();
  };
  const changeTitle = (title: string) => {
    const form = root.querySelector<HTMLFormElement>('form')!;
    form.querySelector('input')!.value = title;
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    harness.detectChanges();
  };
  return { root, harness, click, changeTitle, projectWorkspaceMembers,
    clear: () => { clear(); harness.detectChanges(); }, catchUp: () => { catchUp(); harness.detectChanges(); } };
}

it('edits the title through the presentation version and preserves the full schedule', async () => {
  const command = vi.fn().mockReturnValue(of({ versionNo: 8, presentation: { ...detail.presentation, title: 'Renamed talk' } }));
  const { root, click, changeTitle } = await setup({ command });
  expect(root.querySelector('h1')?.textContent).toBe('Original talk');
  expect([...root.querySelectorAll('a')].map(link => link.getAttribute('href'))).toEqual([
    '/aq/manage/event', '/aq/manage/event/schedule', '/aq/manage/event/presentations', '/aq/feedback/talk',
  ]);
  click('Edit presentation title');
  changeTitle(' Renamed talk ');
  expect(command).toHaveBeenCalledExactlyOnceWith('PATCH', path, {
    expectedVersionNo: 7, schedule: { title: 'Renamed talk', startAt: detail.presentation.startAt,
      endAt: detail.presentation.endAt, venue: 'Hall' },
  });
  expect(root.querySelector('h1')?.textContent).toBe('Renamed talk');
});

it('requires a reload after a concurrent presentation edit', async () => {
  const command = vi.fn().mockReturnValue(throwError(() => new HttpErrorResponse({ status: 409 })));
  const read = vi.fn().mockReturnValueOnce(of(detail))
    .mockReturnValueOnce(of({ versionNo: 8, presentation: { ...detail.presentation, title: 'Updated elsewhere' } }));
  const { root, click, changeTitle } = await setup({ read, command });
  click('Edit presentation title');
  changeTitle('Conflicting title');
  expect(root.textContent).toContain('This presentation has changed.');
  expect(root.querySelector('form')).toBeNull();
  click('Discard edits and reload the latest version');
  expect(root.querySelector('h1')?.textContent).toBe('Updated elsewhere');
  expect(command).toHaveBeenCalledTimes(1);
});

it('reuses the scoped participant editor and only reads the directory after participant authorization', async () => {
  const participantPath = 'presentations/talk/participants';
  const read = vi.fn().mockReturnValueOnce(of(detail)).mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 404 })))
    .mockReturnValueOnce(of({ versionNo: 7, assignments: [], pendingPresenters: [] }))
    .mockReturnValueOnce(of({ ...detail, versionNo: 8 }));
  const { root, harness, click, projectWorkspaceMembers } = await setup({ read });
  expect(read).toHaveBeenCalledExactlyOnceWith(path);
  click('Assign participants');
  await harness.fixture.whenStable();
  harness.detectChanges();
  expect(root.textContent).toContain('Participant management is unavailable');
  expect(projectWorkspaceMembers).not.toHaveBeenCalled();
  expect(root.querySelector('h1')?.textContent).toBe('Original talk');
  click('Assign participants');
  expect(read).toHaveBeenLastCalledWith(participantPath);
  expect(projectWorkspaceMembers).toHaveBeenCalledExactlyOnceWith('project');
  expect(root.querySelector('app-aq-participant-editor')).not.toBeNull();
  click('Close assignment editor');
  expect(read).toHaveBeenLastCalledWith(path);
});

it('ignores old presentation data when authorization is cleared', async () => {
  const pending = new Subject<typeof detail>();
  const { root, harness, clear } = await setup({ read: vi.fn().mockReturnValue(pending) });
  clear();
  pending.next(detail);
  pending.complete();
  harness.detectChanges();
  expect(root.textContent).toContain('The presentation is unavailable.');
  expect(root.textContent).not.toContain('Original talk');
  expect(root.querySelector('app-aq-participant-editor')).toBeNull();
});

it('keeps the scoped participant action available during a presentation catch-up', async () => {
  const pending = new Subject<typeof detail>();
  const participants = { versionNo: 7, assignments: [], pendingPresenters: [] };
  const read = vi.fn().mockReturnValueOnce(of(detail)).mockReturnValueOnce(pending).mockReturnValueOnce(of(participants));
  const { root, harness, click, catchUp, clear } = await setup({ read });

  catchUp();
  click('Assign participants');
  expect(read).toHaveBeenLastCalledWith('presentations/talk/participants');
  expect(root.querySelector('app-aq-participant-editor')).not.toBeNull();

  clear();
  pending.next(detail);
  pending.complete();
  harness.detectChanges();
  expect(root.textContent).toContain('The presentation is unavailable.');
  expect(root.querySelector('app-aq-participant-editor')).toBeNull();
  expect(root.textContent).not.toContain(detail.presentation.title);
});

it('keeps an open title edit bound to its original version during catch-up', async () => {
  const pending = new Subject<typeof detail>();
  const read = vi.fn().mockReturnValueOnce(of(detail)).mockReturnValueOnce(pending);
  const command = vi.fn().mockReturnValue(of({ ...detail, versionNo: 8,
    presentation: { ...detail.presentation, title: 'My edit' } }));
  const { root, harness, click, catchUp, changeTitle } = await setup({ read, command });

  catchUp();
  click('Edit presentation title');
  const input = root.querySelector<HTMLInputElement>('form input')!;
  input.value = 'My edit';
  pending.next({ ...detail, versionNo: 8, presentation: { ...detail.presentation, title: 'Concurrent edit' } });
  pending.complete();
  harness.detectChanges();
  expect(input.value).toBe('My edit');

  changeTitle('My edit');
  expect(command).toHaveBeenCalledWith('PATCH', path, expect.objectContaining({ expectedVersionNo: detail.versionNo }));
});

it('rejects a presentation response bound to a different Event', async () => {
  const { root } = await setup({ read: vi.fn().mockReturnValue(of({
    ...detail, presentation: { ...detail.presentation, eventId: 'another-event' },
  })) });
  expect(root.textContent).toContain('The presentation is unavailable.');
  expect(root.textContent).not.toContain('Original talk');
});
