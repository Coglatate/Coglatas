import { signal } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { AuthSessionFacade } from '../../core/auth/auth-session.facade';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { WorkspaceSelectionFacade } from '../../core/workspace/workspace-selection.facade';
import { WorkspacesFacade } from '../workspaces/workspaces.facade';
import { AqApi, type EventListPage } from './aq-api';
import { AqManagementIndex } from './aq-management-index';

describe('AQ presentation event directory', () => {
  const event = { id: 'event', title: 'Research fair', startsAt: '2026-12-01T12:00:00Z', relatedScope: { projectId: 'project' } };
  const unrelated = { ...event, id: 'team-calendar', title: 'Team calendar', relatedScope: {} };
  const tenant = { tenantId: 'tenant', isAvailable: true, isPlatformScope: false };

  function render(events: ReturnType<typeof vi.fn>) {
    const currentUser = signal({ userId: 'operator' });
    const authorizationRevision = signal(0);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]), provideHttpClient(),
        { provide: AqApi, useValue: { events } },
        { provide: AuthSessionFacade, useValue: { currentUser, currentTenant: () => tenant, session: () => ({ currentUser: currentUser(), currentTenant: tenant }) } },
        { provide: RealtimeFacade, useValue: { authorizationRevision } },
        { provide: WorkspaceSelectionFacade, useValue: { selection: signal({ workspaceId: null }), transitionRevision: signal(0) } },
        { provide: WorkspacesFacade, useValue: { dashboard: signal({ status: 'ready', workspaces: [] }) } },
        { provide: I18nService, useValue: { locale: () => 'en', localeTag: () => 'en',
          formatDateTime: (value: string) => value } },
      ],
    });
    const fixture = TestBed.createComponent(AqManagementIndex);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const button = (text: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === text)!;
    return { fixture, root, button, currentUser, authorizationRevision };
  }

  it('lists project events, links to Forms and feedback, and follows backend pagination', () => {
    const events = vi.fn().mockReturnValueOnce(of({ items: [event, unrelated], totalCount: 26 }))
      .mockReturnValueOnce(of({ items: [unrelated], totalCount: 26 }));
    const { root, fixture, button } = render(events);
    expect(root.querySelector('a[href="/aq/manage/event"]')?.textContent).toBe(event.title);
    expect(root.querySelector('a[href="/aq/forms"]')).not.toBeNull();
    expect(root.querySelector('a[href="/aq/feedback"]')).not.toBeNull();
    expect(root.querySelector('time')?.dateTime).toBe(event.startsAt);
    expect(root.textContent).not.toContain(unrelated.title);
    button('Next page').click();
    fixture.detectChanges();
    expect(events.mock.calls).toEqual([[1], [2]]);
    expect(root.textContent).toContain('No presentation events found on this page.');
    expect(button('Next page').disabled).toBe(true);
    expect(button('Previous page').disabled).toBe(false);
  });

  it('opens archived project Events from the directory', () => {
    const archived = { ...event, id: 'archived', title: 'Archived research fair' };
    const events = vi.fn().mockReturnValueOnce(of({ items: [event], totalCount: 1 }))
      .mockReturnValueOnce(of({ items: [archived], totalCount: 1 }));
    const { root, fixture, button } = render(events);
    button('Archived events').click();
    fixture.detectChanges();
    expect(events.mock.calls).toEqual([[1], [1, true]]);
    expect(button('Archived events').getAttribute('aria-pressed')).toBe('true');
    expect(root.querySelector('a[href="/aq/manage/archived"]')?.textContent).toBe(archived.title);
    expect(root.querySelector('a[href="/aq/manage/event"]')).toBeNull();
  });

  it('retries the page that failed', () => {
    const events = vi.fn().mockReturnValueOnce(of({ items: [event], totalCount: 26 }))
      .mockReturnValueOnce(throwError(() => new Error('Network failure')))
      .mockReturnValueOnce(of({ items: [], totalCount: 26 }));
    const { root, fixture, button } = render(events);
    button('Next page').click();
    fixture.detectChanges();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('Could not load');
    button('Retry this page').click();
    fixture.detectChanges();
    expect(events.mock.calls).toEqual([[1], [2], [2]]);
    expect(root.querySelector('[role="alert"]')).toBeNull();
  });

  it('clears protected rows and suppresses stale events after actor or authorization replacement', () => {
    const stale = new Subject<EventListPage>();
    const events = vi.fn().mockReturnValueOnce(of({ items: [event], totalCount: 26 }))
      .mockReturnValueOnce(stale).mockReturnValue(of({ items: [], totalCount: 0 }));
    const { root, fixture, button, currentUser, authorizationRevision } = render(events);
    button('Next page').click();
    currentUser.set({ userId: 'replacement' });
    fixture.detectChanges();
    expect(root.textContent).not.toContain(event.title);
    stale.next({ items: [{ ...event, title: 'Stale private event' }], totalCount: 26 });
    fixture.detectChanges();
    expect(root.textContent).not.toContain('Stale private event');
    authorizationRevision.update(value => value + 1);
    fixture.detectChanges();
    expect(events.mock.calls).toEqual([[1], [2], [1], [1]]);
  });
});
