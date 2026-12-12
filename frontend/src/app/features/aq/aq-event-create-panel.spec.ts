import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, Subject } from 'rxjs';

import { AuthSessionFacade, DEFAULT_AUTH_SESSION } from '../../core/auth/auth-session.facade';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { WorkspaceSelectionFacade } from '../../core/workspace/workspace-selection.facade';
import { AqApi } from './aq-api';
import { AqEventCreatePanel } from './aq-event-create-panel';

const workspace = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const project = '00000000-0000-4000-8000-000000000003';
const eventId = '00000000-0000-4000-8000-000000000004';

describe('AQ project event draft entry', () => {
  function render() {
    const selection = signal({ status: 'selected', workspaceId: workspace });
    const transitionRevision = signal(0);
    const authorizationRevision = signal(0);
    const session = signal(DEFAULT_AUTH_SESSION);
    const read = vi.fn().mockReturnValue(of({ canCreateEvent: true }));
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]), provideHttpClient(), provideHttpClientTesting(),
        { provide: AuthSessionFacade, useValue: { session } },
        { provide: WorkspaceSelectionFacade, useValue: { selection, transitionRevision } },
        { provide: RealtimeFacade, useValue: { authorizationRevision } },
        { provide: I18nService, useValue: { locale: () => 'en', localeTag: () => 'en' } },
        { provide: AqApi, useValue: { read } },
      ],
    });
    const fixture = TestBed.createComponent(AqEventCreatePanel);
    fixture.detectChanges();
    const http = TestBed.inject(HttpTestingController);
    const element = fixture.nativeElement as HTMLElement;
    const find = <T extends HTMLElement>(id: string): T | null =>
      element.querySelector<T>('[data-testid="' + id + '"]');
    function open() {
      find<HTMLButtonElement>('aq-event-create-toggle')!.click();
      fixture.detectChanges();
      return http.expectOne(request => request.method === 'GET' && request.url === '/api/projects' &&
        request.params.get('workspaceId') === workspace &&
        request.params.get('page') === '1' && request.params.get('pageSize') === '25');
    }
    function load() {
      open().flush({ items: [{ id: project, workspaceId: workspace, title: 'Synthetic project' }], totalCount: 1 });
      fixture.detectChanges();
      const select = find<HTMLSelectElement>('aq-event-project')!;
      select.value = project;
      select.dispatchEvent(new Event('change'));
      fixture.detectChanges();
    }
    function submit(start = '2026-12-13T10:00', end = '2026-12-13T11:00') {
      find<HTMLInputElement>('aq-event-title')!.value = ' Synthetic event ';
      find<HTMLInputElement>('aq-event-start')!.value = start;
      find<HTMLInputElement>('aq-event-end')!.value = end;
      element.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      fixture.detectChanges();
    }
    return { fixture, http, element, find, open, load, submit, read, selection, transitionRevision, authorizationRevision, session };
  }

  afterEach(() => TestBed.resetTestingModule());

  it('requires current access before displaying the draft form', () => {
    const { http, read, load, find, element } = render();
    read.mockReturnValue(of({ canCreateEvent: false }));
    http.expectNone('/api/projects');
    load();
    expect(read).toHaveBeenCalledExactlyOnceWith('projects/aq-event-creation-access', { projectId: project, workspaceId: workspace });
    expect(find('aq-event-create')).toBeNull();
    expect(element.textContent).toContain('Event creation or AQ management is not available');
    http.expectNone({ method: 'POST', url: '/api/events' });
    http.verify();
  });

  it('creates only a project-scoped draft and accepts the matching authoritative receipt once', () => {
    const { http, load, submit, find, fixture } = render();
    load();
    submit();
    const command = http.expectOne({ method: 'POST', url: '/api/events' });
    expect(command.request.body).toEqual({
      projectId: project, title: 'Synthetic event', status: 0,
      startsAt: new Date('2026-12-13T10:00').toISOString(),
      endsAt: new Date('2026-12-13T11:00').toISOString(),
    });
    expect(find<HTMLButtonElement>('aq-event-create')!.disabled).toBe(true);
    fixture.nativeElement.querySelector('form').dispatchEvent(new Event('submit', { cancelable: true }));
    http.expectNone({ method: 'POST', url: '/api/events' });
    command.flush({ id: eventId, projectId: project, status: 0, workspaceId: null, groupId: null });
    fixture.detectChanges();
    expect(find('aq-created-event')?.getAttribute('href')).toBe('/aq/manage/' + eventId);
    expect(find<HTMLButtonElement>('aq-event-create')!.disabled).toBe(true);
    http.verify();
  });

  it('rejects invalid times and does not offer a management link for an uncertain response', () => {
    const { http, load, submit, find, fixture, element } = render();
    load();
    submit('2026-12-13T11:00', '2026-12-13T10:00');
    http.expectNone({ method: 'POST', url: '/api/events' });
    expect(element.textContent).toContain('valid time range');
    submit();
    http.expectOne({ method: 'POST', url: '/api/events' }).flush({
      id: eventId, projectId: other, status: 0,
    });
    fixture.detectChanges();
    expect(find('aq-created-event')).toBeNull();
    expect(find<HTMLButtonElement>('aq-event-create')!.disabled).toBe(true);
    expect(element.textContent).toContain('Creation was not confirmed');
    http.verify();
  });

  it('rejects a project page with a mismatched workspace', () => {
    const { http, open, fixture, find, element, read } = render();
    open().flush({ items: [{ id: project, workspaceId: other, title: 'Unexpected project' }], totalCount: 1 });
    fixture.detectChanges();
    expect(find('aq-event-project')).toBeNull();
    expect(element.textContent).not.toContain('Unexpected project');
    expect(read).not.toHaveBeenCalled();
    http.verify();
  });

  it('does not display a delayed permission result after workspace replacement', () => {
    const { http, load, fixture, find, read, selection, transitionRevision } = render();
    const delayed = new Subject<{ canCreateEvent: boolean }>();
    read.mockReturnValue(delayed);
    load();
    expect(find('aq-event-create')).toBeNull();
    selection.set({ status: 'selected', workspaceId: other });
    transitionRevision.update(value => value + 1);
    fixture.detectChanges();
    delayed.next({ canCreateEvent: true });
    fixture.detectChanges();
    expect(find('aq-event-create')).toBeNull();
    http.expectOne(request => request.url === '/api/projects' && request.params.get('workspaceId') === other)
      .flush({ items: [], totalCount: 0 });
    fixture.detectChanges();
    expect(find('aq-event-create')).toBeNull();
    http.verify();
  });
});
