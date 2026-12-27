import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';

import { AuthSessionFacade, DEFAULT_AUTH_SESSION } from '../../core/auth/auth-session.facade';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { COGLATAS_WORKSPACE_PREFERENCE_STORAGE } from '../../core/workspace/workspace-preference.service';
import { WorkspaceSelectionFacade } from '../../core/workspace/workspace-selection.facade';
import { WorkspacesFacade } from '../workspaces/workspaces.facade';
import { AqApi } from './aq-api';
import { AqFormsHome } from './aq-forms-home';

const form = { id: 'survey-a', title: 'One study', state: 'draft', description: 'Planning interview questions.' };

describe('AQ Forms home', () => {
  function render(read = vi.fn().mockReturnValue(of({ items: [form] })), storedLayout = 'cards',
    recentRead = vi.fn().mockReturnValue(of({ items: [] })), command = vi.fn(),
    accessRead = vi.fn().mockReturnValue(of({ canOpenCatalogue: true }))) {
    const storage = { getItem: () => storedLayout, setItem: vi.fn(), removeItem: vi.fn() };
    const selection = signal({ status: 'selected', workspaceId: 'workspace-a' });
    const authorizationRevision = signal(0);
    const dashboard = signal({ status: 'ready', workspaces: [
      { id: 'workspace-a', displayName: 'Workspace A', capabilities: ['openWorkspace'] },
      { id: 'workspace-b', displayName: 'Workspace B', capabilities: ['openWorkspace'] },
    ] });
    const durableEvents$ = new Subject<{ eventType: string; aggregateType: string; aggregateId: string }>();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: COGLATAS_WORKSPACE_PREFERENCE_STORAGE, useValue: storage },
        { provide: AuthSessionFacade, useValue: {
          currentUser: () => DEFAULT_AUTH_SESSION.currentUser,
          currentTenant: () => DEFAULT_AUTH_SESSION.currentTenant,
        } },
        { provide: I18nService, useValue: { locale: () => 'en', localeTag: () => 'en' } },
        { provide: RealtimeFacade, useValue: {
          authorizationRevision, durableEvents$, registerSubscription: () => () => {}, registerCatchUp: () => () => {},
        } },
        { provide: WorkspaceSelectionFacade, useValue: { selection, transitionRevision: signal(0) } },
        { provide: WorkspacesFacade, useValue: { dashboard } },
        { provide: AqApi, useValue: { command, read: (path: string, query: Record<string, string>) => {
          if (path === 'forms/workspace-access') return accessRead(path, query);
          return query['pageSize'] === '3' ? recentRead(path, query) : read(path, query);
        } } },
      ],
    });
    const fixture = TestBed.createComponent(AqFormsHome);
    fixture.detectChanges();
    return { fixture, root: fixture.nativeElement as HTMLElement, read, selection, authorizationRevision, dashboard, storage, durableEvents$ };
  }

  it('refetches only the current Workspace catalogue when the lifecycle hint arrives', () => {
    const read = vi.fn().mockReturnValueOnce(of({ items: [form] })).mockReturnValue(of({ items: [] }));
    const { fixture, root, durableEvents$ } = render(read);
    const hint = { eventType: 'Forms.SurveyCatalogueInvalidated.v1', aggregateType: 'Workspace' };
    durableEvents$.next({ ...hint, aggregateId: 'workspace-b' });
    expect(read).toHaveBeenCalledTimes(1);
    durableEvents$.next({ ...hint, aggregateId: 'workspace-a' });
    fixture.detectChanges();
    expect(read).toHaveBeenCalledTimes(2);
    expect(root.textContent).not.toContain(form.title);
  });

  it('reads the selected Workspace and exposes separate catalogue and event destinations', () => {
    const { root, read } = render();
    expect(read).toHaveBeenCalledExactlyOnceWith('workspaces/workspace-a/survey-forms', {});
    expect(root.textContent).toContain('One study');
    expect(root.textContent).toContain('Draft');
    expect(root.querySelector('[data-testid="aq-open-catalogue"]')?.getAttribute('href'))
      .toBe('/workspaces/workspace-a/survey-forms');
    expect(root.querySelector('[data-testid="aq-create-form"]')?.getAttribute('href'))
      .toBe('/workspaces/workspace-a/survey-forms/new');
    expect(root.querySelector('.forms-item h3 a')?.getAttribute('href'))
      .toBe('/workspaces/workspace-a/survey-forms/survey-a/edit');
    expect(root.querySelector('a[aria-label="Preview · One study"]')?.getAttribute('href'))
      .toBe('/workspaces/workspace-a/survey-forms/survey-a/edit?view=preview');
    expect(root.querySelector('[data-testid="aq-open-events"]')?.getAttribute('href')).toBe('/aq/manage');
    expect(root.querySelector('a[href="/workspaces/workspace-a/survey-templates"]')?.textContent?.trim())
      .toBe('Manage templates');
    expect(root.querySelector('[data-testid^="aq-grant-"]')).toBeNull();
  });

  it('keeps blank creation available while removing unsupported authoring links for own-only actors', () => {
    const read = vi.fn().mockReturnValue(of({ items: [{ ...form, state: 'published' }] }));
    const access = vi.fn().mockReturnValue(of({ canOpenCatalogue: true, onlyOwnAuthoring: true }));
    const { root } = render(read, undefined, undefined, undefined, access);

    expect(access).toHaveBeenCalledExactlyOnceWith('forms/workspace-access', { workspaceId: 'workspace-a' });
    expect(root.querySelector('[data-testid="aq-create-form"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="aq-open-catalogue"]')).not.toBeNull();
    expect(root.querySelector('a[href$="#templates"]')).toBeNull();
    expect(root.querySelector('a[href$="/survey-templates"]')).toBeNull();
    expect(root.querySelector('a[aria-label="Duplicate · One study"]')).toBeNull();
  });

  it('keeps the authoring access and catalogue when the selected Workspace metadata refreshes', () => {
    const access = vi.fn().mockReturnValue(of({ canOpenCatalogue: true }));
    const { root, fixture, read, dashboard } = render(undefined, undefined, undefined, undefined, access);
    const search = root.querySelector<HTMLInputElement>('input[type="search"]')!;
    search.value = 'Pending search';
    search.dispatchEvent(new Event('input'));

    dashboard.update(value => ({ ...value, workspaces: value.workspaces.map(workspace =>
      ({ ...workspace, displayName: workspace.displayName + ' updated' })) }));
    fixture.detectChanges();

    expect(access).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
    expect(search.value).toBe('Pending search');
    expect(root.querySelector('a[href$="/survey-templates"]')).not.toBeNull();
  });

  it('clears authoring links on a Workspace change and ignores a stale full-access reply', () => {
    const stale = new Subject<{ canOpenCatalogue: boolean }>();
    const access = vi.fn()
      .mockReturnValueOnce(of({ canOpenCatalogue: true }))
      .mockReturnValueOnce(stale)
      .mockReturnValueOnce(of({ canOpenCatalogue: true, onlyOwnAuthoring: true }));
    const { root, fixture, selection, authorizationRevision } =
      render(undefined, undefined, undefined, undefined, access);

    expect(root.querySelector('a[href$="#templates"]')).not.toBeNull();
    expect(root.querySelector('a[href$="/survey-templates"]')).not.toBeNull();
    authorizationRevision.set(1);
    fixture.detectChanges();
    expect(root.querySelector('a[href$="#templates"]')).toBeNull();

    selection.set({ status: 'selected', workspaceId: 'workspace-b' });
    fixture.detectChanges();
    stale.next({ canOpenCatalogue: true });
    fixture.detectChanges();
    expect(root.querySelector('a[href$="#templates"]')).toBeNull();
    expect(root.querySelector('a[href$="/survey-templates"]')).toBeNull();
    expect(root.querySelector('[data-testid="aq-create-form"]')?.getAttribute('href'))
      .toBe('/workspaces/workspace-b/survey-forms/new');
  });

  it('requires confirmation and refreshes the catalogue using the reviewed lifecycle revision', () => {
    const row = { ...form, lifecycleRevision: 'reviewed' };
    const read = vi.fn().mockReturnValueOnce(of({ items: [row] })).mockReturnValue(of({ items: [] }));
    const applyingLifecycle = new Subject<boolean>();
    const command = vi.fn().mockReturnValue(applyingLifecycle);
    const { root, fixture } = render(read, 'cards', undefined, command);

    const dialog = root.querySelector<HTMLDialogElement>('dialog')!;
    // jsdom does not implement the native modal methods.
    dialog.showModal = () => {
      dialog.open = true;
      dialog.querySelector<HTMLElement>('[autofocus]')?.focus();
    };
    dialog.close = () => { dialog.open = false; };
    root.querySelector<HTMLButtonElement>('button[aria-label="Archive form · One study"]')!.click();
    fixture.detectChanges();
    expect(dialog.open).toBe(true);
    expect(document.activeElement).toBe(dialog.querySelector('[autofocus]'));
    expect(dialog.textContent).toContain('closes response reception');
    expect(command).not.toHaveBeenCalled();
    const idleCancel = new Event('cancel', { cancelable: true });
    dialog.dispatchEvent(idleCancel);
    expect(idleCancel.defaultPrevented).toBe(false);

    dialog.querySelectorAll<HTMLButtonElement>('button')[1].click();
    fixture.detectChanges();
    expect(command).toHaveBeenCalledExactlyOnceWith('PATCH', 'workspaces/workspace-a/survey-forms/survey-a/lifecycle', {
      state: 'archived', expectedRevision: 'reviewed',
    });
    const busyCancel = new Event('cancel', { cancelable: true });
    dialog.dispatchEvent(busyCancel);
    expect(busyCancel.defaultPrevented).toBe(true);
    applyingLifecycle.next(true);
    fixture.detectChanges();
    expect(dialog.open).toBe(false);
    expect(root.querySelector('[role="status"]')?.textContent).toContain('Form archived.');
    expect(root.querySelector('.forms-item')).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('keeps an open lifecycle review through a same-scope refresh of the same revision', () => {
    const row = { ...form, lifecycleRevision: 'reviewed' };
    const refresh = new Subject<{ items: typeof row[] }>();
    const read = vi.fn().mockReturnValueOnce(of({ items: [row] })).mockReturnValueOnce(refresh)
      .mockReturnValueOnce(of({ items: [{ ...row, lifecycleRevision: 'changed' }] }))
      .mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 403 })));
    const { root, fixture, durableEvents$ } = render(read);
    const dialog = root.querySelector<HTMLDialogElement>('dialog')!;
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = () => { dialog.open = false; };
    const reviewArchive = () => {
      root.querySelector<HTMLButtonElement>('button[aria-label="Archive form · One study"]')!.click();
      fixture.detectChanges();
    };
    reviewArchive();
    expect(dialog.open).toBe(true);

    const invalidate = () => durableEvents$.next({ eventType: 'Forms.SurveyCatalogueInvalidated.v1',
      aggregateType: 'Workspace', aggregateId: 'workspace-a' });
    invalidate();
    fixture.detectChanges();
    expect(dialog.open).toBe(true);
    refresh.next({ items: [row] });
    fixture.detectChanges();
    expect(dialog.open).toBe(true);

    invalidate();
    fixture.detectChanges();
    expect(dialog.open).toBe(false);
    expect(dialog.textContent).not.toContain(row.title);

    reviewArchive();
    expect(dialog.open).toBe(true);
    invalidate();
    fixture.detectChanges();
    expect(dialog.open).toBe(false);
    expect(root.textContent).not.toContain(row.title);
  });

  it('links to recently edited forms using the bounded Workspace projection', () => {
    const lastEditedAtUtc = '2026-12-10T10:00:00Z';
    const recentRead = vi.fn().mockReturnValue(of({ items: [
      { ...form, id: 'recent-form', title: 'Edited study', lastEditedAtUtc },
    ] }));
    const { root, fixture, read } = render(undefined, 'cards', recentRead);

    expect(recentRead).toHaveBeenCalledExactlyOnceWith('workspaces/workspace-a/survey-forms', {
      pageSize: '3', sort: 'recently-edited',
    });
    const recent = root.querySelector('.forms-recent')!;
    expect(recent.querySelector('a')?.getAttribute('href')).toBe('/workspaces/workspace-a/survey-forms/recent-form/edit');
    expect(recent.querySelector('time')?.getAttribute('datetime')).toBe(lastEditedAtUtc);

    const search = root.querySelector<HTMLInputElement>('input[type="search"]')!;
    search.value = 'new search';
    search.dispatchEvent(new Event('input'));
    root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();

    expect(read).toHaveBeenLastCalledWith('workspaces/workspace-a/survey-forms', { search: 'new search' });
    expect(root.querySelector('.forms-recent')).toBeNull();
    expect(recentRead).toHaveBeenCalledTimes(1);
  });

  it('clears recent links during actor authorization revalidation and rejects late prior results', () => {
    const stale = new Subject<{ items: typeof form[] }>();
    const recentRead = vi.fn()
      .mockReturnValueOnce(of({ items: [{ ...form, id: 'initial', title: 'Initially visible' }] }))
      .mockReturnValueOnce(stale)
      .mockReturnValueOnce(of({ items: [{ ...form, id: 'current', title: 'Current workspace' }] }));
    const read = vi.fn().mockReturnValue(of({ items: [form] }));
    const { root, fixture, selection, authorizationRevision } = render(read, 'cards', recentRead);

    expect(root.querySelector('.forms-recent')?.textContent).toContain('Initially visible');
    authorizationRevision.set(1);
    fixture.detectChanges();
    expect(root.querySelector('.forms-recent')).toBeNull();

    selection.set({ status: 'selected', workspaceId: 'workspace-b' });
    fixture.detectChanges();
    stale.next({ items: [{ ...form, id: 'late', title: 'Prior workspace' }] });
    fixture.detectChanges();
    expect(root.querySelector('.forms-recent')?.textContent).toContain('Current workspace');
    expect(root.querySelector('.forms-recent')?.textContent).not.toContain('Prior workspace');
    expect(root.querySelector('.forms-recent a')?.getAttribute('href')).toBe('/workspaces/workspace-b/survey-forms/current/edit');
  });

  it('removes recent links when the catalogue is denied', () => {
    const read = vi.fn()
      .mockReturnValueOnce(of({ items: [form] }))
      .mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 404 })));
    const recentRead = vi.fn().mockReturnValue(of({ items: [form] }));
    const { root, fixture } = render(read, 'cards', recentRead);

    expect(root.querySelector('.forms-recent')).not.toBeNull();
    root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();
    expect(root.querySelector('.forms-recent')).toBeNull();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('permission');
  });

  it('opens the contextual action disclosure and returns keyboard focus to its trigger on Escape', () => {
    const { fixture, root } = render(vi.fn().mockReturnValue(of({ items: [form] })));
    const actions = root.querySelector<HTMLDetailsElement>('details.forms-item-actions')!;
    const trigger = actions.querySelector<HTMLElement>('summary')!;
    expect(trigger.getAttribute('aria-label')).toBe('Form actions · One study');
    expect(actions.open).toBe(false);

    trigger.click();
    fixture.detectChanges();
    expect(actions.open).toBe(true);
    const preview = actions.querySelector<HTMLAnchorElement>('a')!;
    expect(preview.getAttribute('href')).toBe('/workspaces/workspace-a/survey-forms/survey-a/edit?view=preview');
    expect(actions.querySelectorAll('a')).toHaveLength(1);
    preview.focus();
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    preview.dispatchEvent(escape);
    fixture.detectChanges();

    expect(escape.defaultPrevented).toBe(true);
    expect(actions.open).toBe(false);
    expect(document.activeElement).toBe(trigger);
  });

  it('places catalogue actions above a bottom-edge trigger and closes on outside pointer without moving focus', () => {
    const { fixture, root } = render();
    const actions = root.querySelector<HTMLDetailsElement>('details.forms-item-actions')!;
    const trigger = actions.querySelector('summary')!;
    const panel = actions.querySelector('ul')!;
    const outside = root.querySelector<HTMLInputElement>('input[type="search"]')!;
    const viewportHeight = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(800);
    try {
      vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(new DOMRect(200, 740, 44, 44));
      vi.spyOn(panel, 'scrollHeight', 'get').mockReturnValue(160);
      trigger.click();
      actions.dispatchEvent(new Event('toggle'));
      expect(actions.dataset['placement']).toBe('above');

      panel.querySelector('a')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      expect(actions.open).toBe(true);
      outside.focus();
      outside.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      expect(actions.open).toBe(false);
      expect(actions.dataset['placement']).toBeUndefined();
      expect(document.activeElement).toBe(outside);
    } finally {
      fixture.destroy();
      viewportHeight.mockRestore();
    }
  });

  it('shows authoritative publication state and only the available operator actions', () => {
    const available = { ...form, state: 'published', canReadHistory: true, canReadWorkspaceResponses: true,
      workspacePublicationState: 'notStarted', workspaceSubmittedResponseCount: 0 };
    const denied = { ...available, id: 'survey-b', title: 'Managed without response access', canReadWorkspaceResponses: false, workspaceSubmittedResponseCount: 39 };
    const { root } = render(vi.fn().mockReturnValue(of({ items: [available, denied] })));
    expect(root.textContent).toContain('Reception scheduled');
    expect(root.textContent).toContain('0 submitted');
    expect(root.textContent).not.toContain('39 submitted');
    expect(root.querySelector('a[aria-label="Settings · One study"]')?.getAttribute('href'))
      .toBe('/workspaces/workspace-a/survey-forms/survey-a/edit?view=settings');
    expect(root.querySelector('a[aria-label="Publication · One study"]')?.getAttribute('href'))
      .toBe('/workspaces/workspace-a/survey-forms/survey-a/edit?view=publication');
    expect(root.querySelector('a[aria-label="Responses · One study"]')?.getAttribute('href'))
      .toBe('/workspaces/workspace-a/survey-forms/survey-a/edit?view=responses');
    expect(root.querySelector('a[aria-label="Responses · Managed without response access"]')).toBeNull();
    expect(root.querySelector('a[aria-label="Analytics · One study"]')?.getAttribute('href'))
      .toBe('/workspaces/workspace-a/survey-forms/survey-a/edit?view=analytics');
    expect(root.querySelector('a[aria-label="Analytics · Managed without response access"]')).toBeNull();
  });

  it('filters on the server and carries the applied filters into subsequent pages', () => {
    const result = { id: 'survey-b', title: 'Published study', state: 'published', createdByCurrentActor: true, createdAtUtc: '2026-11-04T10:00:00Z' };
    const next = { id: 'survey-c', title: 'Another study', state: 'published' };
    const api = vi.fn()
      .mockReturnValueOnce(of({ items: [form] }))
      .mockReturnValueOnce(of({ items: [result], nextCursor: 'next-page' }))
      .mockReturnValueOnce(of({ items: [next] }));
    const { fixture, root, read } = render(api);
    const search = root.querySelector<HTMLInputElement>('input[type="search"]')!;
    search.value = ' study ';
    search.dispatchEvent(new Event('input'));
    const state = root.querySelectorAll<HTMLSelectElement>('select')[1];
    state.value = 'published';
    state.dispatchEvent(new Event('change'));
    const creator = root.querySelectorAll<HTMLSelectElement>('select')[2];
    creator.value = 'me';
    creator.dispatchEvent(new Event('change'));
    root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();
    expect(read).toHaveBeenLastCalledWith('workspaces/workspace-a/survey-forms', { search: 'study', state: 'published', createdByMe: 'true' });
    expect(root.textContent).not.toContain('One study');
    const loadMore = Array.from(root.querySelectorAll('button')).find(button => button.textContent?.includes('Load more forms'));
    loadMore!.click();
    fixture.detectChanges();
    expect(read).toHaveBeenLastCalledWith(
      'workspaces/workspace-a/survey-forms', { search: 'study', state: 'published', createdByMe: 'true', cursor: 'next-page' },
    );
    expect(root.textContent).toContain('Published study');
    expect(root.textContent).toContain('Another study');
    expect(root.querySelector('.forms-item time')?.getAttribute('datetime')).toBe(result.createdAtUtc);
    expect(root.querySelector('.forms-item-dates')?.textContent).toContain('Created by me');
  });

  it('filters reception for a survey manager and keeps the filter across cursor pages', () => {
    const managed = { ...form, canReadHistory: true };
    const next = { ...managed, id: 'second' };
    const { fixture, root, read } = render(vi.fn()
      .mockReturnValueOnce(of({ items: [managed] }))
      .mockReturnValueOnce(of({ items: [managed], nextCursor: 'reception-page' }))
      .mockReturnValueOnce(of({ items: [next] })));
    const reception = root.querySelector<HTMLSelectElement>('label select:has(option[value="open"])')!;
    reception.value = 'open';
    reception.dispatchEvent(new Event('change'));
    root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();
    expect(read).toHaveBeenLastCalledWith('workspaces/workspace-a/survey-forms', { reception: 'open' });
    const loadMore = Array.from(root.querySelectorAll('button')).find(button => button.textContent?.includes('Load more forms'));
    loadMore!.click();
    fixture.detectChanges();
    expect(read).toHaveBeenLastCalledWith('workspaces/workspace-a/survey-forms', { reception: 'open', cursor: 'reception-page' });
  });

  it('restores the layout and restarts at the first server-sorted page while preserving filters', () => {
    const second = { id: 'second', title: 'Another survey', state: 'published', versionNo: 2 };
    const sorted = new Subject<{ items: (typeof form | typeof second)[]; nextCursor: string }>();
    const api = vi.fn()
      .mockReturnValueOnce(of({ items: [form] }))
      .mockReturnValueOnce(of({ items: [form], nextCursor: 'old-page' }))
      .mockReturnValueOnce(sorted)
      .mockReturnValueOnce(of({ items: [form] }));
    const { fixture, root, read, storage } = render(api, 'list');
    expect(root.querySelector('.forms-items--list')).not.toBeNull();
    const search = root.querySelector<HTMLInputElement>('input[type="search"]')!;
    search.value = 'survey';
    search.dispatchEvent(new Event('input'));
    root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();
    const sort = root.querySelector<HTMLSelectElement>('.sort-control select')!;
    sort.focus();
    sort.value = 'title-asc';
    sort.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(document.activeElement).toBe(sort);
    expect(root.querySelector('.forms-item')).toBeNull();
    expect(read).toHaveBeenLastCalledWith('workspaces/workspace-a/survey-forms', { search: 'survey', sort: 'title-asc' });
    sorted.next({ items: [second], nextCursor: 'sorted-page' });
    fixture.detectChanges();
    Array.from(root.querySelectorAll('button')).find(button => button.textContent?.includes('Load more forms'))!.click();
    fixture.detectChanges();
    expect(read).toHaveBeenLastCalledWith(
      'workspaces/workspace-a/survey-forms', { search: 'survey', sort: 'title-asc', cursor: 'sorted-page' },
    );
    expect(Array.from(root.querySelectorAll('.forms-item h3')).map(title => title.textContent?.trim()))
      .toEqual(['Another survey', 'One study']);
    expect(root.textContent).toContain('Form revision 2');
    expect(root.textContent).toContain('Questions published');
    expect(root.querySelector('[aria-label="Duplicate · Another survey"]')?.getAttribute('href'))
      .toBe('/workspaces/workspace-a/survey-forms/new?from=second');
    expect(root.querySelector('[aria-label="Duplicate · One study"]')).toBeNull();
    expect(read).toHaveBeenCalledTimes(4);
    Array.from(root.querySelectorAll('button')).find(button => button.textContent?.trim() === 'Cards')!.click();
    fixture.detectChanges();
    expect(root.querySelector('.forms-items--list')).toBeNull();
    expect(storage.setItem).toHaveBeenCalledWith('coglatas.aq.forms.layout', 'cards');
  });

  it('discovers archived forms separately and opens their read-only history', () => {
    const archived = { ...form, id: 'archived-form', title: 'Archived study', state: 'archived', versionNo: 2,
      canReadHistory: true };
    const api = vi.fn()
      .mockReturnValueOnce(of({ items: [form] }))
      .mockReturnValueOnce(of({ items: [archived], nextCursor: 'archived-next' }))
      .mockReturnValueOnce(of({ items: [] }));
    const { fixture, root, read } = render(api);
    const filter = root.querySelector<HTMLSelectElement>('select:has(option[value=archived])')!;
    filter.value = 'archived';
    filter.dispatchEvent(new Event('change'));
    root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();

    expect(read).toHaveBeenLastCalledWith('workspaces/workspace-a/survey-forms', { state: 'archived' });
    expect(root.querySelector('.forms-item h3')?.textContent?.trim()).toBe('Archived study');
    expect(root.querySelector('.forms-item a')).toBeNull();
    expect(root.querySelector('.forms-item .forms-state')?.textContent?.trim()).toBe('Archived');
    root.querySelector<HTMLButtonElement>('button[aria-label="Form history · Archived study"]')!.click();
    fixture.detectChanges();
    expect(read).toHaveBeenLastCalledWith('forms/archived-form/history', {});
    expect(root.textContent).toContain('No entries in this history.');
  });

  it('keeps history open during a same-scope refresh and clears it on authorization change', () => {
    const archived = { ...form, state: 'archived', canReadHistory: true };
    const refresh = new Subject<{ items: typeof archived[] }>();
    const api = vi.fn()
      .mockReturnValueOnce(of({ items: [form] }))
      .mockReturnValueOnce(of({ items: [archived] }))
      .mockReturnValueOnce(of({ items: [] }))
      .mockReturnValueOnce(refresh)
      .mockReturnValueOnce(of({ items: [] }));
    const { fixture, root, durableEvents$, authorizationRevision } = render(api);
    const filter = root.querySelector<HTMLSelectElement>('select:has(option[value=archived])')!;
    filter.value = 'archived';
    filter.dispatchEvent(new Event('change'));
    root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();
    root.querySelector<HTMLButtonElement>('button[aria-label="Form history · One study"]')!.click();
    fixture.detectChanges();
    const history = root.querySelector('app-aq-form-history');
    expect(history?.textContent).toContain('No entries in this history.');

    durableEvents$.next({ eventType: 'Forms.SurveyCatalogueInvalidated.v1', aggregateType: 'Workspace', aggregateId: 'workspace-a' });
    fixture.detectChanges();
    expect(root.querySelector('app-aq-form-history')).toBe(history);
    expect(history?.textContent).toContain('No entries in this history.');
    refresh.next({ items: [archived] });
    fixture.detectChanges();
    expect(root.querySelector('app-aq-form-history')).toBe(history);

    authorizationRevision.set(1);
    fixture.detectChanges();
    expect(root.querySelector('app-aq-form-history')).toBeNull();
    expect(root.textContent).not.toContain(form.title);
  });

  it('requests the recently edited order and renders recorded edit and creation times separately', () => {
    const createdAtUtc = '2026-12-10T10:00:00Z';
    const lastEditedAtUtc = '2026-12-11T10:00:00Z';
    const api = vi.fn()
      .mockReturnValueOnce(of({ items: [form] }))
      .mockReturnValueOnce(of({ items: [{ ...form, createdAtUtc, lastEditedAtUtc }] }));
    const { fixture, root, read } = render(api);
    const sort = root.querySelector<HTMLSelectElement>('.sort-control select')!;
    sort.value = 'recently-edited';
    sort.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(read).toHaveBeenLastCalledWith('workspaces/workspace-a/survey-forms', { sort: 'recently-edited' });
    expect(root.querySelector('time[datetime="' + createdAtUtc + '"]')?.parentElement?.textContent).toContain('Created');
    expect(root.querySelector('time[datetime="' + lastEditedAtUtc + '"]')?.parentElement?.textContent).toContain('Last edited');
  });

  it('drops stale Workspace data and removes capability links when the new read is denied', () => {
    const refresh = new Subject<{ items: typeof form[] }>();
    const api = vi.fn()
      .mockReturnValueOnce(of({ items: [form] }))
      .mockReturnValueOnce(refresh)
      .mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 404 })));
    const { fixture, root, selection, authorizationRevision } = render(api);
    authorizationRevision.set(1);
    fixture.detectChanges();
    expect(root.textContent).not.toContain('One study');
    selection.set({ status: 'selected', workspaceId: 'workspace-b' });
    fixture.detectChanges();
    refresh.next({ items: [form] });
    fixture.detectChanges();
    expect(root.textContent).not.toContain('One study');
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('permission');
    expect(root.querySelector('[data-testid="aq-open-catalogue"]')).toBeNull();
    expect(root.querySelector('[data-testid="aq-create-form"]')).toBeNull();
  });
});
