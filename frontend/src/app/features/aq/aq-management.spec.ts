import { signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { Observable, of, Subject, throwError } from 'rxjs';
import { AuthSessionFacade } from '../../core/auth/auth-session.facade';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade, type ProtectedStateClearReason, type RealtimeCatchUpCallback } from '../../core/realtime/realtime.facade';
import { AppDataGridComponent } from '../../shared/grid/app-data-grid/app-data-grid.component';
import { AqApi, SurveyField } from './aq-api';
import { AqManagement } from './aq-management';
import { AqQrHistory } from './aq-qr-history';

describe('AqManagement workspace navigation', () => {
  const fields: SurveyField[] = [
    { fieldKey: 'first', label: 'First', type: 'text', required: true, options: [] },
    { fieldKey: 'second', label: 'Second', type: 'singleChoice', required: false,
      options: [{ optionKey: 'a', label: 'Option A' }, { optionKey: 'b', label: 'Option B' }] },
  ];
  const command = vi.fn();
  const memberReader = vi.fn(() => of([]));
  const download = vi.fn();
  let catchUp: RealtimeCatchUpCallback;
  let clearReportCount: () => void;
  let clearSelectedQr: (reason?: ProtectedStateClearReason) => void;
  let catchUpEventScope: RealtimeCatchUpCallback;
  let catchUpEventLifecycle: RealtimeCatchUpCallback;
  let programPublished = false;
  let shareCode = 'a';
  let durableEvents$: Subject<{ eventType: string; aggregateType: string; aggregateId: string }>;
  const surveyUrl = () => 'https://example.test/app/aq/surveys/' + shareCode.repeat(64);
  const share = () => of({ title: '発表 A', surveyUrl: surveyUrl(),
    pngBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aW5kAAAAASUVORK5CYII=' });
  function readDefault(path: string): Observable<unknown> {
    switch (path) {
      case 'events/event/feedback-settings':
      case 'events/other/feedback-settings':
        return of({ versionNo: 1, programCodeState: 'unissued', settings: {
          nameMode: 'anonymous', publicFields: [], programTargets: [], programPublished,
          receptionStopped: false, resultsStopped: false, accountBindingAllowed: false, timeZone: 'Asia/Tokyo',
          startAt: '2026-11-29T00:00:00Z', endAt: '2026-11-29T08:00:00Z',
        } });
      case 'events/event/presentations':
        return of({ items: [{ presentation: { id: 'presentation', title: '発表 A' }, versionNo: 1 }] });
      case 'events/event/survey-campaigns':
        return of({ items: [{ id: 'campaign', eventId: 'event', formDefinitionId: 'form', enabled: true, published: true, versionNo: 2,
          responseCapacity: { limit: 5, historyReconciled: true, cumulativeAcceptedCount: '9007199254740993' } }] });
      case 'survey-campaigns/campaign/targets':
        return of({ items: [{ id: 'target', campaignId: 'campaign', presentationId: 'presentation', versionNo: 3,
          settings: { enabled: true, resultsStopped: false, receptionStopped: false, requiresConfirmation: false },
          effectiveStartsAt: '2026-11-29T00:00:00Z', effectiveEndsAt: '2026-11-29T08:00:00Z',
          responseCapacity: { limit: null, historyReconciled: false, cumulativeAcceptedCount: '107' } }] });
      case 'survey-campaigns/campaign/qr-share':
        return share();
      case 'forms':
        return of({
          items: [{ id: 'form', title: 'Form', versionNo: 1 }],
          createOwners: [{ scopeType: 'project', scopeId: 'project' }],
        });
      case 'forms/form/versions':
        return of({ items: [{ id: 'version', versionNo: 1, state: 'published' }] });
      case 'forms/form/versions/version':
        return of({ fields });
      default:
        return of({ items: [] });
    }
  }
  const read = vi.fn((path: string, _params?: Record<string, string>) => readDefault(path));

  const eventScope = vi.fn();
  const updateEventDetails = vi.fn();
  const publishDraftEvent = vi.fn();

  beforeEach(() => {
    command.mockReset();
    publishDraftEvent.mockReset();
    updateEventDetails.mockReset();
    eventScope.mockReset().mockReturnValue(of({ projectId: 'project' }));
    memberReader.mockClear();
    download.mockReset();
    programPublished = false;
    shareCode = 'a';
    durableEvents$ = new Subject();
    read.mockReset();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'manage/:eventId/evaluation-forms', component: AqManagement, data: { workspace: 'evaluation' } },
          { path: 'manage/:eventId/publication', component: AqManagement, data: { workspace: 'publication' } },
          { path: 'manage/:eventId', component: AqManagement },
        ]),
        { provide: AqApi, useValue: { read, command, download, eventScope, updateEventDetails, publishDraftEvent, projectWorkspaceMembers: memberReader } },
        { provide: RealtimeFacade, useValue: {
          registerCatchUp: (owner: string, callback: RealtimeCatchUpCallback) => {
            if (owner.startsWith('aq-draft')) catchUp = callback;
            if (owner.startsWith('aq-event-scope')) catchUpEventScope = callback;
            if (owner.startsWith('event-lifecycle')) catchUpEventLifecycle = callback;
            return () => {};
          },
          registerProtectedStateClearer: (owner: string, callback: (reason?: ProtectedStateClearReason) => void) => {
            if (owner.startsWith('aq-selected-qr')) clearSelectedQr = callback;
            else if (!owner.startsWith('aq-reception-notice') && !owner.startsWith('event-lifecycle') &&
              !owner.startsWith('aq-project-form-lifecycle')) clearReportCount = callback;
            return () => {};
          },
          registerSubscription: () => () => {},
          authorizationRevision: signal(0),
          isSynchronized: signal(false),
          workspaceEditorPresenceBinding: () => undefined,
          initialSynchronizationSettled: signal(false),
          durableEvents$,
        } },
      ],
    });
  });

  it('refreshes Event forms for the owning Workspace lifecycle hint', async () => {
    read.mockImplementation(readDefault);
    eventScope.mockReturnValue(of({ id: 'event', projectId: 'project', relatedScope: { workspaceId: 'workspace' } }));
    const harness = await RouterTestingHarness.create('/manage/event/evaluation-forms');
    const hint = { eventType: 'Forms.SurveyCatalogueInvalidated.v1', aggregateType: 'Workspace' };
    read.mockClear();
    durableEvents$.next({ ...hint, aggregateId: 'unrelated' });
    expect(read).not.toHaveBeenCalled();
    durableEvents$.next({ ...hint, aggregateId: 'workspace' });
    harness.detectChanges();
    expect(read).toHaveBeenCalledWith('forms', { eventId: 'event' });
  });

  it('keeps the authorized create form mounted and submits during a same-scope catalogue refresh', async () => {
    read.mockImplementation(readDefault);
    eventScope.mockReturnValue(of({ id: 'event', projectId: 'project', relatedScope: { workspaceId: 'workspace' } }));
    command.mockReturnValue(new Subject());
    const harness = await RouterTestingHarness.create('/manage/event/evaluation-forms');
    const root = harness.routeNativeElement!;
    const form = root.querySelector<HTMLSelectElement>('[data-testid="aq-standard-template"]')!.closest('form')!;
    const title = form.querySelector<HTMLInputElement>('input[type="text"]')!;
    title.value = 'Event research';
    title.dispatchEvent(new Event('input'));
    const pending = new Subject<{ items: []; createOwners: [] }>();
    read.mockImplementation(path => path === 'forms' ? pending : readDefault(path));
    durableEvents$.next({ aggregateType: 'Workspace', aggregateId: 'workspace', eventType: 'Forms.SurveyCatalogueInvalidated.v1' });
    harness.detectChanges();
    expect(root.querySelector('[data-testid="aq-standard-template"]')!.closest('form')).toBe(form);
    form.requestSubmit();
    expect(command).toHaveBeenCalledWith('POST', 'forms', {
      owner: { scopeType: 'project', scopeId: 'project' }, purpose: 'survey', title: 'Event research',
    });
    clearSelectedQr('authorization');
    pending.next({ items: [], createOwners: [] });
    harness.detectChanges();
    expect(root.querySelector('[data-testid="aq-standard-template"]')).toBeNull();
  });

  it('creates an Event Survey with the selected authorized Group owner', async () => {
    read.mockImplementation(path => path === 'forms' ? of({
      items: [],
      createOwners: [{ scopeType: 'project', scopeId: 'project' }, { scopeType: 'group', scopeId: 'group' }],
    }) : readDefault(path));
    command.mockReturnValue(of({ id: 'group-survey', versionNo: 1 }));
    eventScope.mockReturnValue(of({ id: 'event', projectId: 'project' }));
    const harness = await RouterTestingHarness.create('/manage/event/evaluation-forms');
    const root = harness.routeNativeElement!;
    const owners = root.querySelector<HTMLSelectElement>('[data-testid="aq-form-create-owner"]')!;
    expect(Array.from(owners.options, option => option.value)).toEqual(['project', 'group']);
    owners.value = 'group';
    owners.dispatchEvent(new Event('change'));
    const form = owners.closest('form')!;
    const title = form.querySelector('input')!;
    title.value = 'Group research';
    title.dispatchEvent(new Event('input'));
    form.requestSubmit();
    expect(command).toHaveBeenCalledWith('POST', 'forms', {
      owner: { scopeType: 'group', scopeId: 'group' }, purpose: 'survey', title: 'Group research',
    });
  });

  it('does not offer Event Survey creation when the catalogue grants no owning scope', async () => {
    read.mockImplementation(path => path === 'forms' ? of({ items: [], createOwners: [] }) : readDefault(path));
    eventScope.mockReturnValue(of({ id: 'event', projectId: 'project' }));
    const harness = await RouterTestingHarness.create('/manage/event/evaluation-forms');
    expect(harness.routeNativeElement!.querySelector('[data-testid="aq-standard-template"]')).toBeNull();
    expect(command).not.toHaveBeenCalled();
  });

  it('keeps a newly created Event Survey selected beyond the first catalogue page', async () => {
    const created = { id: 'created-form', title: 'New Event survey', versionNo: 1 };
    const firstPage = { items: [{ id: 'form', title: 'First page survey', versionNo: 1 }], nextCursor: 'next',
      createOwners: [{ scopeType: 'project', scopeId: 'project' }] };
    read.mockImplementation((path, params) => path === 'forms'
      ? of(params?.['selectedFormId'] === created.id ? { ...firstPage, selectedForm: created } : firstPage)
      : readDefault(path));
    command.mockReturnValue(of({ id: created.id, versionNo: created.versionNo }));
    eventScope.mockReturnValue(of({ id: 'event', projectId: 'project' }));
    const harness = await RouterTestingHarness.create('/manage/event/evaluation-forms');
    const root = harness.routeNativeElement!;
    const create = root.querySelector<HTMLSelectElement>('[data-testid="aq-standard-template"]')!.closest('form')!;
    const title = create.querySelector('input')!;
    title.value = created.title;
    title.dispatchEvent(new Event('input'));
    create.requestSubmit();
    harness.detectChanges();

    expect(read).toHaveBeenCalledWith('forms', { eventId: 'event', selectedFormId: created.id });
    const selection = root.querySelector<HTMLSelectElement>('[data-testid="aq-common-form"]')!;
    expect(selection.value).toBe(created.id);
    expect(Array.from(selection.options, option => option.value)).toEqual(['', 'form', created.id]);

    read.mockImplementation(path => path === 'forms' ? of(firstPage) : readDefault(path));
    root.querySelector<HTMLButtonElement>('[data-testid="aq-refresh-management"]')!.click();
    harness.detectChanges();
    expect(selection.value).toBe('');
    expect(root.querySelector('[data-testid="aq-event-editor"]')).toBeNull();
  });

  it('discovers a Project Survey archive and confirms restoration with its catalogue revision', async () => {
    const restored = { id: 'archived', title: 'Research form', versionNo: 1, lifecycleRevision: 'restored-rev' };
    read.mockImplementation((path, params) => {
      if (path === 'forms' && params?.['state'] === 'archived') {
        return of({ items: [{ id: 'archived', title: 'Research form', lifecycleRevision: 'archived-rev' }] });
      }
      if (path === 'forms' && params?.['selectedFormId'] === restored.id) {
        return of({ items: [{ id: 'form', title: 'First page survey' }], nextCursor: 'next', selectedForm: restored });
      }
      return readDefault(path);
    });
    command.mockReturnValue(of(true));
    TestBed.inject(I18nService).setLocale('en');
    eventScope.mockReturnValue(of({ id: 'event', projectId: 'project', title: 'Presentation Event' }));
    const harness = await RouterTestingHarness.create('/manage/event/evaluation-forms');
    const control = harness.routeNativeElement!.querySelector('app-aq-project-form-lifecycle')!;
    const details = control.querySelector('details')!;
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
    harness.detectChanges();
    expect(read).toHaveBeenCalledWith('forms', { eventId: 'event', state: 'archived' });
    expect(details.textContent).toContain('Research form');
    const restore = Array.from(details.querySelectorAll('button')).find(button => button.textContent?.includes('Restore Survey'))!;
    const dialog = control.querySelector('dialog')!;
    dialog.showModal = () => {
      expect(control.querySelector('#' + dialog.getAttribute('aria-labelledby'))?.textContent)
        .toContain('Restore Survey · Research form');
      expect(control.querySelector('#' + dialog.getAttribute('aria-describedby'))?.textContent)
        .toContain('Its campaigns will stay closed.');
      dialog.open = true;
    };
    dialog.close = () => { dialog.open = false; };
    restore.click();
    harness.detectChanges();
    expect(command).not.toHaveBeenCalled();
    const [cancel, confirm] = dialog.querySelectorAll('button');
    expect(dialog.open).toBe(true);
    expect(document.activeElement).toBe(cancel);
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    harness.detectChanges();
    expect(dialog.open).toBe(false);
    expect(document.activeElement).toBe(restore);
    expect(command).not.toHaveBeenCalled();
    restore.click();
    harness.detectChanges();
    confirm.click();
    harness.detectChanges();
    expect(command).toHaveBeenCalledWith('PATCH', 'events/event/forms/archived/lifecycle', {
      state: 'active', expectedRevision: 'archived-rev',
    });
    expect(read).toHaveBeenCalledWith('forms', { eventId: 'event', selectedFormId: restored.id });
    expect(harness.routeNativeElement!.querySelector<HTMLSelectElement>('[data-testid="aq-common-form"]')?.value)
      .toBe(restored.id);
  });

  it('keeps a restore review open across unrelated catalogue updates and returns focus when its revision changes', async () => {
    const row = { id: 'archived', title: 'Research form', lifecycleRevision: 'old-revision' };
    let archived = [row];
    let pendingArchive: Subject<{ items: typeof row[] }> | undefined;
    read.mockImplementation((path, params) => path === 'forms' && params?.['state'] === 'archived'
      ? pendingArchive ?? of({ items: archived }) : readDefault(path));
    TestBed.inject(I18nService).setLocale('en');
    eventScope.mockReturnValue(of({ id: 'event', projectId: 'project', relatedScope: { workspaceId: 'workspace' } }));
    const harness = await RouterTestingHarness.create('/manage/event/evaluation-forms');
    const control = harness.routeNativeElement!.querySelector('app-aq-project-form-lifecycle')!;
    const details = control.querySelector('details')!;
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
    harness.detectChanges();
    const dialog = control.querySelector('dialog')!;
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = () => { dialog.open = false; };
    details.querySelector<HTMLButtonElement>('[aria-haspopup=dialog]')!.click();
    harness.detectChanges();
    expect(dialog.open).toBe(true);

    const confirm = dialog.querySelectorAll('button')[1];
    confirm.focus();
    archived = [row, { ...row, id: 'unrelated', title: 'Unrelated archive' }];
    durableEvents$.next({ aggregateType: 'Workspace', aggregateId: 'workspace', eventType: 'Forms.SurveyCatalogueInvalidated.v1' });
    harness.detectChanges();
    expect(dialog.open).toBe(true);
    expect(document.activeElement).toBe(confirm);
    expect(command).not.toHaveBeenCalled();

    const staleArchive = new Subject<{ items: typeof row[] }>();
    pendingArchive = staleArchive;
    durableEvents$.next({ aggregateType: 'Workspace', aggregateId: 'workspace', eventType: 'Forms.SurveyCatalogueInvalidated.v1' });
    harness.detectChanges();
    expect(dialog.open).toBe(true);

    pendingArchive = undefined;
    archived = [{ ...row, lifecycleRevision: 'new-revision' }];
    durableEvents$.next({ aggregateType: 'Workspace', aggregateId: 'workspace', eventType: 'Forms.SurveyCatalogueInvalidated.v1' });
    harness.detectChanges();
    expect(dialog.open).toBe(false);
    expect(document.activeElement).toBe(details.querySelector('summary'));
    expect(control.querySelector('[role=status]')?.textContent).toContain('The Survey catalogue changed.');
    expect(details.textContent).toContain('Research form');

    staleArchive.next({ items: [{ ...row, title: 'Obsolete catalogue title' }] });
    staleArchive.complete();
    harness.detectChanges();
    expect(dialog.open).toBe(false);
    expect(details.textContent).toContain('Research form');
    expect(details.textContent).not.toContain('Obsolete catalogue title');
    expect(command).not.toHaveBeenCalled();
  });

  it.each([503, 404])('handles an archived Survey catalogue pagination error %s', async status => {
    const request = new Subject<{ items: Array<{ id: string; title: string }>; nextCursor?: string }>();
    const next = vi.fn().mockReturnValueOnce(request)
      .mockReturnValueOnce(of({ items: [{ id: 'archived', title: 'Archived research' }, { id: 'later', title: 'Later archive' }] }));
    read.mockImplementation((path, params) => {
      if (path !== 'forms' || params?.['state'] !== 'archived') return readDefault(path);
      if (params['cursor']) return next(params['cursor']);
      return of({ items: [{ id: 'archived', title: 'Archived research' }], nextCursor: 'next' });
    });
    TestBed.inject(I18nService).setLocale('en');
    eventScope.mockReturnValue(of({ id: 'event', projectId: 'project', title: 'Presentation Event' }));
    const harness = await RouterTestingHarness.create('/manage/event/evaluation-forms');
    const details = harness.routeNativeElement!.querySelector<HTMLDetailsElement>('app-aq-project-form-lifecycle details')!;
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
    harness.detectChanges();

    const more = Array.from(details.querySelectorAll('button')).find(button => button.textContent?.trim() === 'Load more')!;
    more.focus();
    more.click();
    harness.detectChanges();
    expect(more.getAttribute('aria-disabled')).toBe('true');
    more.click();
    expect(next).toHaveBeenCalledTimes(1);
    request.error(new HttpErrorResponse({ status }));
    harness.detectChanges();
    expect(details.querySelector('[role=alert]')?.textContent).toContain('Could not load archived Surveys.');
    if (status === 404) {
      expect(details.textContent).not.toContain('Archived research');
      return;
    }
    expect(details.textContent).toContain('Archived research');
    expect(document.activeElement).toBe(more);
    expect(more.textContent?.trim()).toBe('Retry');
    more.click();
    harness.detectChanges();
    expect(next.mock.calls).toEqual([['next'], ['next']]);
    expect(details.querySelectorAll('li')).toHaveLength(2);
    expect(details.textContent).toContain('Later archive');
    expect(details.querySelector('[role=alert]')).toBeNull();
  });

  it('loads and pages archived Event history only after opening it', async () => {
    const recordedAtUtc = '2026-12-01T12:00:00Z';
    read.mockImplementation((path, params) => {
      if (path === 'events/event/lifecycle') return of({ title: 'Historical event', state: 'archived', revision: 'a' });
      if (path === 'events/event/management-history') {
        return params?.['cursor']
          ? of({ items: [
            { id: '1', kind: 'qr-generated', recordedAtUtc, targetRef: 'campaign-id' },
            { id: '3', kind: 'feedback-access-revoked', recordedAtUtc, targetRef: 'presentation-id' },
            { id: '4', kind: 'feedback-export-delivery-authorized', recordedAtUtc, targetRef: 'presentation-id' },
          ] })
          : of({ items: [{ id: '2', kind: 'archived', recordedAtUtc, actorRef: 'operator-id' }], nextCursor: 'older' });
      }
      return readDefault(path);
    });
    TestBed.inject(I18nService).setLocale('en');
    const harness = await RouterTestingHarness.create('/manage/event');
    const details = harness.routeNativeElement!.querySelector<HTMLDetailsElement>('app-aq-event-lifecycle details')!;
    expect(read).not.toHaveBeenCalledWith('events/event/management-history', expect.anything());
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
    harness.detectChanges();
    expect(details.textContent).toContain('Event archived');
    expect(details.textContent).toContain('operator-id');
    details.querySelector('button')!.click();
    harness.detectChanges();
    expect(read).toHaveBeenCalledWith('events/event/management-history', { cursor: 'older' });
    expect(details.textContent).toContain('QR code generated');
    expect(details.textContent).toContain('campaign-id');
    expect(details.textContent).toContain('Feedback access revoked');
    expect(details.textContent).toContain('presentation-id');
    expect(details.textContent).toContain('Feedback export delivery authorized');
    expect(details.querySelectorAll('li')).toHaveLength(4);
  });

  it.each([503, 403])('handles an Event history pagination error %s', async status => {
    const recordedAtUtc = '2026-12-01T12:00:00Z';
    const first = { id: 'first', kind: 'archived', recordedAtUtc };
    const next = vi.fn().mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status })))
      .mockReturnValueOnce(of({ items: [first, { id: 'older', kind: 'qr-generated', recordedAtUtc }], nextCursor: 'next' }));
    read.mockImplementation((path, params) => {
      if (path === 'events/event/lifecycle') return of({ title: 'Archived event', state: 'archived', revision: 'a' });
      if (path === 'events/event/management-history') {
        return params?.['cursor'] ? next(params['cursor']) : of({ items: [first], nextCursor: 'next' });
      }
      return readDefault(path);
    });
    TestBed.inject(I18nService).setLocale('en');
    const harness = await RouterTestingHarness.create('/manage/event');
    const details = harness.routeNativeElement!.querySelector<HTMLDetailsElement>('app-aq-event-lifecycle details')!;
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
    harness.detectChanges();

    const more = details.querySelector('button')!;
    more.focus();
    more.click();
    harness.detectChanges();
    expect(details.querySelector('[role=alert]')).not.toBeNull();
    if (status === 403) {
      expect(details.querySelectorAll('li')).toHaveLength(0);
      return;
    }
    expect(details.querySelectorAll('li')).toHaveLength(1);
    expect(document.activeElement).toBe(more);
    more.click();
    harness.detectChanges();
    expect(next.mock.calls).toEqual([['next'], ['next']]);
    expect(details.querySelectorAll('li')).toHaveLength(2);
    expect(details.querySelector('button')).toBeNull();
    expect(document.activeElement).toBe(details.querySelector('summary'));
    expect(details.querySelector('[role=alert]')).toBeNull();
  });

  it('does not recapture focus if the user leaves the Event history pager while loading', async () => {
    const page = new Subject();
    read.mockImplementation((path, params) => {
      if (path === 'events/event/lifecycle') return of({ title: 'Archived event', state: 'archived', revision: 'a' });
      if (path === 'events/event/management-history') {
        return params?.['cursor'] ? page : of({ items: [], nextCursor: 'next' });
      }
      return readDefault(path);
    });
    const harness = await RouterTestingHarness.create('/manage/event');
    const lifecycle = harness.routeNativeElement!.querySelector('app-aq-event-lifecycle')!;
    const details = lifecycle.querySelector('details')!;
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
    harness.detectChanges();

    const more = details.querySelector('button')!;
    more.focus();
    more.click();
    harness.detectChanges();
    const restore = lifecycle.querySelector('button')!;
    restore.focus();
    page.next({ items: [] });
    harness.detectChanges();
    expect(details.querySelector('button')).toBeNull();
    expect(document.activeElement).toBe(restore);
  });

  it('opens the Event archive review during catch-up and waits for the current revision before confirming', async () => {
    const event = { title: 'Event', state: 'published', revision: 'reviewed', workspaceId: '' };
    const refreshed = new Subject<typeof event>();
    read.mockImplementation(path => path === 'events/event/lifecycle' ? of(event) : readDefault(path));
    TestBed.inject(I18nService).setLocale('en');
    const harness = await RouterTestingHarness.create('/manage/event');
    const control = harness.routeNativeElement!.querySelector('app-aq-event-lifecycle')!;
    const archive = control.querySelector('button')!;
    archive.focus();

    read.mockImplementation(path => path === 'events/event/lifecycle' ? refreshed : readDefault(path));
    await catchUpEventLifecycle({ deniedOwners: new Set() });
    harness.detectChanges();
    archive.click();
    harness.detectChanges();

    expect(document.activeElement).toBe(archive);
    expect(control.textContent).toContain('Public links will be revoked and reception will close.');
    expect(archive.getAttribute('aria-disabled')).toBe('true');
    archive.click();
    expect(command).not.toHaveBeenCalled();

    refreshed.next({ ...event });
    harness.detectChanges();
    expect(archive.hasAttribute('aria-disabled')).toBe(false);
    expect(archive.getAttribute('aria-describedby')).toBe('aq-event-lifecycle-confirmation');
    command.mockReturnValue(new Subject<boolean>());
    archive.click();
    expect(command).toHaveBeenCalledExactlyOnceWith('PATCH', 'events/event/lifecycle', {
      state: 'archived', expectedRevision: 'reviewed',
    });
  });

  it.each([false, true])('rechecks a pending Event archive review after catch-up (new revision: %s)', async changedRevision => {
    const initial = { title: 'Event', state: 'published', revision: 'reviewed', workspaceId: '' };
    const refreshed = new Subject<typeof initial>();
    read.mockImplementation(path => path === 'events/event/lifecycle' ? of(initial) : readDefault(path));
    TestBed.inject(I18nService).setLocale('en');
    const harness = await RouterTestingHarness.create('/manage/event');
    const control = harness.routeNativeElement!.querySelector('app-aq-event-lifecycle')!;
    const action = control.querySelector('button')!;
    action.focus();
    action.click();
    harness.detectChanges();
    expect(action.hasAttribute('aria-describedby')).toBe(true);

    read.mockImplementation(path => path === 'events/event/lifecycle' ? refreshed : readDefault(path));
    await catchUpEventLifecycle({ deniedOwners: new Set() });
    harness.detectChanges();
    expect(control.querySelector('button')).toBe(action);
    expect(action.getAttribute('aria-disabled')).toBe('true');
    action.click();
    expect(command).not.toHaveBeenCalled();

    refreshed.next({ ...initial, revision: changedRevision ? 'replacement' : initial.revision });
    harness.detectChanges();
    expect(action.hasAttribute('aria-describedby')).toBe(!changedRevision);
    expect(document.activeElement).toBe(action);
    const write = new Subject<boolean>();
    command.mockReturnValue(write);
    action.click();
    if (changedRevision) {
      expect(command).not.toHaveBeenCalled();
    } else {
      expect(command).toHaveBeenCalledWith('PATCH', 'events/event/lifecycle', {
        state: 'archived', expectedRevision: 'reviewed',
      });
      read.mockClear();
      await catchUpEventLifecycle({ deniedOwners: new Set() });
      harness.detectChanges();
      expect(read).not.toHaveBeenCalled();
      write.next(true);
      harness.detectChanges();
      expect(control.textContent).toContain('Event archived.');
    }
  });

  it('reviews the exact Event revision and restores an archived Event as draft', async () => {
    let state = { title: 'Historical event', state: 'archived', revision: 'reviewed-archive' };
    read.mockImplementation(path => path === 'events/event/lifecycle' ? of(state) : readDefault(path));
    command.mockImplementation(() => {
      state = { ...state, state: 'draft', revision: 'new-draft' };
      return of(true);
    });
    TestBed.inject(I18nService).setLocale('en');
    const harness = await RouterTestingHarness.create('/manage/event');
    const controls = harness.routeNativeElement!.querySelector('app-aq-event-lifecycle')!;
    controls.querySelector('button')!.click();
    harness.detectChanges();
    expect(command).not.toHaveBeenCalled();
    expect(controls.textContent).toContain('Reception will stay closed.');
    controls.querySelector('button')!.click();
    harness.detectChanges();
    expect(command).toHaveBeenCalledWith('PATCH', 'events/event/lifecycle', {
      state: 'draft', expectedRevision: 'reviewed-archive',
    });
    expect(controls.textContent).toContain('Event restored as a draft.');
    expect(controls.textContent).toContain('Archive Event');
  });

  it.each([
    ['', '/aq/manage/event'],
    ['/evaluation-forms', '/aq/manage/event/evaluation-forms'],
    ['/publication', '/aq/manage/event/publication'],
  ])('marks the current Event workspace at route suffix %s', async (route, path) => {
    read.mockImplementation(readDefault);
    eventScope.mockReturnValue(of({ id: 'event', projectId: 'project', title: 'Sample' }));
    const harness = await RouterTestingHarness.create('/manage/event' + route);
    const navigation = harness.routeNativeElement!.querySelector('.aq-event-workspace-nav')!;
    const current = navigation.querySelectorAll('a[aria-current="page"]');
    expect(current).toHaveLength(1);
    expect(current[0].getAttribute('href')).toBe(path);
    expect(navigation.querySelector('a[href="/aq/manage/event/schedule"]')).not.toBeNull();
  });

  it('opens Evaluation forms with authoring and assignment while keeping publication actions separate', async () => {
    read.mockImplementation(readDefault);
    eventScope.mockReturnValue(of({ id: 'event', projectId: 'project', title: 'Sample' }));
    const harness = await RouterTestingHarness.create('/manage/event/evaluation-forms');
    const root = harness.routeNativeElement!;
    expect(root.querySelector('#aq-management-questions')).not.toBeNull();
    expect(root.querySelector('#aq-management-distribution')).not.toBeNull();
    expect(root.querySelector('#aq-management-program')).toBeNull();
    expect(root.querySelector('#aq-management-presentations')).toBeNull();
    expect(read).toHaveBeenCalledWith('forms', { eventId: 'event' });
    expect(read.mock.calls.some(([path]) => path.endsWith('/approval-queue'))).toBe(false);
  });

  it('opens Publication and QR without loading question libraries or invitation approvals', async () => {
    read.mockImplementation(readDefault);
    eventScope.mockReturnValue(of({ id: 'event', projectId: 'project', title: 'Sample' }));
    const harness = await RouterTestingHarness.create('/manage/event/publication');
    const root = harness.routeNativeElement!;
    expect(root.querySelector('#aq-management-program')).not.toBeNull();
    expect(root.querySelector('#aq-management-distribution')).not.toBeNull();
    expect(root.querySelector('#aq-management-questions')).toBeNull();
    expect(root.querySelector('#aq-management-invitations')).toBeNull();
    expect(read.mock.calls.some(([path]) => path === 'forms' || path.endsWith('/approval-queue'))).toBe(false);
    clearSelectedQr?.('session');
    harness.detectChanges();
    expect(root.querySelector('#aq-management-program')).toBeNull();
  });


  it.each([
    ['evaluation-forms', 'New form name', '新しいフォーム名'],
    ['publication', 'Check publication readiness', '公開前の確認を実行'],
  ])('updates focused %s controls when the locale changes', async (route, english, japanese) => {
    read.mockImplementation(readDefault);
    eventScope.mockReturnValue(of({ id: 'event', projectId: 'project', title: 'Sample' }));
    const i18n = TestBed.inject(I18nService);
    i18n.setLocale('en');
    try {
      const harness = await RouterTestingHarness.create('/manage/event/' + route);
      const root = harness.routeNativeElement!;
      expect(root.querySelector('.aq-management')?.getAttribute('lang')).toBe('en');
      expect(root.textContent).toContain(english);
      expect(root.textContent).not.toContain(japanese);
      i18n.setLocale('ja');
      harness.detectChanges();
      expect(root.querySelector('.aq-management')?.getAttribute('lang')).toBe('ja');
      expect(root.textContent).toContain(japanese);
    } finally {
      i18n.setLocale('ja');
    }
  });

  function select(harness: RouterTestingHarness, testId: string, value: string): void {
    const control = harness.routeNativeElement!.querySelector<HTMLSelectElement>(`[data-testid="${testId}"]`)!;
    control.value = value;
    control.dispatchEvent(new Event('change'));
    harness.detectChanges();
  }

  function presentationGrid(harness: RouterTestingHarness): AppDataGridComponent<{
    id: string; versionNo: number; presentation: { id: string; title: string; venue?: string | null };
  }> {
    return harness.fixture.debugElement.query(By.directive(AppDataGridComponent)).componentInstance;
  }

  function more(harness: RouterTestingHarness, list: string): HTMLButtonElement | null {
    return harness.routeNativeElement!.querySelector(`[data-testid="aq-more-${list}"]`);
  }

  async function openReconnectDraft() {
    const path = 'forms/form/question-draft';
    read.mockImplementation(request => request === path
      ? of({ revision: 4, questions: [{ field: fields[0], versionNo: 4 }] }) : readDefault(request));
    const harness = await RouterTestingHarness.create('/manage/event');
    select(harness, 'aq-common-form', 'form');
    const root = harness.routeNativeElement!;
    root.querySelector<HTMLButtonElement>('[data-testid=aq-load-question-draft]')!.click();
    harness.detectChanges();
    const question = () => root.querySelector<HTMLInputElement>('[data-testid=aq-question-duplicate]')!
      .closest('li')!.querySelector<HTMLInputElement>('label input')!;
    return { harness, path, root, question };
  }

  it('reloads an opened clean draft on realtime catch-up and continues using the current revision', async () => {
    const { harness, path, root, question } = await openReconnectDraft();
    read.mockImplementation(request => request === path
      ? of({ revision: 5, questions: [{ field: { ...fields[0], label: 'Refreshed question' }, versionNo: 5 }] }) : readDefault(request));
    await catchUp({ deniedOwners: new Set() });
    harness.detectChanges();
    expect(read).toHaveBeenLastCalledWith(path);
    expect(question().value).toBe('Refreshed question');
    command.mockReturnValueOnce(of({ id: 'next-version' }));
    root.querySelector<HTMLButtonElement>('[data-testid=aq-publish-common]')!.click();
    expect(command).toHaveBeenCalledExactlyOnceWith('POST', 'forms/form/versions', {
      expectedVersionNo: 1, expectedDraftRevision: 5, action: 'publish',
    });
  });

  it('preserves an unsaved edit and blocks publication when the draft advanced on reconnect', async () => {
    const { harness, path, root, question } = await openReconnectDraft();
    const response = new Subject<unknown>();
    read.mockImplementation(request => request === path ? response : readDefault(request));
    const pending = catchUp({ deniedOwners: new Set() });
    question().value = 'Local unsaved edit';
    question().dispatchEvent(new Event('input'));
    response.next({ revision: 5, questions: [{ field: { ...fields[0], label: 'Remote edit' }, versionNo: 5 }] });
    response.complete();
    await pending;
    harness.detectChanges();
    expect(question().value).toBe('Local unsaved edit');
    expect(root.querySelector('[role=alert]')?.textContent).toContain('別の編集');
    expect(root.querySelector<HTMLButtonElement>('[data-testid=aq-publish-common]')?.disabled).toBe(true);
    expect(command).not.toHaveBeenCalled();
  });

  it.each([401, 403, 404])('clears the protected question editor when reconnect reads return %s', async status => {
    const { harness, path, root } = await openReconnectDraft();
    read.mockImplementation(request => request === path
      ? throwError(() => new HttpErrorResponse({ status })) : readDefault(request));
    await catchUp({ deniedOwners: new Set() });
    harness.detectChanges();
    expect(root.querySelector('[data-testid=aq-question-duplicate]')).toBeNull();
    expect(root.querySelector('[data-testid=aq-publish-common]')).toBeNull();
    expect(root.querySelector('[role=alert]')).not.toBeNull();
    expect(command).not.toHaveBeenCalled();
  });

  it('ignores a reconnect response after the operator leaves that draft', async () => {
    const { harness, path, root } = await openReconnectDraft();
    const response = new Subject<unknown>();
    read.mockImplementation(request => request === path ? response : readDefault(request));
    const pending = catchUp({ deniedOwners: new Set() });
    select(harness, 'aq-common-form', '');
    response.next({ revision: 5, questions: [{ field: { ...fields[0], label: 'Old-scope question' }, versionNo: 5 }] });
    response.complete();
    await pending;
    harness.detectChanges();
    expect(root.querySelector('[data-testid=aq-question-duplicate]')).toBeNull();
    expect(root.querySelector('[data-testid=aq-common-form]')).not.toBeNull();
    expect(command).not.toHaveBeenCalled();
  });

  it('publishes a current draft Event only after the operator confirms', async () => {
    eventScope.mockReturnValue(of({ id: 'event', projectId: 'project', status: 'Draft' }));
    publishDraftEvent.mockImplementation(() => {
      eventScope.mockReturnValue(of({ id: 'event', projectId: 'project', status: 'Published' }));
      return of(undefined);
    });
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    const review = () => root.querySelector<HTMLButtonElement>('[data-testid="aq-review-event-publication"]');

    expect(publishDraftEvent).not.toHaveBeenCalled();
    review()!.click();
    harness.detectChanges();
    expect(publishDraftEvent).not.toHaveBeenCalled();
    root.querySelector<HTMLButtonElement>('[data-testid="aq-confirm-event-publication"]')!.click();
    harness.detectChanges();

    expect(publishDraftEvent).toHaveBeenCalledExactlyOnceWith('event', 'project');
    expect(root.textContent).toContain('イベントを公開しました。');
    expect(review()).toBeNull();
  });

  it('submits only changed Event details and reloads the saved event', async () => {
    const event = {
      id: 'event', projectId: 'project', status: 'Draft', canManage: true, title: 'Original Event',
      description: 'Original description', location: 'Hall',
      startsAt: '2026-12-13T09:00:00Z', endsAt: '2026-12-13T10:00:00Z',
    };
    const endsAt = '2026-12-13T11:30:00.000Z';
    eventScope.mockReturnValueOnce(of(event)).mockReturnValue(of({ ...event, title: 'Updated Event', description: null, endsAt }));
    updateEventDetails.mockReturnValue(of({ id: 'event' }));
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    const editor = () => root.querySelector('app-aq-event-details-editor')!;
    editor().querySelector('button')!.click();
    harness.detectChanges();

    editor().querySelector<HTMLInputElement>('input')!.value = ' Updated Event ';
    editor().querySelector<HTMLTextAreaElement>('textarea')!.value = '';
    editor().querySelectorAll<HTMLInputElement>('input[type=datetime-local]')[1].value = '2026-12-13T11:30';
    editor().querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    harness.detectChanges();

    expect(updateEventDetails).toHaveBeenCalledExactlyOnceWith('event', { title: 'Updated Event', description: '', endsAt });
    expect(eventScope).toHaveBeenCalledTimes(2);
    expect(editor().querySelector('form')).toBeNull();
  });

  it('restores authorized Event publication after realtime catch-up without a page reload', async () => {
    const draft = { id: 'event', projectId: 'project', status: 'Draft' };
    eventScope.mockReturnValue(of(draft));
    const harness = await RouterTestingHarness.create('/manage/event');
    const review = () => harness.routeNativeElement!.querySelector('[data-testid="aq-review-event-publication"]');
    expect(review()).not.toBeNull();

    const stale = new Subject<typeof draft>();
    eventScope.mockReturnValueOnce(stale);
    clearSelectedQr('authorization');
    harness.detectChanges();
    expect(review()).toBeNull();
    const catchUpContext = { deniedOwners: new Set<string>() };
    const pending = catchUpEventScope(catchUpContext);
    clearSelectedQr('authorization');
    stale.next(draft);
    await pending;
    harness.detectChanges();
    expect(review()).toBeNull();

    await catchUpEventScope(catchUpContext);
    harness.detectChanges();
    expect(review()).not.toBeNull();
    expect(publishDraftEvent).not.toHaveBeenCalled();
  });

  it('opens the independent saved draft from the selected standard template version', async () => {
    const draft = { ...fields[0], fieldKey: 'instantiated-question', label: 'Template draft question' };
    read.mockImplementation(path => path === 'forms/instantiated/question-draft'
      ? of({ revision: 1, questions: [{ field: draft, versionNo: 1 }] }) : readDefault(path));
    command.mockReturnValue(of({ id: 'instantiated', state: 'draft', versionNo: 1 }));
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    const picker = root.querySelector<HTMLSelectElement>('[data-testid="aq-standard-template"]')!;
    expect(picker.querySelector('optgroup')?.label).toBe('標準テンプレート');
    select(harness, 'aq-standard-template', 'presentation-feedback-v1');
    const form = picker.closest('form')!;
    const title = form.querySelector('input')!;
    title.value = ' Independent survey ';
    title.dispatchEvent(new Event('input'));
    const description = form.querySelector('textarea')!;
    description.value = 'Synthetic common form instructions';
    description.dispatchEvent(new Event('input'));
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    harness.detectChanges();

    expect(command).toHaveBeenCalledExactlyOnceWith('POST', 'forms', {
      owner: { scopeType: 'project', scopeId: 'project' }, purpose: 'survey', title: 'Independent survey',
      standardTemplateVersion: 'presentation-feedback-v1', description: 'Synthetic common form instructions',
    });
    expect(root.querySelector<HTMLSelectElement>('[data-testid="aq-common-form"]')?.value).toBe('instantiated');
    expect(read.mock.calls.some(([path]) => path === 'forms/instantiated/question-draft')).toBe(true);
  });

  it('creates an Event draft from a previewed library version and reuses the intent after a failed request', async () => {
    eventScope.mockReturnValue(of({ projectId: 'project', relatedScope: { workspaceId: 'workspace' } }));
    read.mockImplementation(path => {
      switch (path) {
        case 'survey-templates': return of({ items: [
          { id: 'personal', title: 'My survey', scope: 'personal' },
          { id: 'workspace', title: 'Team survey', scope: 'workspace' },
          { id: 'tenant', title: 'Organization survey', scope: 'tenant' },
        ] });
        case 'survey-templates/tenant/versions': return of({ items: [
          { id: 'version2', title: 'Organization survey', versionNo: 2 },
        ] });
        case 'survey-templates/tenant/versions/version2':
          return of({ id: 'version2', title: 'Organization survey', versionNo: 2, fields });
        default: return readDefault(path);
      }
    });
    command.mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 503 })))
      .mockReturnValueOnce(of({ id: 'instantiated', state: 'draft', versionNo: 1 }));
    const harness = await RouterTestingHarness.create('/manage/event');
    select(harness, 'aq-standard-template', 'library');
    const picker = harness.routeNativeElement!.querySelector('app-aq-event-template-picker')!;
    const form = picker.closest('form')!;
    const title = form.querySelector('input')!;
    title.value = 'Organization feedback';
    title.dispatchEvent(new Event('input'));
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(submit.disabled).toBe(true);
    expect(read).toHaveBeenCalledWith('survey-templates', { scopeType: 'all', scopeId: 'workspace' });
    expect([...picker.querySelectorAll('select')[1].options].slice(1).map(option => option.textContent)).toEqual([
      'My survey · 個人', 'Team survey · ワークスペース', 'Organization survey · テナント',
    ]);
    const pick = (index: number, value: string) => {
      const field = picker.querySelectorAll('select')[index];
      field.value = value;
      field.dispatchEvent(new Event('change'));
      harness.detectChanges();
    };
    pick(1, 'tenant');
    expect(submit.disabled).toBe(true);
    pick(2, 'version2');
    expect(picker.querySelector('details li')?.textContent).toBe('First');
    expect(submit.disabled).toBe(false);
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    harness.detectChanges();
    expect(command).toHaveBeenCalledExactlyOnceWith('POST', 'forms', {
      owner: { scopeType: 'project', scopeId: 'project' }, purpose: 'survey', title: 'Organization feedback',
      template: { templateId: 'tenant', templateVersionId: 'version2', intentId: expect.any(String) },
    });
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    harness.detectChanges();
    expect(command.mock.calls[1]).toEqual(command.mock.calls[0]);
    expect(harness.routeNativeElement!.querySelector<HTMLSelectElement>('[data-testid="aq-common-form"]')?.value)
      .toBe('instantiated');
  });

  it('duplicates only the loaded published common version into a named draft in the current project', async () => {
    const copied = { ...fields[0], fieldKey: 'copied-question', label: 'Copied draft question' };
    read.mockImplementation(path => path === 'forms/copied/question-draft'
      ? of({ revision: 1, questions: [{ field: copied, versionNo: 1 }] }) : readDefault(path));
    command.mockReturnValue(of({ id: 'copied', state: 'draft', versionNo: 1 }));
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    const open = () => root.querySelector<HTMLButtonElement>('[data-testid="aq-open-duplicate-form"]');
    const confirmation = () => root.querySelector<HTMLFormElement>('[data-testid="aq-duplicate-form"]');

    select(harness, 'aq-common-form', 'form');
    expect(open()).toBeNull();
    select(harness, 'aq-form-version', 'version');
    open()!.click();
    harness.detectChanges();
    expect(confirmation()?.textContent).toContain('複製先はこのイベントのプロジェクトです');
    expect(confirmation()?.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
    confirmation()?.querySelector<HTMLButtonElement>('button[type="button"]')?.click();
    harness.detectChanges();
    expect(confirmation()).toBeNull();
    expect(command).not.toHaveBeenCalled();

    open()!.click();
    harness.detectChanges();
    const title = confirmation()!.querySelector('input')!;
    title.value = '  Independent draft  ';
    title.dispatchEvent(new Event('input'));
    confirmation()!.dispatchEvent(new Event('submit', { cancelable: true }));
    harness.detectChanges();
    expect(command).toHaveBeenCalledExactlyOnceWith('POST', 'forms', {
      owner: { scopeType: 'project', scopeId: 'project' }, purpose: 'survey', title: 'Independent draft',
      copyFrom: { formId: 'form', versionId: 'version' },
    });
    expect(root.querySelector<HTMLSelectElement>('[data-testid="aq-common-form"]')?.value).toBe('copied');
    expect(root.querySelector('option[value="copied"]')?.textContent).toBe('Independent draft');
    expect(read).toHaveBeenCalledWith('forms/copied/question-draft');
    expect([...root.querySelectorAll('input')].map(input => input.value)).toContain('Copied draft question');
    expect(confirmation()).toBeNull();
  });

  it('opens history on demand and pages an unpublished program through its authorized route', async () => {
    const path = 'events/event/program-code/qr-history';
    read.mockImplementation((route, params) => route === path
      ? params?.['cursor']
        ? of({ items: [{ generatedAtUtc: '2026-11-29T00:00:00Z', format: 'svg', outcome: 'generated' }] })
        : of({ items: [{ generatedAtUtc: '2026-11-28T00:00:00Z', format: 'png', outcome: 'generated' }], nextCursor: 'second-page' })
      : readDefault(route));
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement as HTMLElement;
    const history = root.querySelector('app-aq-qr-history')!;
    const button = (text: string) => Array.from(history.querySelectorAll('button')).find(item => item.textContent?.trim() === text)!;
    expect(read.mock.calls.some(([route]) => route === path)).toBe(false);
    button('発表一覧のQR作成履歴').click();
    harness.detectChanges();
    expect(read).toHaveBeenCalledWith(path, {});
    expect(history.textContent).toContain('PNG');
    button('次のページ').click();
    harness.detectChanges();
    expect(read).toHaveBeenCalledWith(path, { cursor: 'second-page' });
    expect(history.textContent).toContain('SVG');
    expect(history.textContent).not.toContain('PNG');
  });

  it('switches QR history language without changing the selected page or request', async () => {
    const path = 'survey-campaigns/campaign/qr-history';
    const generatedAtUtc = '2026-11-29T00:00:00Z';
    read.mockImplementation((route, params) => route === path
      ? params?.['cursor']
        ? of({ items: [{ generatedAtUtc, format: 'url', outcome: 'browser-reported-copy', actorRef: 'operator-ref' }] })
        : of({ items: [], nextCursor: 'second-page' })
      : readDefault(route));
    const i18n = TestBed.inject(I18nService);
    const original = i18n.locale();
    try {
      i18n.setLocale('ja');
      const harness = await RouterTestingHarness.create('/manage/event');
      select(harness, 'aq-campaign', 'campaign');
      select(harness, 'aq-target', 'target');
      const history = harness.routeNativeElement!.querySelector('app-aq-qr-history[kind="target"]')!;
      history.querySelector('button')!.click();
      harness.detectChanges();
      history.querySelectorAll('button')[1].click();
      harness.detectChanges();
      expect(history.textContent).toContain('ブラウザーがコピーを報告');
      const historyRequests = read.mock.calls.filter(([route]) => route === path).length;

      i18n.setLocale('en');
      harness.detectChanges();
      expect(history.getAttribute('lang')).toBe('en');
      expect(history.textContent).toContain('Presentation QR and link history');
      expect(history.textContent).toContain('Copy reported by browser');
      expect(history.textContent).toContain('Operator operator-ref');
      expect(history.textContent).toContain('First page');
      const timestamp = history.querySelector('time')!;
      expect(timestamp.dateTime).toBe(generatedAtUtc);
      expect(timestamp.textContent).toBe(i18n.formatDateTime(generatedAtUtc, {
        dateStyle: 'medium', timeStyle: 'medium',
      }));
      expect(read.mock.calls.filter(([route]) => route === path)).toHaveLength(historyRequests);
      expect(read).toHaveBeenCalledWith(path, { targetId: 'target', cursor: 'second-page' });
    } finally {
      i18n.setLocale(original);
    }
  });

  it('starts at the first page on a target change and ignores the previous target response', () => {
    const path = 'survey-campaigns/campaign/qr-history';
    const stale = new Subject();
    const active = new Subject();
    const generated = (format: string) => ({ generatedAtUtc: '2026-11-29T00:00:00Z', format, outcome: 'generated' });
    const readHistory = vi.fn()
      .mockReturnValueOnce(of({ items: [generated('png')], nextCursor: 'target-page' }))
      .mockReturnValueOnce(stale)
      .mockReturnValueOnce(active);
    TestBed.overrideProvider(AqApi, { useValue: { read: readHistory } });
    const fixture = TestBed.createComponent(AqQrHistory);
    fixture.componentRef.setInput('path', path);
    fixture.componentRef.setInput('kind', 'target');
    fixture.componentRef.setInput('targetId', 'target');
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    root.querySelector('button')!.click();
    fixture.detectChanges();
    root.querySelectorAll('button')[1].click();
    fixture.detectChanges();
    expect(readHistory).toHaveBeenLastCalledWith(path, { targetId: 'target', cursor: 'target-page' });

    fixture.componentRef.setInput('targetId', 'other-target');
    fixture.detectChanges();
    expect(readHistory).toHaveBeenLastCalledWith(path, { targetId: 'other-target' });
    stale.next({ items: [generated('svg')] });
    fixture.detectChanges();
    expect(root.querySelector('[role="status"]')).not.toBeNull();
    expect(root.textContent).not.toContain('SVG');
    active.next({ items: [{ ...generated('pdf'), actorRef: 'operator-ref' }] });
    fixture.detectChanges();
    expect(root.textContent).toContain('PDF');
    expect(root.textContent).toContain('operator-ref');
    expect(root.querySelectorAll('button')).toHaveLength(1);
  });

  it('provides keyboard shortcuts for distinct event reception and program publication sections', async () => {
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement as HTMLElement;
    const navigation = root.querySelector('nav.aq-management-nav')!;
    const buttons = navigation.querySelectorAll<HTMLButtonElement>('button');
    expect(buttons).toHaveLength(6);
    buttons[2].click();
    expect(document.activeElement?.id).toBe('aq-management-questions');
    buttons[4].click();
    expect(document.activeElement?.id).toBe('aq-management-program');
    expect(root.querySelector('[data-testid=aq-check-program]')?.closest('section')?.getAttribute('aria-labelledby'))
      .toBe('aq-management-program');
    expect(root.querySelector('#aq-management-reception')).not.toBeNull();
    expect(root.querySelector('#aq-management-reception')?.closest('section')?.hidden).toBe(false);
    expect(command).not.toHaveBeenCalled();
  });

  it('previews localized draft questions and temporary themes without sending queries or commands', async () => {
    const translated = [fields[0], {
      ...fields[1], constraints: { labelTranslations: { ja: '設問の翻訳' } },
      options: [{ ...fields[1].options![0], labelTranslations: { ja: '選択肢の翻訳' } }, fields[1].options![1]],
    }];
    read.mockImplementation(path => path === 'forms/form/versions/version'
      ? of({ fields: translated }) : readDefault(path));
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    select(harness, 'aq-common-form', 'form');
    select(harness, 'aq-form-version', 'version');
    const preview = root.querySelector('app-aq-design-preview')!;
    const readCount = read.mock.calls.length;
    const i18n = TestBed.inject(I18nService);
    const originalLocale = i18n.locale();
    try {
      i18n.setLocale('ja');
      harness.detectChanges();
      const previewTab = Array.from(root.querySelectorAll<HTMLButtonElement>('app-aq-draft-editor-navigation button'))
        .find(button => button.textContent?.trim() === 'プレビュー')!;
      previewTab.click();
      harness.detectChanges();
      expect(previewTab.getAttribute('aria-pressed')).toBe('true');
      expect(preview.closest('section')?.hidden).toBe(false);
      preview.querySelector('button')!.click();
      harness.detectChanges();
      expect(preview.querySelector('h4')?.textContent).toBe('Form');
      expect(preview.querySelector('fieldset textarea')?.getAttribute('aria-label')).toBe('First');
      expect(preview.textContent).toContain('設問の翻訳');
      expect(preview.textContent).toContain('選択肢の翻訳');
      expect(Array.from(preview.querySelectorAll('fieldset'), fieldset => fieldset.disabled)).toEqual([true, true]);
      expect(preview.querySelector<HTMLButtonElement>('.preview-submit')?.disabled).toBe(true);
      const description = preview.querySelector<HTMLTextAreaElement>('textarea[aria-describedby="aq-preview-description-hint"]')!;
      expect(description.labels?.[0]?.textContent).toContain('説明文（プレビュー用）');
      expect(description.maxLength).toBe(4_000);
      description.value = 'Sample **notice**\n[Details](https://example.test)\n<iframe src="https://example.test"></iframe>';
      description.dispatchEvent(new Event('input'));
      harness.detectChanges();
      const rendered = preview.querySelector('app-aq-description')!;
      expect(rendered.querySelector('strong')?.textContent).toBe('notice');
      expect(rendered.textContent).toContain('Details');
      expect(rendered.textContent).toContain('<iframe');
      expect(rendered.querySelector('a, iframe')).toBeNull();

      const [theme, viewport] = preview.querySelectorAll('select');
      theme.value = 'school';
      theme.dispatchEvent(new Event('change'));
      viewport.value = 'phone';
      viewport.dispatchEvent(new Event('change'));
      const [background, color] = preview.querySelectorAll<HTMLInputElement>('input[type=color]');
      color.value = '#ffffff';
      color.dispatchEvent(new Event('input'));
      harness.detectChanges();
      expect(preview.querySelector('.preview-phone')?.getAttribute('data-preset')).toBe('school');
      const contrastStatus = preview.querySelector('[role=status]')!;
      expect(contrastStatus.textContent).toContain('文字色 / 背景色');
      expect(contrastStatus.textContent).toContain('現在 1:1、必要 4.5:1');
      i18n.setLocale('en');
      harness.detectChanges();
      expect(description.labels?.[0]?.textContent).toContain('Sample description');
      expect(description.value).toContain('Sample **notice**');
      expect(contrastStatus.textContent).toContain('Text color / Background color');
      expect(contrastStatus.textContent).toContain('Current 1:1, required 4.5:1');
      background.value = '#000000';
      background.dispatchEvent(new Event('input'));
      harness.detectChanges();
      expect(preview.querySelector('[role=status]')).toBe(contrastStatus);
      expect(contrastStatus.textContent?.trim()).toBe('');
      expect(preview.textContent).toContain('Option A');

      const label = Array.from(root.querySelectorAll<HTMLInputElement>('.aq-list input')).find(input => input.value === 'First')!;
      label.value = 'Updated draft label';
      label.dispatchEvent(new Event('input'));
      harness.detectChanges();
      expect(preview.querySelector('fieldset textarea')?.getAttribute('aria-label')).toBe('Updated draft label');
      expect(read).toHaveBeenCalledTimes(readCount);
      expect(command).not.toHaveBeenCalled();
    } finally {
      i18n.setLocale(originalLocale);
    }
  });

  it('reorders the local question draft while retaining labels, options and stable field identities until publication', async () => {
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement as HTMLElement;
    select(harness, 'aq-common-form', 'form');
    select(harness, 'aq-form-version', 'version');
    const getUp = () => Array.from(root.querySelectorAll<HTMLButtonElement>('[data-testid="aq-question-move-up"]'));
    const getDown = () => Array.from(root.querySelectorAll<HTMLButtonElement>('[data-testid="aq-question-move-down"]'));
    expect(getUp()[0].disabled).toBe(true);
    expect(getDown()[1].disabled).toBe(true);
    expect(getUp()[1].getAttribute('aria-label')).toContain('Second');
    getUp()[1].click();
    harness.detectChanges();
    expect(getUp()[0].getAttribute('aria-label')).toContain('Second');
    expect(getUp()[1].getAttribute('aria-label')).toContain('First');
    expect(Array.from(root.querySelectorAll<HTMLInputElement>('[data-testid="aq-option-label"]'), input => input.value))
      .toEqual(['Option A', 'Option B']);
    expect(fields.map(field => field.fieldKey)).toEqual(['first', 'second']);
    expect(command).not.toHaveBeenCalled();
  });

  it('keeps keyboard focus in the moved question and choice at their new boundary', async () => {
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    select(harness, 'aq-common-form', 'form');
    select(harness, 'aq-form-version', 'version');

    const moveFirstToEnd = (up: string, down: string, expectedLabel: string) => {
      const trigger = root.querySelector<HTMLButtonElement>(`[data-testid="${down}"]`)!;
      const opposite = trigger.parentElement!.querySelector<HTMLButtonElement>(`[data-testid="${up}"]`)!;
      trigger.focus();
      expect(trigger.ownerDocument.activeElement).toBe(trigger);
      // Native keyboard activation raises the same click on the focused button.
      trigger.click();
      harness.detectChanges();
      expect(trigger.disabled).toBe(true);
      expect(opposite.ownerDocument.activeElement).toBe(opposite);
      expect(opposite.getAttribute('aria-label')).toContain(expectedLabel);
    };

    moveFirstToEnd('aq-question-move-up', 'aq-question-move-down', 'First (2/2)');
    moveFirstToEnd('aq-option-move-up', 'aq-option-move-down', '2');
    expect(command).not.toHaveBeenCalled();
  });

  it('drops stable question and option keys within their own lists and can undo both changes', async () => {
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    select(harness, 'aq-common-form', 'form');
    select(harness, 'aq-form-version', 'version');
    const container = {};
    const drop = (list: string, key: string, currentIndex: number, previousContainer = container) => {
      const debug = harness.fixture.debugElement.query(By.css(`[data-testid="${list}"]`));
      debug.triggerEventHandler('cdkDropListDropped', { container, previousContainer, currentIndex, item: { data: key } });
      harness.detectChanges();
    };
    const optionLabels = () => Array.from(root.querySelectorAll<HTMLInputElement>('[data-testid="aq-option-label"]'),
      input => input.value);
    const firstQuestion = () => root.querySelector<HTMLButtonElement>('[data-testid="aq-question-move-up"]')!
      .getAttribute('aria-label');
    drop('aq-option-drop-list', 'b', 0, {});
    expect(optionLabels()).toEqual(['Option A', 'Option B']);
    drop('aq-option-drop-list', 'b', 0);
    expect(optionLabels()).toEqual(['Option B', 'Option A']);
    drop('aq-question-drop-list', 'second', 0);
    expect(firstQuestion()).toContain('Second');

    const undo = root.querySelector<HTMLButtonElement>('[data-testid="aq-undo-question-edit"]')!;
    undo.click();
    harness.detectChanges();
    expect(firstQuestion()).toContain('First');
    undo.click();
    harness.detectChanges();
    expect(optionLabels()).toEqual(['Option A', 'Option B']);
    expect(command).not.toHaveBeenCalled();
  });

  it('compares edited draft fields and order with a published version without changing the draft', async () => {
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    select(harness, 'aq-common-form', 'form');
    select(harness, 'aq-form-version', 'version');
    root.querySelectorAll<HTMLButtonElement>('[data-testid="aq-question-move-up"]')[1].click();
    harness.detectChanges();
    const label = root.querySelector<HTMLButtonElement>('[data-testid="aq-question-duplicate"]')!
      .closest('li')!.querySelector<HTMLInputElement>('label input')!;
    label.value = 'Edited label';
    label.dispatchEvent(new Event('input'));
    harness.detectChanges();

    select(harness, 'aq-compare-version', 'version');
    const comparison = root.querySelector('[data-testid="aq-question-differences"]')!;
    expect(comparison.textContent).toContain('変更 Edited label');
    expect(comparison.textContent).toContain('以前 Second');
    expect(comparison.textContent).toContain('順序変更 First');
    expect(label.value).toBe('Edited label');
    expect(command).not.toHaveBeenCalled();
  });

  it('reviews the explicit rollout selection and confirms only the server-reviewed revisions', async () => {
    const route = 'survey-campaigns/campaign/common-version-rollout';
    read.mockImplementation(path => {
      if (path === 'events/event/presentations') return of({ items: [
        { presentation: { id: 'presentation', title: 'First presentation' }, versionNo: 1 },
        { presentation: { id: 'other', title: 'Other presentation' }, versionNo: 1 },
        { presentation: { id: 'omitted', title: 'Omitted presentation' }, versionNo: 1 },
      ] });
      if (path === 'survey-campaigns/campaign/targets') return of({ items: [
        { id: 'target', campaignId: 'campaign', presentationId: 'presentation', versionNo: 3, settings: {} },
        { id: 'other', campaignId: 'campaign', presentationId: 'other', versionNo: 3, settings: {} },
        { id: 'omitted', campaignId: 'campaign', presentationId: 'omitted', versionNo: 3, settings: {} },
      ] });
      return readDefault(path);
    });
    const targets = [
      { targetId: 'other', targetVersionNo: 8, currentCommonVersionId: 'older-b',
        currentCommonVersionNo: 1, presentationTitle: 'Other presentation' },
      { targetId: 'target', targetVersionNo: 7, currentCommonVersionId: 'older-a',
        currentCommonVersionNo: 2, presentationTitle: 'First presentation' },
    ];
    command.mockImplementation((_method, path) => path === route + '/preview'
      ? of({ commonVersionId: 'version', commonVersionNo: 3, targets }) : of({}));
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    const query = (id: string) => root.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const click = (id: string) => {
      query(id)!.click();
      harness.detectChanges();
    };
    select(harness, 'aq-campaign', 'campaign');
    select(harness, 'aq-rollout-version', 'version');
    click('aq-rollout-target-other');
    click('aq-rollout-target-target');
    click('aq-rollout-preview');
    expect(command).toHaveBeenCalledExactlyOnceWith('POST', route + '/preview', {
      commonVersionId: 'version', targetIds: ['other', 'target'],
    });
    expect(query('aq-common-rollout')!.textContent).toContain('Other presentation · 1 → 3');
    click('aq-rollout-cancel');
    expect(query('aq-rollout-confirm')).toBeNull();
    expect(command).toHaveBeenCalledTimes(1);
    click('aq-rollout-preview');
    click('aq-rollout-confirm');
    expect(command).toHaveBeenLastCalledWith('POST', route + '/confirm', { commonVersionId: 'version', targets: [
      { targetId: 'other', targetVersionNo: 8, currentCommonVersionId: 'older-b' },
      { targetId: 'target', targetVersionNo: 7, currentCommonVersionId: 'older-a' },
    ] });
    expect(query('aq-rollout-confirm')).toBeNull();
  });

  it('restores rollout choices only from currently authorized pages, without restoring the review', async () => {
    const actor = signal({ userId: 'operator' });
    TestBed.overrideProvider(AuthSessionFacade, { useValue: {
      currentUser: actor,
      currentTenant: () => ({ tenantId: 'tenant', isAvailable: true }),
    } });
    const storage = 'coglatas.aq.rollout-draft.v1';
    const route = 'survey-campaigns/campaign/common-version-rollout';
    const target = { id: 'target', campaignId: 'campaign', presentationId: 'presentation', versionNo: 3, settings: {} };
    const later = { id: 'later', campaignId: 'campaign', presentationId: 'later-presentation', versionNo: 4, settings: {} };
    let laterAllowed = true;
    const delayedVersions = new Subject<{ items: { id: string; versionNo: number; state: string }[] }>();
    let delayVersions = false;
    read.mockImplementation((path, params) => {
      if (path === 'forms/form/versions' && delayVersions) return delayedVersions;
      if (path === 'events/event/presentations') return of({ items: [
        { presentation: { id: 'presentation', title: 'First presentation' }, versionNo: 1 },
        { presentation: { id: 'later-presentation', title: 'Later presentation' }, versionNo: 1 },
      ] });
      if (path === 'survey-campaigns/campaign/targets') return params?.['cursor']
        ? of({ items: laterAllowed ? [later] : [] }) : of({ items: [target], nextCursor: 'later-page' });
      return readDefault(path);
    });
    const review = {
      commonVersionId: 'version', commonVersionNo: 2, targets: [later, target].map(row => ({
        targetId: row.id, targetVersionNo: row.versionNo, currentCommonVersionId: 'older', currentCommonVersionNo: 1,
        presentationTitle: 'Protected title',
      })),
    };
    command.mockReturnValue(of(review));
    try {
      const harness = await RouterTestingHarness.create('/manage/event');
      const query = <T extends HTMLElement>(id: string) =>
        harness.routeNativeElement!.querySelector<T>(`[data-testid="${id}"]`);
      const click = (id: string) => {
        query(id)!.click();
        harness.detectChanges();
      };
      select(harness, 'aq-campaign', 'campaign');
      select(harness, 'aq-rollout-version', 'version');
      click('aq-more-targets');
      click('aq-rollout-target-later');
      click('aq-rollout-target-target');
      click('aq-rollout-preview');
      expect(query('aq-rollout-confirm')).not.toBeNull();
      expect(JSON.parse(sessionStorage.getItem(storage)!)).toEqual({
        scope: JSON.stringify(['operator', 'tenant', 'event', 'campaign', 'form']),
        versionId: 'version',
        targetIds: ['later', 'target'],
      });

      await harness.navigateByUrl('/manage/other');
      await harness.navigateByUrl('/manage/event');
      delayVersions = true;
      select(harness, 'aq-campaign', 'campaign');
      expect(query<HTMLSelectElement>('aq-rollout-version')!.value).toBe('');
      delayedVersions.next({ items: [{ id: 'version', versionNo: 2, state: 'published' }] });
      delayedVersions.complete();
      delayVersions = false;
      harness.detectChanges();
      expect(query<HTMLSelectElement>('aq-rollout-version')!.value).toBe('version');
      expect(query<HTMLInputElement>('aq-rollout-target-target')!.checked).toBe(true);
      expect(query('aq-rollout-target-later')).toBeNull();
      expect(query('aq-rollout-confirm')).toBeNull();
      expect(query('aq-rollout-selection-pending')).not.toBeNull();
      expect(query<HTMLButtonElement>('aq-rollout-preview')!.disabled).toBe(true);
      click('aq-more-targets');
      expect(query<HTMLInputElement>('aq-rollout-target-later')!.checked).toBe(true);
      expect(query('aq-rollout-selection-pending')).toBeNull();
      expect(command).toHaveBeenCalledTimes(1);
      click('aq-rollout-preview');
      expect(command).toHaveBeenLastCalledWith('POST', route + '/preview', {
        commonVersionId: 'version', targetIds: ['later', 'target'],
      });

      actor.set({ userId: 'other-operator' });
      harness.detectChanges();
      expect(query<HTMLInputElement>('aq-rollout-target-target')!.checked).toBe(false);
      expect(query('aq-rollout-confirm')).toBeNull();

      actor.set({ userId: 'operator' });
      laterAllowed = false;
      await harness.navigateByUrl('/manage/other');
      await harness.navigateByUrl('/manage/event');
      select(harness, 'aq-campaign', 'campaign');
      click('aq-more-targets');
      expect(query('aq-rollout-target-later')).toBeNull();
      expect(query<HTMLButtonElement>('aq-rollout-preview')!.disabled).toBe(true);
      click('aq-rollout-clear');
      expect(sessionStorage.getItem(storage)).toBeNull();
      expect(query<HTMLInputElement>('aq-rollout-target-target')!.checked).toBe(false);
    } finally {
      sessionStorage.removeItem(storage);
    }
  });

  it('clears rollout review on scope loss and hides controls without the campaign form versions', async () => {
    let allowed = true;
    read.mockImplementation(path => path === 'forms/form/versions' && !allowed
      ? throwError(() => new HttpErrorResponse({ status: 404 })) : readDefault(path));
    const pending = new Subject();
    command.mockReturnValue(pending);
    const harness = await RouterTestingHarness.create('/manage/event');
    const query = (id: string) => harness.routeNativeElement!.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    select(harness, 'aq-campaign', 'campaign');
    select(harness, 'aq-rollout-version', 'version');
    query('aq-rollout-target-target')!.click();
    harness.detectChanges();
    query('aq-rollout-preview')!.click();
    await harness.navigateByUrl('/manage/other');
    pending.next({ commonVersionId: 'version', commonVersionNo: 2, targets: [
      { targetId: 'target', targetVersionNo: 3, currentCommonVersionId: 'older', currentCommonVersionNo: 1 },
    ] });
    pending.complete();
    harness.detectChanges();
    expect(query('aq-rollout-confirm')).toBeNull();

    allowed = false;
    await harness.navigateByUrl('/manage/event');
    select(harness, 'aq-campaign', 'campaign');
    expect(query('aq-common-rollout')).toBeNull();
    expect(command).toHaveBeenCalledTimes(1);
  });

  it('discards rollout responses and errors from before an actor change', async () => {
    const pending = new Subject();
    command.mockReturnValue(pending);
    const harness = await RouterTestingHarness.create('/manage/event');
    const query = (id: string) => harness.routeNativeElement!.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const click = (id: string) => {
      query(id)!.click();
      harness.detectChanges();
    };
    const review = { commonVersionId: 'version', commonVersionNo: 2, targets: [
      { targetId: 'target', targetVersionNo: 3, currentCommonVersionId: 'older', currentCommonVersionNo: 1 },
    ] };

    select(harness, 'aq-campaign', 'campaign');
    select(harness, 'aq-rollout-version', 'version');
    click('aq-rollout-target-target');
    click('aq-rollout-preview');
    clearSelectedQr();
    pending.next(review);
    pending.complete();
    harness.detectChanges();
    expect(query('aq-rollout-confirm')).toBeNull();
    expect((query('aq-rollout-version') as HTMLSelectElement).value).toBe('');

    const confirmation = new Subject();
    command.mockReturnValueOnce(of(review)).mockReturnValueOnce(confirmation);
    select(harness, 'aq-rollout-version', 'version');
    click('aq-rollout-target-target');
    click('aq-rollout-preview');
    click('aq-rollout-confirm');
    clearSelectedQr();
    confirmation.error(new HttpErrorResponse({ status: 404 }));
    harness.detectChanges();
    expect(query('aq-rollout-confirm')).toBeNull();
    expect(query('aq-campaign')).not.toBeNull();
    expect(harness.routeNativeElement!.querySelector('[role=alert]')).toBeNull();
  });

  it('holds target editing until the version list and initial question version have both loaded', async () => {
    const versionsPath = 'survey-targets/target/question-set-versions';
    const versions = new Subject();
    const detail = new Subject();
    read.mockImplementation(path => {
      if (path === versionsPath) return versions;
      if (path === versionsPath + '/latest') return detail;
      return readDefault(path);
    });
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    const button = (id: string) => root.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;
    select(harness, 'aq-campaign', 'campaign');
    select(harness, 'aq-target', 'target');
    button('aq-edit-target-questions').click();
    harness.detectChanges();
    expect(button('aq-load-question-draft').disabled).toBe(true);

    versions.next({ items: [{ id: 'latest', versionNo: 2, state: 'published' }] });
    harness.detectChanges();
    expect(button('aq-load-question-draft').disabled).toBe(true);

    detail.next({ fields: [fields[0]] });
    harness.detectChanges();
    expect(button('aq-load-question-draft').disabled).toBe(false);
    const label = button('aq-question-duplicate').closest('li')!.querySelector<HTMLInputElement>('label input')!;
    expect(label.value).toBe('First');
    label.value = 'Edited target question';
    label.dispatchEvent(new Event('input'));
    harness.detectChanges();
    expect(button('aq-undo-question-edit').disabled).toBe(false);
    button('aq-undo-question-edit').click();
    harness.detectChanges();
    expect(label.value).toBe('First');
  });

  it('compares a target draft with a selected historical publication without replacing local edits', async () => {
    const versionsPath = 'survey-targets/target/question-set-versions';
    const historical = { ...fields[0], label: 'Original target question' };
    read.mockImplementation(path => {
      if (path === versionsPath) return of({ items: [
        { id: 'newer', versionNo: 2, state: 'published' },
        { id: 'older', versionNo: 1, state: 'published' },
      ] });
      if (path === versionsPath + '/newer') return of({ fields: [fields[0]] });
      if (path === versionsPath + '/older') return of({ fields: [historical] });
      return readDefault(path);
    });
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    select(harness, 'aq-campaign', 'campaign');
    select(harness, 'aq-target', 'target');
    root.querySelector<HTMLButtonElement>('[data-testid="aq-edit-target-questions"]')!.click();
    harness.detectChanges();

    const control = root.querySelector<HTMLSelectElement>('[data-testid="aq-compare-version"]')!;
    expect(control.value).toBe('newer');
    const label = root.querySelector<HTMLButtonElement>('[data-testid="aq-question-duplicate"]')!
      .closest('li')!.querySelector<HTMLInputElement>('label input')!;
    label.value = 'Unpublished target edit';
    label.dispatchEvent(new Event('input'));
    harness.detectChanges();

    select(harness, 'aq-compare-version', 'older');
    expect(read).toHaveBeenLastCalledWith(versionsPath + '/older');
    const comparison = root.querySelector('[data-testid="aq-question-differences"]')!;
    expect(comparison.textContent).toContain('変更 Unpublished target edit');
    expect(comparison.textContent).toContain('以前 Original target question');
    expect(label.value).toBe('Unpublished target edit');
    expect(control.value).toBe('older');
    expect(command).not.toHaveBeenCalled();

    select(harness, 'aq-compare-version', '');
    expect(comparison.textContent).not.toContain('Original target question');
    expect(label.value).toBe('Unpublished target edit');
  });

  it('preserves a conflicting draft until explicit archival and restores the selected publication', async () => {
    const restored = { ...fields[0], label: 'Restored question' };
    command.mockReturnValueOnce(of({ revision: 1, archiveEnabled: true, questions: [{ field: restored, versionNo: 1 }] }))
      .mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 409 })))
      .mockReturnValueOnce(of({ revision: 0, questions: [] }))
      .mockReturnValueOnce(of({ revision: 2, questions: [{ field: restored, versionNo: 2 }] }));
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    select(harness, 'aq-common-form', 'form');
    select(harness, 'aq-restore-version', 'version');
    const restore = root.querySelector<HTMLButtonElement>('[data-testid="aq-restore-question-draft"]')!;

    restore.click();
    harness.detectChanges();

    expect(command).toHaveBeenCalledWith('PUT', 'forms/form/question-draft', { expectedVersionNo: 0, restoreFromVersionId: 'version' });
    const question = root.querySelector<HTMLButtonElement>('[data-testid="aq-question-duplicate"]')!
      .closest('li')!.querySelector<HTMLInputElement>('label input')!;
    expect(question.value).toBe('Restored question');

    restore.click();
    harness.detectChanges();

    expect(root.querySelector('[role="alert"]')?.textContent).toContain('既存の下書きは変更されていません');
    expect(question.value).toBe('Restored question');

    root.querySelector<HTMLButtonElement>('[data-testid="aq-archive-question-draft"]')!.click();
    harness.detectChanges();
    expect(command).toHaveBeenCalledTimes(2);
    root.querySelector<HTMLButtonElement>('[data-testid="aq-confirm-archive-question-draft"]')!.click();
    harness.detectChanges();
    expect(command).toHaveBeenLastCalledWith('PUT', 'forms/form/question-draft', { expectedVersionNo: 1, archive: true });
    expect(root.querySelector('[data-testid="aq-question-duplicate"]')).toBeNull();

    restore.click();
    harness.detectChanges();
    expect(command).toHaveBeenLastCalledWith('PUT', 'forms/form/question-draft', { expectedVersionNo: 0, restoreFromVersionId: 'version' });
    expect(root.querySelectorAll('[data-testid="aq-question-duplicate"]')).toHaveLength(1);
  });

  it.each([false, undefined])('withholds archive when the server archive flag is %s', async archiveEnabled => {
    read.mockImplementation(path => path === 'forms/form/question-draft'
      ? of({ revision: 4, archiveEnabled, questions: [{ field: fields[0], versionNo: 4 }] })
      : readDefault(path));
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    select(harness, 'aq-common-form', 'form');
    root.querySelector<HTMLButtonElement>('[data-testid="aq-load-question-draft"]')!.click();
    harness.detectChanges();

    expect(root.querySelector('[data-testid="aq-question-duplicate"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="aq-archive-question-draft"]')).toBeNull();
  });

  it('saves a revisioned server draft and retains local fields when a save conflicts', async () => {
    read.mockImplementation(path => path === 'forms/form/question-draft'
      ? of({ revision: 4, questions: [{ field: fields[0], versionNo: 4 }] })
      : readDefault(path));
    command.mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 409 })));
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    select(harness, 'aq-common-form', 'form');
    select(harness, 'aq-form-version', 'version');
    const button = (name: string) => root.querySelector<HTMLButtonElement>(`[data-testid="${name}"]`)!;
    button('aq-save-question-draft').click();
    harness.detectChanges();
    expect(command).toHaveBeenCalledWith('PUT', 'forms/form/question-draft', { expectedVersionNo: 0, fields });
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('別の編集');
    expect(root.querySelectorAll('[data-testid="aq-question-duplicate"]')).toHaveLength(2);

    button('aq-review-draft-conflict').click();
    harness.detectChanges();
    const comparison = root.querySelector('[data-testid="aq-draft-conflict-details"]')!;
    expect(comparison.textContent).toContain('最新の下書きの版 4');
    expect(comparison.textContent).toContain('Second');
    expect(comparison.textContent).toContain('設問なし');
    expect(root.querySelectorAll('[data-testid="aq-question-duplicate"]')).toHaveLength(2);
    expect(command).toHaveBeenCalledTimes(1);

    button('aq-load-question-draft').click();
    harness.detectChanges();
    expect(root.querySelectorAll('[data-testid="aq-question-duplicate"]')).toHaveLength(1);
    command.mockReturnValueOnce(of({ revision: 4, questions: [{ field: fields[0], versionNo: 4 }] }));
    button('aq-save-question-draft').click();
    harness.detectChanges();
    expect(command).toHaveBeenLastCalledWith('PUT', 'forms/form/question-draft', {
      expectedVersionNo: 4, fields: [fields[0]],
    });
    expect(root.querySelector('[role="alert"]')).toBeNull();
    command.mockReturnValueOnce(of({ id: 'new-version' }));
    button('aq-publish-common').click();
    harness.detectChanges();
    expect(command).toHaveBeenLastCalledWith('POST', 'forms/form/versions', {
      expectedVersionNo: 1, action: 'publish', expectedDraftRevision: 4,
    });
  });

  it('autosaves a single question against its own version and keeps a concurrent edit from the server', async () => {
    read.mockImplementation(path => path === 'forms/form/question-draft'
      ? of({ revision: 4, questions: [{ field: fields[0], versionNo: 2 }, { field: fields[1], versionNo: 3 }] })
      : readDefault(path));
    const saved = new Subject<unknown>();
    command.mockReturnValueOnce(saved);
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    select(harness, 'aq-common-form', 'form');
    const button = (name: string) => root.querySelector<HTMLButtonElement>(`[data-testid="${name}"]`)!;
    const questionLabel = () => button('aq-question-duplicate').closest('li')!.querySelector<HTMLInputElement>('label input')!;
    button('aq-load-question-draft').click();
    harness.detectChanges();

    questionLabel().value = 'Edited first';
    questionLabel().dispatchEvent(new Event('input'));
    harness.detectChanges();
    expect(button('aq-publish-common').disabled).toBe(true);
    const first = { ...fields[0], label: 'Edited first' };
    const concurrent = { ...fields[1], label: 'Edited by another operator' };
    await vi.waitFor(() => expect(command).toHaveBeenCalledWith(
      'PATCH', 'forms/form/question-draft/questions', { expectedVersionNo: 2, field: first },
    ), { timeout: 2500 });
    harness.detectChanges();
    expect(questionLabel().readOnly).toBe(true);

    saved.next({ revision: 6, questions: [{ field: first, versionNo: 6 }, { field: concurrent, versionNo: 5 }] });
    saved.complete();
    harness.detectChanges();
    const labels = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-testid="aq-question-duplicate"]'), duplicate =>
      duplicate.closest('li')!.querySelector<HTMLInputElement>('label input')!.value);
    expect(labels).toEqual(['Edited first', 'Edited by another operator']);
    expect(questionLabel().readOnly).toBe(false);
    expect(button('aq-undo-question-edit').disabled).toBe(true);
    expect(button('aq-publish-common').disabled).toBe(false);
  });

  it('undoes and redoes ordered draft edits with the same question keys without publishing', async () => {
    command.mockReturnValue(of({ id: 'new-version' }));
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    select(harness, 'aq-common-form', 'form');
    select(harness, 'aq-form-version', 'version');
    const button = (name: string) => root.querySelector<HTMLButtonElement>(`[data-testid="${name}"]`)!;
    const undo = button('aq-undo-question-edit');
    const redo = button('aq-redo-question-edit');

    expect(undo.disabled).toBe(true);
    expect(redo.disabled).toBe(true);
    root.querySelectorAll<HTMLButtonElement>('[data-testid="aq-question-move-up"]')[1].click();
    harness.detectChanges();
    root.querySelectorAll<HTMLButtonElement>('[data-testid="aq-question-duplicate"]')[0].click();
    harness.detectChanges();
    expect(root.querySelectorAll('[data-testid="aq-question-duplicate"]')).toHaveLength(3);

    undo.click();
    harness.detectChanges();
    expect(root.querySelectorAll('[data-testid="aq-question-duplicate"]')).toHaveLength(2);
    undo.click();
    harness.detectChanges();
    expect(button('aq-question-move-up').getAttribute('aria-label')).toContain('First');
    expect(undo.disabled).toBe(true);
    redo.click();
    harness.detectChanges();
    expect(button('aq-question-move-up').getAttribute('aria-label')).toContain('Second');
    expect(command).not.toHaveBeenCalled();

    root.querySelectorAll<HTMLButtonElement>('[data-testid="aq-question-move-up"]')[1].click();
    harness.detectChanges();
    expect(redo.disabled).toBe(true);
    button('aq-publish-common').click();
    harness.detectChanges();
    expect(command).toHaveBeenCalledWith('POST', 'forms/form/versions', expect.objectContaining({ fields }));
    expect(undo.disabled).toBe(true);
    expect(redo.disabled).toBe(true);
  });

  it('clears undo and redo when another published version is loaded', async () => {
    read.mockImplementation(path => {
      if (path === 'forms/form/versions') {
        return of({ items: [
          { id: 'version', versionNo: 1, state: 'published' },
          { id: 'newer', versionNo: 2, state: 'published' },
        ] });
      }
      if (path === 'forms/form/versions/newer') return of({ fields: fields.slice(0, 1) });
      return readDefault(path);
    });
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    select(harness, 'aq-common-form', 'form');
    select(harness, 'aq-form-version', 'version');
    root.querySelector<HTMLButtonElement>('[data-testid="aq-question-duplicate"]')!.click();
    harness.detectChanges();
    const undo = root.querySelector<HTMLButtonElement>('[data-testid="aq-undo-question-edit"]')!;
    expect(undo.disabled).toBe(false);
    undo.click();
    harness.detectChanges();

    select(harness, 'aq-form-version', 'newer');
    expect(undo.disabled).toBe(true);
    expect(root.querySelector<HTMLButtonElement>('[data-testid="aq-redo-question-edit"]')!.disabled).toBe(true);
    expect(root.querySelectorAll('[data-testid="aq-question-duplicate"]')).toHaveLength(1);
    expect(command).not.toHaveBeenCalled();
  });

  it('publishes choice-order metadata through the normal explicit correction workflow', async () => {
    command.mockReturnValue(of({ id: 'new-version' }));
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    select(harness, 'aq-common-form', 'form');
    select(harness, 'aq-form-version', 'version');
    const toggles = root.querySelectorAll<HTMLInputElement>('[data-testid=aq-choice-order]');
    expect(toggles).toHaveLength(1);
    toggles[0].click();
    const reason = root.querySelector<HTMLInputElement>('[data-testid=aq-version-reason]')!;
    reason.value = 'Vary display order';
    reason.dispatchEvent(new Event('input'));
    root.querySelector<HTMLInputElement>('[data-testid=aq-compatible-correction]')!.click();
    harness.detectChanges();
    const publish = root.querySelector<HTMLButtonElement>('[data-testid=aq-publish-common]')!;
    expect(publish.disabled).toBe(false);
    publish.click();
    expect(command).toHaveBeenCalledWith('POST', 'forms/form/versions', expect.objectContaining({
      changeReason: 'Vary display order',
      fields: [fields[0], { ...fields[1], constraints: { choiceOrderVersion: 1 } }],
      compatibility: fields.map(({ fieldKey }) => ({ previousFieldKey: fieldKey, fieldKey })),
    }));
  });

  it('adds a choice question with one option supported by publication', async () => {
    command.mockReturnValue(of({ id: 'new-version' }));
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    select(harness, 'aq-common-form', 'form');
    select(harness, 'aq-form-version', 'version');

    const authoringForm = Array.from(root.querySelectorAll('form')).find(form =>
      form.querySelector('option[value="singleChoice"]'))!;
    const label = authoringForm.querySelector<HTMLInputElement>('input[type="text"]')!;
    label.value = 'One option';
    label.dispatchEvent(new Event('input'));
    const type = authoringForm.querySelector('select')!;
    type.value = 'singleChoice';
    type.dispatchEvent(new Event('change'));
    harness.detectChanges();
    const options = authoringForm.querySelector('textarea')!;
    options.value = 'Only option';
    options.dispatchEvent(new Event('input'));
    authoringForm.dispatchEvent(new Event('submit'));
    harness.detectChanges();

    root.querySelector<HTMLButtonElement>('[data-testid="aq-publish-common"]')!.click();
    const [, , request] = command.mock.calls[0];
    expect(request.fields.at(-1)).toMatchObject({
      fieldKey: expect.any(String), label: 'One option', type: 'singleChoice',
      options: [{ optionKey: expect.any(String), label: 'Only option' }],
    });
  });

  it('duplicates a question with fresh keys and publishes edits independently of the original', async () => {
    command.mockReturnValue(of({ id: 'new-version' }));
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    select(harness, 'aq-common-form', 'form');
    select(harness, 'aq-form-version', 'version');

    root.querySelectorAll<HTMLButtonElement>('[data-testid="aq-question-duplicate"]')[1].click();
    harness.detectChanges();
    const options = root.querySelectorAll<HTMLInputElement>('[data-testid="aq-option-label"]');
    expect(Array.from(options, input => input.value)).toEqual(['Option A', 'Option B', 'Option A', 'Option B']);
    const publish = root.querySelector<HTMLButtonElement>('[data-testid="aq-publish-common"]')!;

    options[2].value = ' ';
    options[2].dispatchEvent(new Event('input'));
    harness.detectChanges();
    expect(publish.disabled).toBe(true);
    expect(command).not.toHaveBeenCalled();

    options[2].value = 'Edited copy';
    options[2].dispatchEvent(new Event('input'));
    harness.detectChanges();
    expect(publish.disabled).toBe(false);
    expect(options[0].value).toBe('Option A');
    const reason = root.querySelector<HTMLInputElement>('[data-testid="aq-version-reason"]')!;
    reason.value = 'New question';
    reason.dispatchEvent(new Event('input'));
    harness.detectChanges();
    publish.click();

    const [method, path, request] = command.mock.calls[0];
    expect(method).toBe('POST');
    expect(path).toBe('forms/form/versions');
    expect(request.expectedVersionNo).toBe(1);
    expect(request.changeReason).toBe('New question');
    expect(request.compatibility).toBeUndefined();
    expect(request.fields).toHaveLength(3);
    const [original, copy] = request.fields.slice(1) as SurveyField[];
    expect(original).toEqual(fields[1]);
    expect(copy).toMatchObject({ label: 'Second', type: 'singleChoice', required: false });
    expect(copy.fieldKey).not.toBe(original.fieldKey);
    expect(copy.options?.map(option => option.label)).toEqual(['Edited copy', 'Option B']);
    const keys = [...original.options!, ...copy.options!].map(option => option.optionKey);
    expect(new Set(keys).size).toBe(4);
  });

  it('saves changes to choice ordering and translations in the revisioned question draft', async () => {
    const path = 'forms/form/question-draft';
    const draft = { revision: 4, questions: fields.map(field => ({ field, versionNo: 4 })) };
    read.mockImplementation(request => request === path ? of(draft) : readDefault(request));
    const field = {
      ...fields[1],
      constraints: { choiceOrderVersion: 1, labelTranslations: { en: 'Translated question' } },
      options: [{ ...fields[1].options![0], labelTranslations: { en: 'Translated option' } }, fields[1].options![1]],
    };
    command.mockReturnValue(of({ revision: 5, questions: [draft.questions[0], { field, versionNo: 5 }] }));
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    select(harness, 'aq-common-form', 'form');
    root.querySelector<HTMLButtonElement>('[data-testid=aq-load-question-draft]')!.click();
    harness.detectChanges();
    root.querySelector<HTMLInputElement>('[data-testid=aq-choice-order]')!.click();
    const labels = root.querySelectorAll<HTMLInputElement>('input[lang=en]');
    labels[1].value = 'Translated question';
    labels[1].dispatchEvent(new Event('input'));
    labels[2].value = 'Translated option';
    labels[2].dispatchEvent(new Event('input'));

    await vi.waitFor(() => expect(command).toHaveBeenCalledWith(
      'PATCH', path + '/questions', { expectedVersionNo: 4, field },
    ), { timeout: 2500 });
  });

  it('preserves undo across sectioned translation saves and compares sections by value', async () => {
    const path = 'forms/form/question-draft';
    const section = { sectionKey: 'overview', label: 'Overview', labelTranslations: { ja: '概要' } };
    const original: SurveyField = { ...fields[0], constraints: { section } };
    const edited: SurveyField = {
      ...original, constraints: { section, labelTranslations: { en: 'Translated question' } },
    };
    read.mockImplementation(request => {
      if (request === path) return of({ revision: 4, questions: [{ field: original, versionNo: 4 }] });
      if (request === 'forms/form/versions') return of({ items: [
        { id: 'version', versionNo: 1, state: 'published' },
        { id: 'changed', versionNo: 2, state: 'published' },
      ] });
      if (request === 'forms/form/versions/version') return of({ fields: [structuredClone(original)] });
      if (request === 'forms/form/versions/changed') return of({ fields: [{
        ...original, constraints: { section: { ...section, labelTranslations: { ja: '変更後の概要' } } },
      }] });
      return readDefault(request);
    });
    command.mockReturnValue(of({ revision: 5, questions: [{ field: structuredClone(edited), versionNo: 5 }] }));
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    const button = (id: string) => root.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;
    const differences = () => root.querySelector('[data-testid="aq-question-differences"]');
    select(harness, 'aq-common-form', 'form');
    button('aq-load-question-draft').click();
    harness.detectChanges();
    select(harness, 'aq-compare-version', 'version');
    expect(differences()?.textContent).toContain('設問に変更はありません。');
    select(harness, 'aq-compare-version', 'changed');
    expect(differences()?.textContent).toContain('変更 First');

    const label = root.querySelector<HTMLInputElement>('input[data-question-translation=en]')!;
    label.value = 'Translated question';
    label.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(command).toHaveBeenCalledWith(
      'PATCH', path + '/questions', { expectedVersionNo: 4, field: edited },
    ), { timeout: 2500 });
    harness.detectChanges();

    const undo = button('aq-undo-question-edit');
    expect(undo.disabled).toBe(false);
    undo.click();
    harness.detectChanges();
    expect(label.value).toBe('');
  });

  it('clears the Event editor when saving the draft loses authority', async () => {
    command.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 403 })));
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    select(harness, 'aq-common-form', 'form');
    select(harness, 'aq-form-version', 'version');
    expect(root.querySelector('app-aq-draft-question-card')).not.toBeNull();

    root.querySelector<HTMLButtonElement>('[data-testid="aq-save-question-draft"]')!.click();
    harness.detectChanges();
    expect(command).toHaveBeenCalledWith('PUT', 'forms/form/question-draft', { expectedVersionNo: 0, fields });
    expect(root.querySelector('[data-testid="aq-event-editor"]')).toBeNull();
    expect(root.querySelector('app-aq-draft-inspector')).toBeNull();
  });

  it('uses shared section cards and saves ordered Event sections with their question assignments', async () => {
    const path = 'forms/form/question-draft';
    const oldSection = { sectionKey: 'existing-section', label: 'Existing' };
    const first = { ...fields[0], constraints: { section: oldSection } };
    const saved = { revision: 4, sections: [oldSection],
      questions: [{ field: first, versionNo: 4 }, { field: { ...fields[1], constraints: { section: oldSection } }, versionNo: 4 }] };
    read.mockImplementation(request => request === path ? of(saved) : readDefault(request));
    command.mockImplementation((_method, _path, body) => of({
      revision: 5, sections: body.sections, questions: body.fields.map((field: SurveyField) => ({ field, versionNo: 5 })),
    }));
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    select(harness, 'aq-common-form', 'form');
    const button = (id: string) => root.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;
    button('aq-load-question-draft').click();
    harness.detectChanges();

    button('aq-event-add-section').click();
    harness.detectChanges();
    const cards = root.querySelectorAll('app-aq-draft-section-card');
    expect(cards).toHaveLength(2);
    const label = cards[1].querySelector<HTMLInputElement>('input')!;
    label.value = 'New section';
    label.dispatchEvent(new Event('input'));
    harness.detectChanges();

    button('aq-question-properties').click();
    harness.detectChanges();
    const picker = root.querySelector<HTMLSelectElement>('app-aq-draft-inspector select')!;
    const sectionKey = picker.options[2].value;
    picker.value = sectionKey;
    picker.dispatchEvent(new Event('change'));
    harness.detectChanges();
    expect(Array.from(root.querySelectorAll<HTMLInputElement>('app-aq-draft-question-card app-aq-common-question-row input'),
      input => input.value)).toEqual(['Second', 'First']);
    expect(button('aq-question-move-down').disabled).toBe(true);
    button('aq-undo-question-edit').click();
    harness.detectChanges();
    expect(picker.options).toHaveLength(3);
    button('aq-redo-question-edit').click();
    harness.detectChanges();

    button('aq-save-question-draft').click();
    expect(command).toHaveBeenCalledWith('PUT', path, {
      expectedVersionNo: 4,
      sections: [oldSection, { sectionKey, label: 'New section' }],
      fields: [
        expect.objectContaining({ fieldKey: 'second', constraints: { section: oldSection } }),
        expect.objectContaining({ fieldKey: 'first', constraints: { section: { sectionKey, label: 'New section' } } }),
      ],
    });
  });

  it('publishes authored translations as an explicit correction with the original keys', async () => {
    command.mockReturnValue(of({ id: 'new-version' }));
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    select(harness, 'aq-common-form', 'form');
    select(harness, 'aq-form-version', 'version');
    const question = root.querySelector<HTMLInputElement>('input[lang=en]')!;
    question.value = 'Translated question';
    question.dispatchEvent(new Event('input'));
    const translatedOption = root.querySelectorAll<HTMLInputElement>('input[lang=en]')[2];
    translatedOption.value = 'Translated option';
    translatedOption.dispatchEvent(new Event('input'));
    const reason = root.querySelector<HTMLInputElement>('[data-testid=aq-version-reason]')!;
    reason.value = 'Add translations';
    reason.dispatchEvent(new Event('input'));
    root.querySelector<HTMLInputElement>('[data-testid=aq-compatible-correction]')!.click();
    harness.detectChanges();
    const publish = root.querySelector<HTMLButtonElement>('[data-testid=aq-publish-common]')!;
    expect(publish.disabled).toBe(false);
    publish.click();
    expect(command).toHaveBeenCalledWith('POST', 'forms/form/versions', expect.objectContaining({
      changeReason: 'Add translations',
      fields: [
        { ...fields[0], constraints: { labelTranslations: { en: 'Translated question' } } },
        { ...fields[1], options: [
          { ...fields[1].options![0], labelTranslations: { en: 'Translated option' } },
          fields[1].options![1],
        ] },
      ],
      compatibility: fields.map(({ fieldKey }) => ({ previousFieldKey: fieldKey, fieldKey })),
    }));
  });

  it('adds, reorders and removes choices while keeping retained option keys', async () => {
    command.mockReturnValue(of({ id: 'new-version' }));
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    select(harness, 'aq-common-form', 'form');
    select(harness, 'aq-form-version', 'version');
    const addButtons = root.querySelectorAll<HTMLButtonElement>('[data-testid="aq-option-add"]');
    expect(addButtons).toHaveLength(1);
    const getButtons = (action: string) =>
      root.querySelectorAll<HTMLButtonElement>(`[data-testid="aq-option-${action}"]`);
    expect(getButtons('remove')[0].disabled).toBe(false);
    addButtons[0].click();
    harness.detectChanges();

    const newOption = root.querySelectorAll<HTMLInputElement>('[data-testid="aq-option-label"]')[2];
    newOption.value = 'New choice';
    newOption.dispatchEvent(new Event('input'));
    harness.detectChanges();
    getButtons('move-up')[2].click();
    harness.detectChanges();
    getButtons('remove')[2].click();
    harness.detectChanges();

    root.querySelector<HTMLButtonElement>('[data-testid="aq-publish-common"]')!.click();
    const [, , request] = command.mock.calls[0];
    expect(request.fields[1].options).toEqual([
      { optionKey: 'a', label: 'Option A' },
      { optionKey: expect.any(String), label: 'New choice' },
    ]);
    expect(['a', 'b']).not.toContain(request.fields[1].options[1].optionKey);
    expect(fields[1].options?.map(option => option.optionKey)).toEqual(['a', 'b']);
  });

  it('uses the current Event common draft for explicit branch saves, preview and publication gating', async () => {
    const path = 'forms/form/question-draft';
    const source: SurveyField = { fieldKey: 'continue', label: 'Continue?', type: 'boolean', required: true };
    const published = [source, fields[0]];
    const edited = { ...fields[0], label: 'Current question' };
    const questions = (field: SurveyField, versionNo: number) => [
      { field: source, versionNo: 4 }, { field, versionNo },
    ];
    const rules = [{ fieldKey: source.fieldKey, transitions: [{
      condition: { kind: 'comparison', fieldKey: source.fieldKey, comparison: 'equal', operand: true },
      destination: { kind: 'complete' },
    }] }];
    read.mockImplementation(request => request === path
      ? of({ revision: 4, questions: questions(fields[0], 4) })
      : request === 'forms/form/versions/version' ? of({ fields: published }) : readDefault(request));
    command.mockReturnValueOnce(of({ revision: 5, questions: questions(edited, 5) }))
      .mockReturnValueOnce(of({ revision: 6, questions: questions(edited, 5), branch: { rules } }))
      .mockReturnValueOnce(of({ draftRevision: 6, reachedFields: [] }))
      .mockReturnValueOnce(of({ revision: 7, questions: questions(edited, 5) }))
      .mockReturnValueOnce(of({ id: 'corrected' }));
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    const i18n = TestBed.inject(I18nService);
    const locale = i18n.locale();
    i18n.setLocale('en');
    try {
      const button = (id: string) => root.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;
      const panel = () => root.querySelector('app-aq-workspace-branch-preview')!;
      const branchButton = (text: string) => Array.from(panel().querySelectorAll('button'))
        .find(item => item.textContent?.trim() === text)!;
      const chooseSource = () => {
        const question = panel().querySelector('select')!;
        question.value = source.fieldKey;
        question.dispatchEvent(new Event('change'));
        harness.detectChanges();
      };
      select(harness, 'aq-common-form', 'form');
      select(harness, 'aq-form-version', 'version');
      expect(root.querySelector('app-aq-workspace-branch-preview')).toBeNull();
      button('aq-load-question-draft').click();
      harness.detectChanges();
      chooseSource();

      vi.useFakeTimers();
      try {
        const label = root.querySelectorAll('app-aq-common-question-row')[1].querySelector<HTMLInputElement>('input[type=text]')!;
        label.value = edited.label;
        label.dispatchEvent(new Event('input'));
        harness.detectChanges();
        expect(branchButton('Save rule').disabled).toBe(true);
        expect(command).not.toHaveBeenCalled();
        vi.advanceTimersByTime(700);
        harness.detectChanges();
      } finally {
        vi.useRealTimers();
      }
      expect(command).toHaveBeenLastCalledWith('PATCH', path + '/questions', { expectedVersionNo: 4, field: edited });

      chooseSource();
      branchButton('Save rule').click();
      harness.detectChanges();
      expect(command).toHaveBeenLastCalledWith('PUT', path, { expectedVersionNo: 5, fields: [source, edited], branch: { rules } });
      expect(button('aq-publish-common').disabled).toBe(true);
      expect(root.textContent).toContain('Clear the saved branch rules before publishing common questions.');
      branchButton('Preview saved rules').click();
      harness.detectChanges();
      expect(command).toHaveBeenLastCalledWith('POST', path + '/branch-preview', { expectedDraftRevision: 6 });
      branchButton('Clear saved rules').click();
      harness.detectChanges();
      branchButton('Confirm clearing rules').click();
      harness.detectChanges();
      expect(command).toHaveBeenLastCalledWith('PUT', path, {
        expectedVersionNo: 6, fields: [source, edited], branch: { rules: null },
      });
      expect(button('aq-publish-common').disabled).toBe(false);

      const reason = root.querySelector<HTMLInputElement>('[data-testid="aq-version-reason"]')!;
      reason.value = 'Correct a label';
      reason.dispatchEvent(new Event('input'));
      button('aq-compatible-correction').click();
      harness.detectChanges();
      button('aq-publish-common').click();
      expect(command).toHaveBeenLastCalledWith('POST', 'forms/form/versions', {
        action: 'publish', expectedVersionNo: 1, expectedDraftRevision: 7, changeReason: reason.value,
        compatibility: published.map(({ fieldKey }) => ({ previousFieldKey: fieldKey, fieldKey })),
      });
    } finally {
      i18n.setLocale(locale);
    }
  });

  it('ignores a late preview failure after switching from common draft to a target editor', async () => {
    const path = 'forms/form/question-draft';
    read.mockImplementation(request => request === path ? of({
      revision: 4, questions: [{ field: fields[0], versionNo: 4 }],
      branch: { rules: [{ fieldKey: fields[0].fieldKey, transitions: [] }] },
    }) : readDefault(request));
    const preview = new Subject();
    command.mockReturnValue(preview);
    const harness = await RouterTestingHarness.create('/manage/event');
    select(harness, 'aq-campaign', 'campaign');
    select(harness, 'aq-target', 'target');
    const root = harness.routeNativeElement!;
    const button = (id: string) => root.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;
    button('aq-load-question-draft').click();
    harness.detectChanges();
    const panel = root.querySelector('app-aq-workspace-branch-preview')!;
    Array.from(panel.querySelectorAll('button')).at(-1)!.click();
    harness.detectChanges();
    expect(command).toHaveBeenCalledExactlyOnceWith('POST', path + '/branch-preview', { expectedDraftRevision: 4 });

    button('aq-edit-target-questions').click();
    harness.detectChanges();
    preview.error(new HttpErrorResponse({ status: 403 }));
    harness.detectChanges();
    expect(root.querySelector('app-aq-workspace-branch-preview')).toBeNull();
    expect(button('aq-publish-target')).toBeTruthy();
  });

  it('uses the selected campaign form for target branch review and ignores a result after leaving the target', async () => {
    const binding = new Subject();
    const route = 'survey-targets/target/branch-review-composition';
    read.mockImplementation(request => {
      if (request === route) return binding;
      if (request === 'forms/form/branch-review-snapshots') return of({ items: [], canFreeze: true });
      return readDefault(request);
    });
    const harness = await RouterTestingHarness.create('/manage/event');
    select(harness, 'aq-campaign', 'campaign');
    select(harness, 'aq-target', 'target');
    const root = harness.routeNativeElement!;
    root.querySelector<HTMLButtonElement>('[data-testid="aq-edit-target-questions"]')!.click();
    harness.detectChanges();
    const details = root.querySelector<HTMLDetailsElement>('[data-testid=aq-target-branch-review] details')!;
    expect(details).toBeTruthy();
    expect(read).not.toHaveBeenCalledWith(route);
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
    harness.detectChanges();
    expect(read).toHaveBeenCalledWith(route);
    expect(read).toHaveBeenCalledWith('forms/form/branch-review-snapshots', {});

    select(harness, 'aq-target', '');
    binding.next({ targetVersionNo: 3, publicationId: 'schema', commonVersionId: 'version', supplementalVersionId: 'pinned' });
    binding.complete();
    harness.detectChanges();
    expect(root.querySelector('[data-testid=aq-target-branch-review]')).toBeNull();
    expect(command).not.toHaveBeenCalled();
  });

  it('localizes Event question creation without clearing the in-progress question', async () => {
    const i18n = TestBed.inject(I18nService);
    i18n.setLocale('en');
    const harness = await RouterTestingHarness.create('/manage/event');
    select(harness, 'aq-campaign', 'campaign');
    select(harness, 'aq-target', 'target');
    const root = harness.routeNativeElement!;
    root.querySelector<HTMLButtonElement>('[data-testid="aq-edit-target-questions"]')!.click();
    harness.detectChanges();

    const add = [...root.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Add question')!;
    const form = add.form!;
    expect(form.lang).toMatch(/^en/);
    expect(form.textContent).toContain('Question text');
    expect(form.textContent).toContain('Response type');
    expect(form.textContent).toContain('Required');
    const type = form.querySelector('select')!;
    expect([...type.options].map(option => option.text)).toEqual([
      'Text', 'Number', 'Scale', 'Date', 'Yes or no', 'Single choice', 'Multiple choice',
    ]);
    type.value = 'singleChoice';
    type.dispatchEvent(new Event('change'));
    harness.detectChanges();
    expect(form.textContent).toContain('Choices (one per line)');
    const question = form.querySelector<HTMLInputElement>('input[type=text]')!;
    const choices = form.querySelector('textarea')!;
    const required = form.querySelector<HTMLInputElement>('input[type=checkbox]')!;
    question.value = 'Synthetic question';
    question.dispatchEvent(new Event('input'));
    choices.value = 'First\nSecond';
    choices.dispatchEvent(new Event('input'));
    required.click();
    harness.detectChanges();

    i18n.setLocale('ja');
    harness.detectChanges();
    expect(form.lang).toMatch(/^ja/);
    expect(form.textContent).toContain('選択肢（1行に1件）');
    expect(add.textContent?.trim()).toBe('設問を追加');
    expect(type.value).toBe('singleChoice');
    expect(type.selectedOptions[0]?.text).toBe('単一選択');
    expect(question.value).toBe('Synthetic question');
    expect(choices.value).toBe('First\nSecond');
    expect(required.checked).toBe(true);
    expect(command).not.toHaveBeenCalled();
  });

  it('edits Event overrides and reads matching target inheritance without publishing', async () => {
    const eventPath = 'events/event/survey-appearance';
    const targetPath = 'survey-targets/target/inherited-appearance';
    const baseTheme = {
      background: '#FFFFFF', text: '#29374C', actionBackground: '#315BD8', actionText: '#F0F4FA',
      mode: 'light', font: 'coglatas', radius: 'medium', spacing: 'comfortable',
    };
    let revision = 0;
    let overrides: { font?: string } = {};
    const sources = Object.fromEntries(Object.keys(baseTheme).map(key => [key, 'default']));
    read.mockImplementation(request => {
      if (request === eventPath) return of({ revision, overrides });
      if (request === targetPath) return of({
        targetVersionNo: 3, eventAppearanceRevision: revision, tokens: { ...baseTheme, ...overrides },
        sources: { ...sources, font: overrides.font ? 'event' : 'default' }, contrastIssues: [],
      });
      return readDefault(request);
    });
    command.mockImplementationOnce(() => {
      revision++;
      overrides = { font: 'systemSerif' };
      return of({ revision, overrides });
    });

    TestBed.inject(I18nService).setLocale('en');
    const harness = await RouterTestingHarness.create('/manage/event');
    select(harness, 'aq-campaign', 'campaign');
    select(harness, 'aq-target', 'target');
    const root = harness.routeNativeElement!;
    root.querySelector<HTMLButtonElement>('[data-testid="aq-edit-target-questions"]')!.click();
    harness.detectChanges();
    const panel = root.querySelector('app-aq-appearance-settings')!;
    panel.querySelector<HTMLDetailsElement>('details')!.open = true;
    const button = (label: string) => [...panel.querySelectorAll('button')].find(item => item.textContent?.trim() === label)!;
    button('Load Event theme').click();
    harness.detectChanges();
    expect(read).toHaveBeenCalledWith(targetPath, { expectedVersionNo: '3' });
    expect(panel.textContent).toContain('coglatas · Default');

    const font = [...panel.querySelectorAll('label')].find(item => item.textContent?.trim().startsWith('Font'))
      ?.querySelector('select')!;
    font.value = 'systemSerif';
    font.dispatchEvent(new Event('change'));
    harness.detectChanges();
    button('Save Event theme').click();
    harness.detectChanges();
    expect(command).toHaveBeenCalledExactlyOnceWith('PUT', eventPath, {
      expectedRevision: 0, overrides: { font: 'systemSerif' },
    });
    expect(panel.textContent).toContain('systemSerif · Event');

    select(harness, 'aq-target', '');
    expect(root.querySelector('app-aq-appearance-settings')).toBeNull();
    TestBed.inject(I18nService).setLocale('ja');
  });

  it('binds the published theme swatch to the selected target revision and drops late responses', async () => {
    const route = 'survey-targets/target/pinned-appearance';
    const appearance = new Subject<{ targetVersionNo: number; theme: null }>();
    read.mockImplementation(request => request === route ? appearance : readDefault(request));
    const harness = await RouterTestingHarness.create('/manage/event');
    select(harness, 'aq-campaign', 'campaign');
    select(harness, 'aq-target', 'target');
    const root = harness.routeNativeElement!;
    root.querySelector<HTMLButtonElement>('[data-testid="aq-edit-target-questions"]')!.click();
    harness.detectChanges();

    expect(read).toHaveBeenCalledWith(route, { expectedVersionNo: '3' });
    appearance.next({ targetVersionNo: 2, theme: null });
    harness.detectChanges();
    expect(root.querySelector('[data-testid="aq-pinned-target-appearance"]')).toBeNull();
    appearance.next({ targetVersionNo: 3, theme: null });
    harness.detectChanges();
    expect(root.querySelector('[data-testid="aq-pinned-target-appearance"]')).toBeTruthy();

    select(harness, 'aq-target', '');
    appearance.next({ targetVersionNo: 3, theme: null });
    harness.detectChanges();
    expect(root.querySelector('[data-testid="aq-pinned-target-appearance"]')).toBeNull();
    expect(command).not.toHaveBeenCalled();
  });

  it('saves a target theme in the draft before publishing that reviewed revision', async () => {
    const path = 'survey-targets/target/question-draft';
    const draft = { revision: 4, questions: [{ field: fields[0], versionNo: 4 }] };
    const edited = { ...fields[0], constraints: { labelTranslations: { ja: 'Reviewed question' } } };
    read.mockImplementation(request => request === path ? of(draft) : readDefault(request));
    command.mockReturnValueOnce(of({ revision: 5, publicThemePreset: 'event', questions: [{ field: edited, versionNo: 5 }] }))
      .mockReturnValueOnce(of({ id: 'new-version' }));
    const harness = await RouterTestingHarness.create('/manage/event');
    select(harness, 'aq-campaign', 'campaign');
    select(harness, 'aq-target', 'target');
    const root = harness.routeNativeElement!;
    const button = (name: string) => root.querySelector<HTMLButtonElement>(`[data-testid="${name}"]`)!;
    button('aq-edit-target-questions').click();
    harness.detectChanges();
    button('aq-load-question-draft').click();
    harness.detectChanges();
    const themeStatus = () => root.querySelector('#aq-target-draft-theme-status')?.textContent?.trim();
    const carryStatus = themeStatus();
    expect(carryStatus).toBeTruthy();
    vi.useFakeTimers();
    try {
      const label = root.querySelector<HTMLInputElement>('[data-testid="aq-question-drop-list"] input[lang=ja]')!;
      label.value = edited.constraints.labelTranslations.ja;
      label.dispatchEvent(new Event('input'));
      select(harness, 'aq-target-draft-theme', 'event');
      vi.advanceTimersByTime(700);
      expect(command).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }

    expect(button('aq-publish-target').disabled).toBe(true);
    const unsavedStatus = themeStatus();
    expect(unsavedStatus).toBeTruthy();
    expect(unsavedStatus).not.toBe(carryStatus);
    expect(root.querySelector<HTMLElement>('.aq-themed')?.style.getPropertyValue('--coglatas-color-action-primary-fill'))
      .toBe('#6753BD');
    button('aq-save-appearance-draft').click();
    expect(command).toHaveBeenLastCalledWith('PUT', path, {
      expectedVersionNo: 4, fields: [edited], appearance: { publicThemePreset: 'event' },
    });
    harness.detectChanges();
    expect(button('aq-publish-target').disabled).toBe(false);
    expect(themeStatus()).toBeTruthy();
    expect(themeStatus()).not.toBe(carryStatus);
    expect(themeStatus()).not.toBe(unsavedStatus);
    button('aq-publish-target').click();
    expect(command).toHaveBeenLastCalledWith('POST', 'survey-targets/target/question-set-versions', {
      action: 'publish', expectedVersionNo: 3, expectedDraftRevision: 5,
    });
  });

  it('saves and restores a custom theme proposal while blocking target publication', async () => {
    const path = 'survey-targets/target/question-draft';
    const questions = [{ field: fields[0], versionNo: 4 }];
    const custom = {
      background: '#FFFFFF', text: '#29374C', actionBackground: '#087b65', actionText: '#F0F4FA',
      mode: 'light', font: 'coglatas', radius: 'medium', spacing: 'comfortable',
    };
    read.mockImplementation(route => route === path ? of({ revision: 4, questions }) : readDefault(route));
    command.mockReturnValueOnce(of({ revision: 5, questions, customTheme: { ...custom, actionBackground: '#087B65' } }))
      .mockReturnValueOnce(of({ revision: 6, questions }));
    const harness = await RouterTestingHarness.create('/manage/event');
    select(harness, 'aq-campaign', 'campaign');
    select(harness, 'aq-target', 'target');
    const root = harness.routeNativeElement!;
    const button = (id: string) => root.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;
    button('aq-edit-target-questions').click();
    harness.detectChanges();
    button('aq-load-question-draft').click();
    harness.detectChanges();
    select(harness, 'aq-target-draft-theme', 'custom');
    const actionColor = root.querySelectorAll<HTMLInputElement>('input[type=color]')[2];
    actionColor.value = '#ffffff';
    actionColor.dispatchEvent(new Event('input'));
    harness.detectChanges();
    expect(button('aq-save-appearance-draft').disabled).toBe(true);
    expect(root.querySelector('.appearance-contrast[role=status]')).not.toBeNull();
    expect(command).not.toHaveBeenCalled();
    actionColor.value = '#087b65';
    actionColor.dispatchEvent(new Event('input'));
    harness.detectChanges();
    button('aq-save-question-draft').click();
    expect(command).toHaveBeenLastCalledWith('PUT', path, {
      expectedVersionNo: 4, fields: [fields[0]], appearance: { publicThemePreset: 'custom', customTheme: custom },
    });
    harness.detectChanges();
    expect(button('aq-publish-target').disabled).toBe(true);
    expect(root.querySelector<HTMLElement>('.aq-themed')?.style.getPropertyValue('--coglatas-color-action-primary-fill'))
      .toBe('#087B65');
    select(harness, 'aq-target-draft-theme', '');
    button('aq-save-question-draft').click();
    expect(command).toHaveBeenLastCalledWith('PUT', path, {
      expectedVersionNo: 5, fields: [fields[0]], appearance: { publicThemePreset: null },
    });
    harness.detectChanges();
    expect(button('aq-publish-target').disabled).toBe(false);
  });

  it('identifies a conflicting remote custom theme while preserving the local carry choice', async () => {
    const path = 'survey-targets/target/question-draft';
    const questions = [{ field: fields[0], versionNo: 4 }];
    read.mockImplementation(route => route === path ? of({ revision: 4, questions }) : readDefault(route));
    command.mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 409 })));
    const harness = await RouterTestingHarness.create('/manage/event');
    select(harness, 'aq-campaign', 'campaign');
    select(harness, 'aq-target', 'target');
    const root = harness.routeNativeElement!;
    const button = (id: string) => root.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;
    button('aq-edit-target-questions').click();
    harness.detectChanges();
    button('aq-load-question-draft').click();
    harness.detectChanges();
    button('aq-save-question-draft').click();
    harness.detectChanges();

    read.mockImplementation(route => route === path ? of({ revision: 5, questions, customTheme: {
      background: '#FFFFFF', text: '#29374C', actionBackground: '#087B65', actionText: '#FFFFFF',
      mode: 'light', font: 'systemSerif', radius: 'small', spacing: 'spacious',
    } }) : readDefault(route));
    button('aq-review-draft-conflict').click();
    harness.detectChanges();
    const comparison = root.querySelector('[data-testid="aq-draft-conflict-details"] dl')!;
    expect(comparison.textContent).toContain('Custom review proposal');
    expect(comparison.textContent).toContain('Keep the published theme');
    expect(comparison.querySelector<HTMLElement>('.aq-themed')?.style.getPropertyValue('--coglatas-color-action-primary-fill'))
      .toBe('#087B65');
    expect(button('aq-publish-target').disabled).toBe(true);
  });

  it('sends target replacement confirmation only after an explicit choice for the saved draft and reason', async () => {
    read.mockImplementation(path => path === 'survey-targets/target/question-draft'
      ? of({ revision: 4, questions: [{ field: fields[0], versionNo: 4 }] }) : readDefault(path));
    command.mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 409 })))
      .mockReturnValueOnce(of({ id: 'new-version' }));
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    select(harness, 'aq-campaign', 'campaign');
    select(harness, 'aq-target', 'target');
    const button = (name: string) => root.querySelector<HTMLButtonElement>(`[data-testid="${name}"]`)!;
    const confirmation = () => root.querySelector<HTMLInputElement>('[data-testid="aq-confirm-target-replacement"]');
    const reason = () => root.querySelector<HTMLInputElement>('[data-testid="aq-version-reason"]')!;
    const enterReason = (value: string) => {
      reason().value = value;
      reason().dispatchEvent(new Event('input'));
      harness.detectChanges();
    };

    button('aq-edit-target-questions').click();
    harness.detectChanges();
    enterReason('Change the rating');
    expect(confirmation()).toBeNull();
    button('aq-load-question-draft').click();
    harness.detectChanges();
    expect(confirmation()?.checked).toBe(false);
    expect(root.querySelector('app-aq-draft-question-card app-aq-common-question-row')).not.toBeNull();
    button('aq-question-properties').click();
    harness.detectChanges();
    expect(root.querySelector('app-aq-draft-inspector app-aq-question-settings')).not.toBeNull();
    confirmation()!.click();
    harness.detectChanges();
    enterReason('Update the rating');
    expect(confirmation()?.checked).toBe(false);
    button('aq-publish-target').click();
    expect(command).toHaveBeenLastCalledWith('POST', 'survey-targets/target/question-set-versions', {
      action: 'publish', expectedVersionNo: 3, expectedDraftRevision: 4, changeReason: 'Update the rating',
    });

    confirmation()!.click();
    harness.detectChanges();
    button('aq-publish-target').click();
    expect(command).toHaveBeenLastCalledWith('POST', 'survey-targets/target/question-set-versions', {
      action: 'publish', expectedVersionNo: 3, expectedDraftRevision: 4, changeReason: 'Update the rating',
      acceptIncompatiblePublication: true,
    });
    harness.detectChanges();
    expect(confirmation()).toBeNull();
  });

  it('requires explicit correction mode before publishing a compatibility mapping', async () => {
    command.mockReturnValue(of({ id: 'new-version' }));
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    select(harness, 'aq-common-form', 'form');
    select(harness, 'aq-form-version', 'version');

    root.querySelector<HTMLInputElement>('[data-testid="aq-compatible-correction"]')!.click();
    harness.detectChanges();
    const publish = root.querySelector<HTMLButtonElement>('[data-testid="aq-publish-common"]')!;
    expect(publish.disabled).toBe(true);
    const reason = root.querySelector<HTMLInputElement>('[data-testid="aq-version-reason"]')!;
    reason.value = 'Typographic correction';
    reason.dispatchEvent(new Event('input'));
    harness.detectChanges();
    expect(publish.disabled).toBe(false);
    publish.click();
    expect(command.mock.calls[0][2].compatibility).toEqual([
      { previousFieldKey: 'first', fieldKey: 'first' },
      { previousFieldKey: 'second', fieldKey: 'second' },
    ]);
  });

  it('explains why an explicit correction with a changed answer contract cannot publish', async () => {
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    select(harness, 'aq-common-form', 'form');
    select(harness, 'aq-form-version', 'version');

    const correction = root.querySelector<HTMLInputElement>('[data-testid="aq-compatible-correction"]')!;
    correction.click();
    const reason = root.querySelector<HTMLInputElement>('[data-testid="aq-version-reason"]')!;
    reason.value = 'Changed question';
    reason.dispatchEvent(new Event('input'));
    harness.detectChanges();
    const publish = root.querySelector<HTMLButtonElement>('[data-testid="aq-publish-common"]')!;
    expect(publish.disabled).toBe(false);
    root.querySelector<HTMLButtonElement>('[data-testid="aq-question-duplicate"]')!.click();
    harness.detectChanges();

    expect(publish.disabled).toBe(true);
    expect(root.textContent).toContain('回答条件が変わっています');
    expect(command).not.toHaveBeenCalled();
    correction.click();
    harness.detectChanges();
    expect(publish.disabled).toBe(false);
  });

  it('prevents invalid text constraints from publishing and keeps the question key on a valid edit', async () => {
    command.mockReturnValue(of({ id: 'new-version' }));
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    select(harness, 'aq-common-form', 'form');
    select(harness, 'aq-form-version', 'version');
    const row = root.querySelector('app-aq-common-question-row')!;
    const label = row.querySelector<HTMLInputElement>('input[type="text"]')!;
    expect(label.maxLength).toBe(1000);
    label.value = 'Updated question';
    label.dispatchEvent(new Event('input'));
    harness.detectChanges();
    root.querySelector<HTMLButtonElement>('[data-testid="aq-question-properties"]')!.click();
    harness.detectChanges();
    const widget = root.querySelector('app-aq-draft-inspector app-aq-question-settings')!;
    widget.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    const update = (setting: string, value: string) => {
      const input = widget.querySelector<HTMLInputElement>(`[data-setting="${setting}"]`)!;
      input.value = value;
      input.dispatchEvent(new Event('input'));
      harness.detectChanges();
    };
    update('minLength', '5');
    update('maxLength', '3');
    const publish = root.querySelector<HTMLButtonElement>('[data-testid="aq-publish-common"]')!;
    expect(publish.disabled).toBe(true);
    expect(command).not.toHaveBeenCalled();

    update('maxLength', '10');
    expect(publish.disabled).toBe(false);
    publish.click();
    const [, , request] = command.mock.calls[0];
    expect(request.fields[0]).toMatchObject({
      fieldKey: 'first', label: 'Updated question', required: false, constraints: { minLength: 5, maxLength: 10 },
    });
    expect(fields[0].constraints).toBeUndefined();
  });

  it('follows each management list cursor at page 26 and retains prior selections', async () => {
    const paths = {
      presentations: 'events/event/presentations',
      forms: 'forms',
      campaigns: 'events/event/survey-campaigns',
      targets: 'survey-campaigns/campaign-1/targets',
      versions: 'forms/form-1/versions',
      approvals: 'events/event/feedback-invitations/approval-queue',
    };
    const rows = {
      presentations: (i: number) => ({ presentation: { id: `presentation-${i}`, title: `Talk ${i}` }, versionNo: 1 }),
      forms: (i: number) => ({ id: `form-${i}`, title: `Form ${i}`, versionNo: 1 }),
      campaigns: (i: number) => ({ id: `campaign-${i}`, formDefinitionId: 'form-1', published: false }),
      targets: (i: number) => ({ id: `target-${i}`, presentationId: `presentation-${i}`, versionNo: 1,
        settings: { enabled: true, resultsStopped: false } }),
      versions: (i: number) => ({ id: `version-${i}`, versionNo: i, state: 'published' }),
      approvals: (i: number) => ({ invitation: { id: `approval-${i}`, versionNo: 1 }, presentationLabel: `Approval ${i}` }),
    };
    const lists = Object.keys(paths) as (keyof typeof paths)[];
    read.mockImplementation((path, params) => {
      const list = lists.find(key => paths[key] === path);
      if (!list) return readDefault(path);
      if (params?.['cursor'] === `${list}-cursor`) return of({ items: [rows[list](26)] });
      return of({ items: Array.from({ length: 25 }, (_, i) => rows[list](i + 1)), nextCursor: `${list}-cursor` });
    });

    const harness = await RouterTestingHarness.create('/manage/event');
    select(harness, 'aq-campaign', 'campaign-1');
    select(harness, 'aq-target', 'target-1');
    expect(harness.routeNativeElement!.textContent).not.toContain('Talk 26');
    for (const list of lists) {
      const button = more(harness, list)!;
      expect(button.disabled).toBe(false);
      button.click();
      harness.detectChanges();
      expect(read).toHaveBeenCalledWith(paths[list], {
        cursor: `${list}-cursor`, ...(list === 'forms' ? { eventId: 'event' } : {}),
      });
      expect(more(harness, list)).toBeNull();
    }

    const root = harness.routeNativeElement!;
    expect(root.textContent).toContain('Talk 26');
    expect(root.textContent).toContain('Form 26');
    expect(root.textContent).toContain('Approval 26');
    for (const [id, prefix] of [['aq-campaign', 'campaign'], ['aq-common-form', 'form'], ['aq-target', 'target']]) {
      const control = root.querySelector<HTMLSelectElement>(`[data-testid="${id}"]`)!;
      expect(control.value).toBe(`${prefix}-1`);
      expect(Array.from(control.options, option => option.value)).toContain(`${prefix}-26`);
    }
    expect(root.querySelector('[data-testid="aq-form-version"] option[value="version-26"]')).not.toBeNull();
  });

  it('ignores an old event page after navigation and sends only one request for a pending cursor', async () => {
    const pending = new Subject<{ items: { presentation: { id: string; title: string }; versionNo: number }[] }>();
    read.mockImplementation((path, params) => {
      if (path !== 'events/event/presentations') return readDefault(path);
      return params?.['cursor'] ? pending : of({
        items: [{ presentation: { id: 'old', title: 'Previous event talk' }, versionNo: 1 }], nextCursor: 'previous',
      });
    });
    const harness = await RouterTestingHarness.create('/manage/event');
    const button = more(harness, 'presentations')!;
    button.click();
    button.click();
    harness.detectChanges();
    expect(button.disabled).toBe(true);
    expect(read.mock.calls.filter(([, params]) => params?.['cursor'] === 'previous')).toHaveLength(1);

    await harness.navigateByUrl('/manage/other');
    pending.next({ items: [{ presentation: { id: 'late', title: 'Late previous event talk' }, versionNo: 1 }] });
    pending.complete();
    harness.detectChanges();
    expect(harness.routeNativeElement!.textContent).not.toContain('event talk');
    expect(more(harness, 'presentations')).toBeNull();
  });

  it('keeps filtered pages and the active target across list and grid views and discards stale results', async () => {
    const baseline = { presentation: { id: 'baseline-talk', title: 'Unfiltered presentation' }, versionNo: 1 };
    const poster = { presentation: { id: 'title-match', title: 'Poster session' }, versionNo: 1 };
    const venue = { presentation: { id: 'venue-match', title: 'Opening', venue: 'Poster venue' }, versionNo: 1 };
    const firstPage = [poster, ...Array.from({ length: 24 }, (_, index) => ({
      presentation: { id: 'matching-' + index, title: 'Poster ' + index }, versionNo: 1,
    }))];
    const late = new Subject<{ items: typeof poster[] }>();
    let denied = false;
    read.mockImplementation((path, params) => {
      switch (path) {
        case 'events/event/presentations':
          if (denied) return throwError(() => new HttpErrorResponse({ status: 404 }));
          if (params?.['search'] === 'old') return late;
          if (params?.['cursor'] === 'poster-cursor') return of({ items: [venue] });
          if (params?.['search'] === 'Poster') return of({ items: firstPage, nextCursor: 'poster-cursor' });
          return of({ items: [baseline] });
        case 'events/event/survey-campaigns':
          return of({ items: [{ id: 'campaign', eventId: 'event', formDefinitionId: 'form', versionNo: 1 }] });
        case 'survey-campaigns/campaign/targets':
          return of({ items: [{ id: 'target', campaignId: 'campaign', presentationId: baseline.presentation.id, versionNo: 1,
            settings: { enabled: true, resultsStopped: false } }] });
        default:
          return readDefault(path);
      }
    });
    const harness = await RouterTestingHarness.create('/manage/event');
    select(harness, 'aq-campaign', 'campaign');
    select(harness, 'aq-target', 'target');
    const root = harness.routeNativeElement!;
    const rows = () => root.querySelector('[data-testid="aq-presentation-list"]')!;
    const listView = root.querySelector<HTMLButtonElement>('[data-testid="aq-presentation-list-view"]')!;
    const gridView = root.querySelector<HTMLButtonElement>('[data-testid="aq-presentation-grid-view"]')!;
    const input = root.querySelector<HTMLInputElement>('[data-testid="aq-presentation-search"]')!;
    const search = (value: string) => {
      input.value = value;
      input.dispatchEvent(new Event('input'));
      input.form!.dispatchEvent(new Event('submit', { cancelable: true }));
      harness.detectChanges();
    };

    search('old');
    search(' Poster ');
    expect(read).toHaveBeenCalledWith('events/event/presentations', { search: 'Poster' });
    expect(rows().textContent).toContain('Poster session');
    expect(rows().textContent).not.toContain('Unfiltered presentation');
    const posterLink = rows().querySelector<HTMLAnchorElement>('a')!;
    const calls = read.mock.calls.length;
    expect(listView.getAttribute('aria-pressed')).toBe('true');
    expect(gridView.getAttribute('aria-pressed')).toBe('false');
    gridView.focus();
    gridView.click();
    harness.detectChanges();
    expect(document.activeElement).toBe(gridView);
    expect(gridView.getAttribute('aria-pressed')).toBe('true');
    expect(listView.getAttribute('aria-pressed')).toBe('false');
    expect(rows()).toBeNull();
    const grid = presentationGrid(harness);
    expect(grid.gridOptions.domLayout).toBe('normal');
    expect(grid.pagination).toBe(false);
    expect(root.querySelector('[data-testid="app-data-grid-page-limit"]')).toBeNull();
    expect(grid.rows).toHaveLength(25);
    expect(grid.rows[0].id).toBe(poster.presentation.id);
    expect(posterLink.getAttribute('href')).toBe('/aq/feedback/title-match');
    expect(read.mock.calls).toHaveLength(calls);

    more(harness, 'presentations')!.click();
    harness.detectChanges();
    expect(read).toHaveBeenCalledWith('events/event/presentations', { search: 'Poster', cursor: 'poster-cursor' });
    expect(grid.rows).toHaveLength(26);
    expect(grid.rows.at(-1)?.presentation.venue).toBe('Poster venue');
    expect(root.querySelector<HTMLSelectElement>('[data-testid="aq-target"]')?.value).toBe('target');
    listView.click();
    harness.detectChanges();
    expect(root.querySelector('[data-testid="aq-presentation-grid"]')).toBeNull();
    expect(rows().textContent).toContain('Poster venue');
    expect(more(harness, 'presentations')).toBeNull();

    late.next({ items: [{ presentation: { id: 'late', title: 'Late presentation' }, versionNo: 1 }] });
    late.complete();
    harness.detectChanges();
    expect(rows().textContent).not.toContain('Late presentation');
    root.querySelector<HTMLButtonElement>('[data-testid="aq-presentation-search-clear"]')!.click();
    harness.detectChanges();
    expect(rows().textContent).toContain('Unfiltered presentation');
    expect(root.querySelector<HTMLSelectElement>('[data-testid="aq-target"]')?.value).toBe('target');

    search('Poster');
    const refresh = root.querySelector<HTMLButtonElement>('[data-testid="aq-refresh-management"]')!;
    denied = true;
    refresh.click();
    harness.detectChanges();
    expect(root.querySelector('[data-testid="aq-presentation-list"]')).toBeNull();
    expect(root.querySelector('[data-testid="aq-target"]')).toBeNull();
    denied = false;
    refresh.click();
    harness.detectChanges();
    expect(root.querySelector<HTMLInputElement>('[data-testid="aq-presentation-search"]')?.value).toBe('');
    expect(root.querySelector('[data-testid="aq-presentation-list"]')?.textContent).toContain('Unfiltered presentation');
  });

  it('keeps a later campaign and target after link rotation and clears the link when the target changes', async () => {
    const campaign = { id: 'campaign-later', eventId: 'event', formDefinitionId: 'form', versionNo: 2 };
    const target = { id: 'target-later', campaignId: campaign.id, presentationId: 'talk-later', versionNo: 3,
      settings: { enabled: true, resultsStopped: false } };
    const firstTarget = { ...target, id: 'target-first', presentationId: 'talk-first' };
    let failedTargetRefresh = false;
    read.mockImplementation((path, params) => {
      switch (path) {
        case 'events/event/survey-campaigns':
          return params?.['cursor'] ? of({ items: [campaign] }) : of({
            items: [{ ...campaign, id: 'campaign-first' }], nextCursor: 'campaign-next',
          });
        case 'survey-campaigns/campaign-later':
          return of(campaign);
        case 'survey-campaigns/campaign-later/targets':
          return params?.['cursor'] ? of({ items: [target] }) : of({ items: [firstTarget], nextCursor: 'target-next' });
        case 'survey-campaigns/campaign-later/qr-share':
          return params?.['targetId'] === target.id ? share() : throwError(() => new HttpErrorResponse({ status: 404 }));
        case 'survey-targets/target-later':
          return failedTargetRefresh ? throwError(() => new HttpErrorResponse({ status: 500 }))
            : of({ ...target, versionNo: 4 });
        default:
          return readDefault(path);
      }
    });
    command.mockReturnValue(of({ entryRef: 'rotated-reference' }));

    const harness = await RouterTestingHarness.create('/manage/event');
    more(harness, 'campaigns')!.click();
    harness.detectChanges();
    select(harness, 'aq-campaign', campaign.id);
    more(harness, 'targets')!.click();
    harness.detectChanges();
    select(harness, 'aq-target', target.id);
    const root = harness.routeNativeElement!;
    root.querySelector<HTMLButtonElement>('[data-testid="aq-rotate-target"]')!.click();
    harness.detectChanges();
    await harness.fixture.whenStable();

    expect(command).toHaveBeenCalledWith('POST', 'survey-targets/target-later/public-code/rotate', { expectedVersionNo: 3 });
    expect(read).toHaveBeenCalledWith('survey-campaigns/campaign-later');
    expect(read).toHaveBeenCalledWith('survey-targets/target-later');
    expect(root.querySelector<HTMLSelectElement>('[data-testid="aq-target"]')?.value).toBe(target.id);
    expect(read).toHaveBeenCalledWith('survey-campaigns/campaign-later/qr-share', { targetId: target.id });
    expect(root.querySelector<HTMLInputElement>('app-aq-qr-share input[type=url]')?.value).toBe(surveyUrl());

    more(harness, 'targets')!.click();
    harness.detectChanges();
    expect(root.querySelectorAll('[data-testid="aq-target"] option[value="target-later"]')).toHaveLength(1);
    select(harness, 'aq-target', firstTarget.id);
    expect(root.querySelector('app-aq-qr-share input[type=url]')).toBeNull();

    select(harness, 'aq-target', target.id);
    failedTargetRefresh = true;
    root.querySelector<HTMLButtonElement>('[data-testid="aq-refresh-management"]')!.click();
    harness.detectChanges();
    expect(root.querySelector('[role="alert"]')).not.toBeNull();
  });

  it('retries an unavailable approval page and clears loaded rows if access is denied', async () => {
    let attempts = 0;
    read.mockImplementation((path, params) => {
      if (path !== 'events/event/feedback-invitations/approval-queue') return readDefault(path);
      if (params?.['cursor']) {
        const status = ++attempts === 1 ? 503 : 404;
        return throwError(() => new HttpErrorResponse({ status }));
      }
      return of({
        items: [{ invitation: { id: 'first', versionNo: 1 }, presentationLabel: 'Protected assignment' }],
        nextCursor: 'approval-page',
      });
    });
    const harness = await RouterTestingHarness.create('/manage/event');
    expect(harness.routeNativeElement!.textContent).toContain('Protected assignment');
    more(harness, 'approvals')!.click();
    harness.detectChanges();
    expect(harness.routeNativeElement!.textContent).toContain('Protected assignment');
    more(harness, 'approvals')!.click();
    harness.detectChanges();
    expect(harness.routeNativeElement!.textContent).not.toContain('Protected assignment');
    expect(harness.routeNativeElement!.querySelector('[data-testid="aq-common-form"]')).not.toBeNull();
    expect(harness.routeNativeElement!.querySelector('[role="alert"]')).not.toBeNull();
    expect(more(harness, 'approvals')).toBeNull();
  });

  it('removes the protected event workspace when a presentation continuation loses event access', async () => {
    read.mockImplementation((path, params) => {
      if (path !== 'events/event/presentations') return readDefault(path);
      if (params?.['cursor']) return throwError(() => new HttpErrorResponse({ status: 404 }));
      return of({ items: [{ presentation: { id: 'talk', title: 'Protected talk' } }], nextCursor: 'talk-page' });
    });
    const harness = await RouterTestingHarness.create('/manage/event');
    expect(harness.routeNativeElement!.textContent).toContain('Protected talk');
    more(harness, 'presentations')!.click();
    harness.detectChanges();
    expect(harness.routeNativeElement!.textContent).not.toContain('Protected talk');
    expect(harness.routeNativeElement!.querySelector('[data-testid="aq-common-form"]')).toBeNull();
    expect(harness.routeNativeElement!.querySelector('[role="alert"]')).not.toBeNull();
  });
  it.each(['png', 'svg'])('downloads the published program QR as %s through the Event route', async format => {
    download.mockReturnValue(of(new Blob(['PNG'], { type: 'image/png' })));
    const objectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:aq-download');
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    try {
      const harness = await RouterTestingHarness.create('/manage/event');
      const button = () => [...harness.routeNativeElement!.querySelectorAll('button')]
        .find(item => item.textContent?.trim() === '発表一覧のQR画像を保存 ' + format.toUpperCase());
      expect(button()).toBeUndefined();
      programPublished = true;
      harness.routeNativeElement!.querySelector<HTMLButtonElement>('[data-testid="aq-refresh-management"]')!.click();
      harness.detectChanges();
      button()!.click();
      expect(download).toHaveBeenCalledExactlyOnceWith('events/event/program-code/qr-export', { format });
      expect(click).toHaveBeenCalledOnce();
    } finally {
      click.mockRestore();
      objectUrl.mockRestore();
    }
  });

  it('downloads a published Event program PDF in the selected A4 layout', async () => {
    download.mockReturnValue(of(new Blob(['%PDF-1.4'], { type: 'application/pdf' })));
    const objectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:aq-download');
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    try {
      const harness = await RouterTestingHarness.create('/manage/event');
      const root = harness.routeNativeElement!;
      expect(root.querySelector('[data-testid="aq-program-print"]')).toBeNull();

      programPublished = true;
      root.querySelector<HTMLButtonElement>('[data-testid="aq-refresh-management"]')!.click();
      harness.detectChanges();
      const layout = root.querySelector<HTMLSelectElement>('[data-testid="aq-program-print-layout"]')!;
      const button = root.querySelector<HTMLButtonElement>('[data-testid="aq-program-print"]')!;
      expect(layout.value).toBe('compact');
      button.click();
      expect(download).toHaveBeenLastCalledWith('events/event/program-code/qr-export', { format: 'pdf' });
      layout.value = 'poster';
      button.click();
      expect(download).toHaveBeenLastCalledWith('events/event/program-code/qr-export', { format: 'pdf', layout: 'poster' });
      expect(click).toHaveBeenCalledTimes(2);
    } finally {
      click.mockRestore();
      objectUrl.mockRestore();
    }
  });

  it('displays the selected campaign and target when their options load after creation', async () => {
    const campaign = { id: 'created-campaign', eventId: 'event', formDefinitionId: 'form',
      enabled: false, published: false, versionNo: 1 };
    const target = { id: 'created-target', campaignId: campaign.id, presentationId: 'presentation', versionNo: 1,
      settings: { enabled: true, resultsStopped: false } };
    const campaigns = new Subject<{ items: typeof campaign[] }>();
    const targets = new Subject<{ items: typeof target[] }>();
    let campaignCreated = false;
    let targetCreated = false;
    let campaignListLoaded = false;
    read.mockImplementation(path => {
      if (path === 'events/event/survey-campaigns') {
        if (campaignListLoaded) return of({ items: [campaign] });
        return campaignCreated ? campaigns : of({ items: [] });
      }
      if (path === 'survey-campaigns/' + campaign.id + '/targets') return targetCreated ? targets : of({ items: [] });
      return readDefault(path);
    });
    command.mockImplementation((_method, path) => {
      if (path === 'events/event/survey-campaigns') {
        campaignCreated = true;
        return of(campaign);
      }
      targetCreated = true;
      return of(target);
    });

    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    const getButton = (name: string) => Array.from(root.querySelectorAll('button'))
      .find(button => button.textContent?.trim() === name)!;
    const choose = (label: string, value: string) => {
      const control = Array.from(root.querySelectorAll('label')).find(item =>
        item.firstChild?.textContent?.trim() === label)!.querySelector('select')!;
      control.value = value;
      control.dispatchEvent(new Event('change'));
      harness.detectChanges();
    };
    select(harness, 'aq-common-form', 'form');
    getButton('このフォームでアンケートを作る').click();
    harness.detectChanges();
    campaignListLoaded = true;
    campaigns.next({ items: [campaign] });
    campaigns.complete();
    harness.detectChanges();
    expect(root.querySelector<HTMLSelectElement>('[data-testid="aq-campaign"]')?.value).toBe(campaign.id);

    choose('割り当て先の発表', 'presentation');
    choose('共通フォーム公開版', 'version');
    getButton('発表に割り当てる').click();
    harness.detectChanges();
    targets.next({ items: [target] });
    targets.complete();
    harness.detectChanges();
    expect(root.querySelector<HTMLSelectElement>('[data-testid="aq-target"]')?.value).toBe(target.id);
  });

  it('downloads a campaign PDF in the selected layout in either display language without filtering by the selected target', async () => {
    download.mockReturnValue(of(new Blob(['%PDF-1.4'], { type: 'application/pdf' })));
    const objectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:aq-download');
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const i18n = TestBed.inject(I18nService);
    const originalLocale = i18n.locale();
    i18n.setLocale('en');
    try {
      const harness = await RouterTestingHarness.create('/manage/event');
      select(harness, 'aq-campaign', 'campaign');
      select(harness, 'aq-target', 'target');
      const root = harness.routeNativeElement!;
      const layout = root.querySelector<HTMLSelectElement>('[data-testid="aq-batch-print-layout"]')!;
      const button = [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === 'Download batch QR PDF')!;
      expect(layout.closest('label')?.textContent).toContain('Batch QR print layout');
      expect(layout.options[1].textContent).toBe('One large QR code per A4 page');
      expect(root.textContent).toContain('QR image PNG');
      expect(layout.value).toBe('compact');
      button.click();
      expect(download).toHaveBeenLastCalledWith('survey-campaigns/campaign/qr-export', { format: 'pdf' });
      harness.detectChanges();
      expect(root.querySelector('[role=status][lang=en]')?.textContent).toBe('Saved the QR file.');

      i18n.setLocale('ja');
      harness.detectChanges();
      expect(button.textContent?.trim()).toBe('一括印刷用PDF');
      expect(root.querySelector('[role=status][lang=ja]')?.textContent).toBe('QR資料を保存しました。');
      expect(layout.options[1].textContent).toBe('A4 1ページに1件（大判QR）');
      layout.value = 'poster';
      button.click();
      expect(download).toHaveBeenLastCalledWith('survey-campaigns/campaign/qr-export', { format: 'pdf', layout: 'poster' });
      expect(click).toHaveBeenCalledTimes(2);
    } finally {
      i18n.setLocale(originalLocale);
      click.mockRestore();
      objectUrl.mockRestore();
    }
  });

  it('downloads only the explicitly reviewed QR PDF target IDs across authorized page loads', async () => {
    const list = 'survey-campaigns/campaign/targets';
    const target = (id: string) => ({ id, presentationId: id + '-presentation', campaignId: 'campaign',
      versionNo: 1, settings: { enabled: true, resultsStopped: false } });
    const first = target('first');
    const omitted = target('omitted');
    const later = target('later');
    read.mockImplementation((path, params) => {
      if (path === list) return params?.['cursor']
        ? of({ items: [later] }) : of({ items: [first, omitted], nextCursor: 'page-two' });
      if (path === 'events/event/presentations') return of({ items: [first, omitted, later].map(item => ({
        presentation: { id: item.presentationId, title: item.id + ' presentation' }, versionNo: 1,
      })) });
      return readDefault(path);
    });
    download.mockReturnValue(of(new Blob(['%PDF-1.4'], { type: 'application/pdf' })));
    const objectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:aq-download');
    const save = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    try {
      const harness = await RouterTestingHarness.create('/manage/event');
      select(harness, 'aq-campaign', 'campaign');
      const root = harness.routeNativeElement!;
      const check = (id: string) =>
        root.querySelector<HTMLInputElement>(`[data-testid=aq-selected-qr-target][value=${id}]`);
      const click = (id: string) => {
        root.querySelector<HTMLButtonElement>(`[data-testid=${id}]`)!.click();
        harness.detectChanges();
      };
      expect(check('later')).toBeNull();
      check('first')!.click();
      harness.detectChanges();
      click('aq-more-targets');
      expect(check('first')?.checked).toBe(true);
      expect(read).toHaveBeenCalledWith(list, { cursor: 'page-two' });
      check('later')!.click();
      harness.detectChanges();

      const layout = root.querySelector<HTMLSelectElement>('[data-testid=aq-batch-print-layout]')!;
      layout.value = 'poster';
      click('aq-review-selected-qr');
      const reviewed = () => [...root.querySelectorAll('[data-testid=aq-selected-qr-review] li')]
        .map(item => item.textContent?.trim());
      expect(reviewed()).toEqual(['first presentation', 'later presentation']);
      expect(download).not.toHaveBeenCalled();
      click('aq-cancel-selected-qr');
      expect(download).not.toHaveBeenCalled();
      expect(check('omitted')?.checked).toBe(false);
      expect(check('later')?.checked).toBe(true);
      click('aq-review-selected-qr');
      layout.value = 'compact';
      click('aq-confirm-selected-qr');
      expect(download).toHaveBeenCalledExactlyOnceWith('survey-campaigns/campaign/qr-export/selected',
        { targetIds: ['first', 'later'], layout: 'poster' });
      expect(save).toHaveBeenCalledOnce();
    } finally {
      save.mockRestore();
      objectUrl.mockRestore();
    }
  });

  it('clears selected QR PDF intent on campaign or protected scope changes and discards a late PDF', async () => {
    const target = (id: string, campaignId: string) => ({ id, presentationId: 'presentation', campaignId,
      versionNo: 1, settings: { enabled: true, resultsStopped: false } });
    read.mockImplementation(path => {
      if (path === 'events/event/survey-campaigns') return of({ items: ['campaign', 'other'].map(id => ({
        id, eventId: 'event', formDefinitionId: 'form', enabled: true, published: true, versionNo: 1,
      })) });
      if (path === 'survey-campaigns/campaign/targets') return of({ items: [target('first', 'campaign')] });
      if (path === 'survey-campaigns/other/targets') return of({ items: [target('second', 'other')] });
      return readDefault(path);
    });
    const response = new Subject<Blob>();
    download.mockReturnValue(response);
    const save = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    try {
      const harness = await RouterTestingHarness.create('/manage/event');
      select(harness, 'aq-campaign', 'campaign');
      const root = harness.routeNativeElement!;
      const check = () => root.querySelector<HTMLInputElement>('[data-testid=aq-selected-qr-target]')!;
      const review = () => {
        check().click();
        harness.detectChanges();
        root.querySelector<HTMLButtonElement>('[data-testid=aq-review-selected-qr]')!.click();
        harness.detectChanges();
      };
      review();
      select(harness, 'aq-campaign', 'other');
      expect(root.querySelector('[data-testid=aq-selected-qr-review]')).toBeNull();
      expect(check().value).toBe('second');
      expect(check().checked).toBe(false);
      expect(download).not.toHaveBeenCalled();

      review();
      clearSelectedQr();
      harness.detectChanges();
      expect(root.querySelector('[data-testid=aq-selected-qr-review]')).toBeNull();
      expect(check().checked).toBe(false);
      review();
      root.querySelector<HTMLButtonElement>('[data-testid=aq-confirm-selected-qr]')!.click();
      expect(download).toHaveBeenCalledExactlyOnceWith('survey-campaigns/other/qr-export/selected',
        { targetIds: ['second'], layout: 'compact' });
      clearSelectedQr();
      response.next(new Blob(['%PDF-1.4'], { type: 'application/pdf' }));
      response.complete();
      harness.detectChanges();
      expect(save).not.toHaveBeenCalled();
      expect(check().checked).toBe(false);
    } finally {
      save.mockRestore();
    }
  });

  it('shares only the selected survey target and replaces the old QR after a successful rotation', async () => {
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement as HTMLElement;
    const distribution = () => root.querySelector('#aq-management-distribution')!.closest('section')!;
    const findButton = (text: string) => Array.from(distribution().querySelectorAll('button'))
      .find(button => button.textContent?.includes(text))!;
    function choose(value: string): void {
      const control = Array.from(distribution().querySelectorAll('select'))
        .find(select => Array.from(select.options).some(option => option.value === value))!;
      control.value = value;
      control.dispatchEvent(new Event('change'));
      harness.detectChanges();
    }
    expect(root.querySelector('app-aq-qr-share')).toBeNull();
    choose('campaign');
    expect(findButton('QR画像 PNG').disabled).toBe(true);
    expect(root.querySelector('app-aq-qr-share')).toBeNull();
    choose('target');
    await harness.fixture.whenStable();
    harness.detectChanges();
    expect(findButton('QR画像 PNG').disabled).toBe(false);
    expect(root.querySelector<HTMLInputElement>('app-aq-qr-share input[type=url]')?.value).toBe(surveyUrl());
    expect(read).toHaveBeenCalledWith('survey-campaigns/campaign/qr-share', { targetId: 'target' });

    const rotation = new Subject<unknown>();
    command.mockReturnValueOnce(rotation);
    findButton('回答リンクを発行または更新').click();
    harness.detectChanges();
    expect(command).toHaveBeenCalledWith('POST', 'survey-targets/target/public-code/rotate', { expectedVersionNo: 3 });
    expect(findButton('QR画像 PNG').disabled).toBe(true);
    expect(root.querySelector('app-aq-qr-share input[type=url]')).toBeNull();
    shareCode = 'b';
    rotation.next({ entryRef: 'b'.repeat(64) });
    rotation.complete();
    await harness.fixture.whenStable();
    harness.detectChanges();
    expect(root.querySelector<HTMLInputElement>('app-aq-qr-share input[type=url]')?.value).toBe(surveyUrl());
    expect(root.querySelector<HTMLInputElement>('app-aq-qr-share input[type=url]')?.value).not.toBe('https://example.test/app/aq/surveys/' + 'a'.repeat(64));
  });


  it('sends an explicit uncapped campaign setting and withholds the editor for unresolved target history', async () => {
    command.mockReturnValue(of({}));
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement as HTMLElement;
    function select(value: string) {
      const selectElement = root.querySelector(`option[value="${value}"]`)!.parentElement as HTMLSelectElement;
      selectElement.value = value;
      selectElement.dispatchEvent(new Event('change'));
      harness.detectChanges();
    }
    select('campaign');
    select('target');
    const limitControls = root.querySelectorAll<HTMLInputElement>('form input[min="0"]');
    expect(limitControls).toHaveLength(1);
    expect(limitControls[0].value).toBe('5');
    expect(root.textContent).toContain('過去の受付件数の確認が完了するまで');
    expect(root.textContent).toContain('受付済みの累計（無効化・消去済みを含む） 9007199254740993件');
    expect(root.textContent).not.toContain('107件');

    limitControls[0].value = '';
    limitControls[0].form!.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(command).toHaveBeenCalledExactlyOnceWith('PATCH', 'survey-campaigns/campaign', {
      expectedVersionNo: 2, responseCapacity: { limit: null },
    });
  });

  it.each([
    ['この発表の回答受付を停止', 'receptionStopped'],
    ['この割り当ての結果閲覧を停止', 'resultsStopped'],
  ])('saves %s independently of the other target settings', async (label, setting) => {
    command.mockReturnValue(of({}));
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement as HTMLElement;
    for (const value of ['campaign', 'target']) {
      const control = root.querySelector(`option[value="${value}"]`)!.parentElement as HTMLSelectElement;
      control.value = value;
      control.dispatchEvent(new Event('change'));
      harness.detectChanges();
    }
    const stop = [...root.querySelectorAll<HTMLButtonElement>('button')]
      .find(button => button.textContent?.includes(label));
    expect(stop).toBeDefined();
    stop!.click();
    expect(command).toHaveBeenCalledExactlyOnceWith('PATCH', 'survey-targets/target', {
      expectedVersionNo: 3, [setting]: true,
    });
  });

  it('uses the current presentation result version and clears settings on scope denial', async () => {
    read.mockImplementation(path => {
      if (path === 'events/event/presentations') {
        return of({ items: [
          { presentation: { id: 'presentation', title: 'Scoped presentation' }, versionNo: 1 },
          { presentation: { id: 'denied', title: 'Restricted presentation' }, versionNo: 1 },
        ] });
      }
      if (path === 'presentations/presentation/feedback-settings') {
        return of({ resultsStopped: false, effectiveResultsStopped: true, versionNo: 7 });
      }
      if (path === 'presentations/denied/feedback-settings') return throwError(() => ({ httpStatus: 404 }));
      return readDefault(path);
    });
    command.mockReturnValue(of({ resultsStopped: true, effectiveResultsStopped: true, versionNo: 8 }));
    const harness = await RouterTestingHarness.create('/manage/event');
    const panel = harness.routeNativeElement!.querySelector('[data-testid="aq-presentation-results"]')!;
    const action = (label: string) => [...panel.querySelectorAll<HTMLButtonElement>('button')]
      .find(button => button.textContent?.includes(label));

    select(harness, 'aq-presentation-results-selection', 'presentation');
    expect(panel.textContent).toContain('イベント全体の停止が適用されています');
    action('発表全体の結果閲覧を停止')!.click();
    harness.detectChanges();
    expect(command).toHaveBeenCalledExactlyOnceWith('PATCH', 'presentations/presentation/feedback-settings', {
      expectedVersionNo: 7, resultsStopped: true,
    });
    expect(action('発表全体の結果閲覧を再開')).toBeDefined();

    select(harness, 'aq-presentation-results-selection', 'denied');
    expect(panel.querySelector('[role="alert"]')?.textContent).toContain('結果閲覧設定を確認できませんでした');
    expect(action('発表全体の結果閲覧を再開')).toBeUndefined();
  });

  it('keeps cleared presentation result settings after an older read completes', async () => {
    const delayed = new Subject<unknown>();
    read.mockImplementation(path => path === 'presentations/presentation/feedback-settings' ? delayed : readDefault(path));
    const harness = await RouterTestingHarness.create('/manage/event');
    select(harness, 'aq-presentation-results-selection', 'presentation');
    select(harness, 'aq-presentation-results-selection', '');
    delayed.next({ resultsStopped: true, effectiveResultsStopped: true, versionNo: 7 });
    harness.detectChanges();
    expect(harness.routeNativeElement!.querySelector('[data-testid="aq-presentation-results"]')!.textContent)
      .not.toContain('発表全体の結果閲覧を再開');
  });

  it('clears presentation result controls when a new search or clearing it replaces the directory', async () => {
    const delayed = new Subject<unknown>();
    const poster = { presentation: { id: 'poster', title: 'Poster' }, versionNo: 1 };
    read.mockImplementation((path, params) => {
      if (path === 'events/event/presentations' && params?.['search'] === 'Poster') {
        return of({ items: [poster] });
      }
      if (path === 'presentations/presentation/feedback-settings') {
        return of({ resultsStopped: false, effectiveResultsStopped: false, versionNo: 7 });
      }
      if (path === 'presentations/poster/feedback-settings') return delayed;
      return readDefault(path);
    });
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    const resultPanel = () => root.querySelector('[data-testid="aq-presentation-results"]')!;
    const resultSelection = () => root.querySelector<HTMLSelectElement>('[data-testid="aq-presentation-results-selection"]')!;
    select(harness, 'aq-presentation-results-selection', 'presentation');
    expect(resultPanel().querySelector('button')).not.toBeNull();

    const search = root.querySelector<HTMLInputElement>('[data-testid="aq-presentation-search"]')!;
    search.value = 'Poster';
    search.dispatchEvent(new Event('input'));
    search.form!.dispatchEvent(new Event('submit', { cancelable: true }));
    harness.detectChanges();
    expect(resultSelection().value).toBe('');
    expect(resultPanel().querySelector('button')).toBeNull();

    select(harness, 'aq-presentation-results-selection', 'poster');
    root.querySelector<HTMLButtonElement>('[data-testid="aq-presentation-search-clear"]')!.click();
    delayed.next({ resultsStopped: true, effectiveResultsStopped: true, versionNo: 8 });
    harness.detectChanges();
    expect(resultSelection().value).toBe('');
    expect(resultPanel().querySelector('button')).toBeNull();
    expect(command).not.toHaveBeenCalled();
  });

  it('displays only the authorized report count for the selected target and clears protected state', async () => {
    const firstTarget = { id: 'first-target', campaignId: 'campaign', presentationId: 'presentation', versionNo: 3,
      settings: { enabled: true, resultsStopped: false } };
    const secondTarget = { ...firstTarget, id: 'second-target' };
    const stoppedTarget = { ...firstTarget, id: 'stopped-target', settings: { ...firstTarget.settings, resultsStopped: true } };
    const first = new Subject<{ unresolvedReportCount: number }>();
    const second = new Subject<{ unresolvedReportCount: number }>();
    const denied = { ...firstTarget, id: 'denied-target' };
    const countPath = (id: string) => 'presentations/presentation/survey-targets/' + id + '/feedback-report-count';
    read.mockImplementation(path => {
      if (path === 'survey-campaigns/campaign/targets') return of({ items: [firstTarget, secondTarget, denied, stoppedTarget] });
      if (path === countPath(firstTarget.id)) return first;
      if (path === countPath(secondTarget.id)) return second;
      if (path === countPath(denied.id)) return throwError(() => new HttpErrorResponse({ status: 404 }));
      return readDefault(path);
    });

    const harness = await RouterTestingHarness.create('/manage/event');
    const count = () => harness.routeNativeElement!.querySelector('[data-testid="aq-target-report-count"]')?.textContent?.trim();
    select(harness, 'aq-campaign', 'campaign');
    select(harness, 'aq-target', firstTarget.id);
    first.next({ unresolvedReportCount: 2 });
    harness.detectChanges();
    expect(count()).toMatch(/2$/);
    clearReportCount();
    harness.detectChanges();
    expect(count()).toBeUndefined();

    select(harness, 'aq-target', secondTarget.id);
    first.next({ unresolvedReportCount: 99 });
    harness.detectChanges();
    expect(count()).toBeUndefined();
    second.next({ unresolvedReportCount: 0 });
    harness.detectChanges();
    expect(count()).toMatch(/0$/);

    select(harness, 'aq-target', denied.id);
    expect(count()).toBeUndefined();
    select(harness, 'aq-target', stoppedTarget.id);
    expect(count()).toBeUndefined();
    expect(read).not.toHaveBeenCalledWith(countPath(stoppedTarget.id));
  });

  it('edits reception in the Event time zone and saves an inherited target boundary', async () => {
    command.mockReturnValue(of({}));
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement as HTMLElement;
    const eventForm = root.querySelector<HTMLFormElement>('[data-testid="aq-event-reception-window"]')!;
    const eventFields = eventForm.querySelectorAll('input');
    expect(eventFields[0].value).toBe('2026-11-29T09:00:00+09:00');
    eventFields[0].value = '2026-11-29T09:00:00+08:00';
    eventForm.dispatchEvent(new Event('submit', { cancelable: true }));
    harness.detectChanges();
    expect(command).not.toHaveBeenCalled();
    const eventError = eventForm.querySelector<HTMLElement>('[role=alert]')!;
    expect(eventFields[0].getAttribute('aria-invalid')).toBe('true');
    expect(eventFields[0].getAttribute('aria-describedby')).toBe('aq-event-reception-hint ' + eventError.id);
    expect(eventFields[1].getAttribute('aria-invalid')).toBeNull();
    expect(eventFields[1].getAttribute('aria-describedby')).toBe('aq-event-reception-hint');

    for (const value of ['campaign', 'target']) {
      const control = root.querySelector(`option[value="${value}"]`)!.parentElement as HTMLSelectElement;
      control.value = value;
      control.dispatchEvent(new Event('change'));
      harness.detectChanges();
    }
    const targetForm = root.querySelector<HTMLFormElement>('[data-testid="aq-target-reception-window"]')!;
    const targetFields = targetForm.querySelectorAll('input');
    expect(targetFields[0].value).toBe('');
    expect(targetForm.querySelector('time')?.textContent).toContain('2026-11-29T09:00:00+09:00');
    expect(targetFields[0].getAttribute('aria-invalid')).toBeNull();
    targetFields[0].value = '2026-11-29T15:00:00+09:00';
    targetFields[1].value = '2026-11-29T14:00:00+09:00';
    targetForm.dispatchEvent(new Event('submit', { cancelable: true }));
    harness.detectChanges();
    expect(command).not.toHaveBeenCalled();
    const targetError = targetForm.querySelector<HTMLElement>('[role=alert]')!;
    expect(targetError.id).toBe('aq-target-reception-error');
    for (const field of targetFields) {
      expect(field.getAttribute('aria-invalid')).toBe('true');
      expect(field.getAttribute('aria-describedby')).toBe('aq-target-reception-hint ' + targetError.id);
    }
    expect(eventForm.querySelector('[role=alert]')).toBeNull();
    expect(eventFields[0].getAttribute('aria-invalid')).toBeNull();

    targetFields[0].value = '';
    targetFields[1].value = '2026-11-29T16:00:00+09:00';
    targetForm.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(command).toHaveBeenCalledExactlyOnceWith('PATCH', 'survey-targets/target', {
      expectedVersionNo: 3, startAt: null, endAt: '2026-11-29T16:00:00+09:00',
    });
    harness.detectChanges();
    expect(root.querySelector('#aq-target-reception-error')).toBeNull();
    expect(root.querySelector('[data-testid="aq-target-reception-window"] input[aria-invalid]')).toBeNull();
  });

  it('persists explicit public-field choices and only lets an existing restricted name field be removed', async () => {
    const settings = { nameMode: 'anonymous', publicFields: ['title', 'presenterNames'], programTargets: [],
      programPublished: false, receptionStopped: false, resultsStopped: false, accountBindingAllowed: false, timeZone: 'Asia/Tokyo' };
    read.mockImplementation(path => path === 'events/event/feedback-settings'
      ? of({ versionNo: 6, settings }) : readDefault(path));
    command.mockReturnValue(of({ versionNo: 7, settings: { ...settings, publicFields: ['title', 'venue'] } }));

    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    const venue = root.querySelector<HTMLInputElement>('[data-testid="aq-program-field-venue"]')!;
    const save = root.querySelector<HTMLButtonElement>('[data-testid="aq-save-program-fields"]')!;
    expect(save.disabled).toBe(true);
    expect(venue.checked).toBe(false);
    expect(root.querySelector('[data-testid="aq-program-field-presenterNames"]')).toBeNull();
    venue.click();
    root.querySelector<HTMLButtonElement>('[data-testid="aq-remove-program-presenter-names"]')!.click();
    harness.detectChanges();
    expect(command).not.toHaveBeenCalled();
    save.click();
    harness.detectChanges();

    expect(command).toHaveBeenCalledWith('PATCH', 'events/event/feedback-settings', {
      expectedVersionNo: 6, publicFields: ['title', 'venue'],
    });
    expect(venue.checked).toBe(true);
    expect(save.disabled).toBe(true);
    expect(root.querySelector('[data-testid="aq-remove-program-presenter-names"]')).toBeNull();
  });

  it('changes only the selected presentation’s public-program target', async () => {
    const campaign = { id: 'campaign', eventId: 'event', formDefinitionId: 'form', versionNo: 1 };
    const target = { id: 'target', campaignId: campaign.id, presentationId: 'presentation', versionNo: 4,
      settings: { enabled: true, resultsStopped: false } };
    const retained = { presentationId: 'unrelated', targetId: 'unrelated-target' };
    const selected = { presentationId: target.presentationId, targetId: target.id };
    let versionNo = 2;
    let settings = { nameMode: 'anonymous', publicFields: ['title'], programTargets: [retained, selected],
      programPublished: true, receptionStopped: false, resultsStopped: false, accountBindingAllowed: false, timeZone: 'Asia/Tokyo' };
    read.mockImplementation(path => {
      switch (path) {
        case 'events/event/feedback-settings': return of({ versionNo, settings });
        case 'events/event/survey-campaigns': return of({ items: [campaign] });
        case 'survey-campaigns/campaign/targets': return of({ items: [target] });
        default: return readDefault(path);
      }
    });
    command.mockImplementation((_method, _path, request) => {
      settings = { ...settings, programTargets: request.programTargets };
      return of({ versionNo: ++versionNo, settings });
    });
    const harness = await RouterTestingHarness.create('/manage/event');
    select(harness, 'aq-campaign', campaign.id);
    select(harness, 'aq-target', target.id);

    const root = harness.routeNativeElement!;
    root.querySelector<HTMLButtonElement>('[data-testid="aq-remove-program-target"]')!.click();
    harness.detectChanges();
    root.querySelector<HTMLButtonElement>('[data-testid="aq-add-program-target"]')!.click();
    harness.detectChanges();

    expect(command.mock.calls).toEqual([
      ['PATCH', 'events/event/feedback-settings', { expectedVersionNo: 2, programTargets: [retained] }],
      ['PATCH', 'events/event/feedback-settings', { expectedVersionNo: 3, programTargets: [retained, selected] }],
    ]);
    expect(root.querySelector('[data-testid="aq-remove-program-target"]')).not.toBeNull();
  });

  it('clears the protected event and public-field draft when the settings write loses authority', async () => {
    command.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 404 })));
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    root.querySelector<HTMLInputElement>('[data-testid="aq-program-field-title"]')!.click();
    harness.detectChanges();
    root.querySelector<HTMLButtonElement>('[data-testid="aq-save-program-fields"]')!.click();
    harness.detectChanges();
    expect(root.querySelector('[data-testid="aq-save-program-fields"]')).toBeNull();
    expect(root.querySelector('[data-testid="aq-common-form"]')).toBeNull();
    expect(root.querySelector('[role="alert"]')).not.toBeNull();
  });

  it('clears the public-field draft if reloading the event confirms loss of access', async () => {
    let denied = false;
    read.mockImplementation(path => path === 'events/event/presentations' && denied
      ? throwError(() => new HttpErrorResponse({ status: 404 })) : readDefault(path));
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    const venue = () => root.querySelector<HTMLInputElement>('[data-testid="aq-program-field-venue"]');
    const refresh = root.querySelector<HTMLButtonElement>('[data-testid="aq-refresh-management"]')!;
    venue()!.click();
    harness.detectChanges();
    expect(venue()?.checked).toBe(true);

    denied = true;
    refresh.click();
    harness.detectChanges();
    expect(venue()).toBeNull();
    denied = false;
    refresh.click();
    harness.detectChanges();

    expect(venue()?.checked).toBe(false);
    expect(root.querySelector<HTMLButtonElement>('[data-testid="aq-save-program-fields"]')?.disabled).toBe(true);
    expect(command).not.toHaveBeenCalled();
  });

  it('displays the server readiness findings and publishes only the checked event version', async () => {
    let ready = false;
    let checkedVersion = 1;
    read.mockImplementation(path => path === 'events/event/program-readiness'
      ? of({ expectedVersionNo: checkedVersion, ready, issues: [ready
        ? { code: 'ProgramReviewerAssignmentMissing', blocking: false, presentationTitle: 'Synthetic talk' }
        : { code: 'ProgramCampaignUnpublished', blocking: true, presentationTitle: 'Synthetic talk' }] })
      : readDefault(path));
    command.mockReturnValue(of({}));

    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    const check = root.querySelector<HTMLButtonElement>('[data-testid="aq-check-program"]')!;
    const publish = root.querySelector<HTMLButtonElement>('[data-testid="aq-publish-program"]')!;
    expect(publish.disabled).toBe(true);
    check.click();
    harness.detectChanges();
    expect(publish.disabled).toBe(true);
    expect(root.querySelector('[data-testid="aq-program-readiness-issues"]')?.textContent).toContain('Synthetic talk');
    expect(command).not.toHaveBeenCalled();

    ready = true;
    checkedVersion = 2;
    check.click();
    harness.detectChanges();
    expect(publish.disabled).toBe(true);

    checkedVersion = 1;
    check.click();
    harness.detectChanges();
    expect(publish.disabled).toBe(false);
    publish.click();
    harness.detectChanges();
    expect(command).toHaveBeenCalledExactlyOnceWith('PATCH', 'events/event/feedback-settings', {
      expectedVersionNo: 1, programPublished: true,
    });
  });

  it('invalidates readiness when a public-field draft changes', async () => {
    read.mockImplementation(path => path === 'events/event/program-readiness'
      ? of({ expectedVersionNo: 1, ready: true, issues: [] }) : readDefault(path));
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    const check = root.querySelector<HTMLButtonElement>('[data-testid="aq-check-program"]')!;
    const publish = root.querySelector<HTMLButtonElement>('[data-testid="aq-publish-program"]')!;
    check.click();
    harness.detectChanges();
    expect(publish.disabled).toBe(false);

    root.querySelector<HTMLInputElement>('[data-testid="aq-program-field-title"]')!.click();
    harness.detectChanges();
    expect(check.disabled).toBe(true);
    expect(publish.disabled).toBe(true);
    expect(command).not.toHaveBeenCalled();
  });

  it('edits a later filtered grid row using its version and reloads the server projection', async () => {
    const first = { presentation: { id: 'first', title: 'Synthetic presentation' }, versionNo: 1 };
    const initial = { presentation: { id: 'later', title: 'Synthetic presentation', venue: 'Second venue',
      startAt: '2026-11-29T15:00:30.123+09:00', endAt: '2026-11-29T16:00:00+09:00' }, versionNo: 4 };
    const updated = { presentation: { ...initial.presentation, title: 'Updated presentation', venue: null }, versionNo: 5 };
    let saved = false;
    read.mockImplementation((path, params) => {
      if (path !== 'events/event/presentations') return readDefault(path);
      if (!params?.['search']) return of({ items: saved ? [first, updated] : [first] });
      if (params['cursor']) return of({ items: [initial] });
      return of(saved ? { items: [first, updated] } : { items: [first], nextCursor: 'later' });
    });
    command.mockImplementation(() => {
      saved = true;
      return of(updated);
    });

    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    const search = root.querySelector<HTMLInputElement>('[data-testid="aq-presentation-search"]')!;
    const section = search.closest<HTMLElement>('section')!;
    const i18n = TestBed.inject(I18nService);
    const initialLocale = i18n.locale();
    i18n.setLocale('ja');
    harness.detectChanges();
    expect(section.lang).toBe('ja');
    expect(search.labels?.[0].textContent).toContain('発表名または会場');
    search.value = 'presentation';
    search.dispatchEvent(new Event('input'));
    search.form!.requestSubmit();
    root.querySelector<HTMLButtonElement>('[data-testid="aq-presentation-grid-view"]')!.click();
    harness.detectChanges();
    more(harness, 'presentations')!.click();
    harness.detectChanges();
    const grid = presentationGrid(harness);
    const selectedRow = grid.rows.find(row => row.id === 'later')!;
    const schedule = () => grid.columns.find(column => column.colId === 'schedule')!.valueGetter!({ data: selectedRow });
    const actions = () => grid.columns.find(column => column.colId === 'actions')!.actions!(selectedRow);
    expect(actions().find(action => action.id === 'edit')?.disabled).toBe(false);
    grid.actionInvoked.emit({ actionId: 'edit', row: selectedRow });
    harness.detectChanges();

    const title = root.querySelector<HTMLInputElement>('[data-testid="aq-presentation-edit-title"]')!;
    const venue = root.querySelector<HTMLInputElement>('[data-testid="aq-presentation-edit-venue"]')!;
    await harness.fixture.whenStable();
    expect(document.activeElement).toBe(title);
    expect(title.value).toBe('Synthetic presentation');
    expect(venue.value).toBe('Second venue');
    const startInput = section.querySelector<HTMLInputElement>('[data-testid="aq-presentation-edit-start"]')!;
    const originalStart = startInput.value;
    const japaneseTime = schedule();
    i18n.setLocale('en');
    harness.detectChanges();
    expect(section.lang).toBe('en');
    expect(root.querySelector('section.aq-page')?.getAttribute('lang')).toBe('ja');
    const rosterHeading = root.querySelector<HTMLElement>('#aq-management-roster')!;
    expect(rosterHeading.textContent).toBe('Import roster');
    expect(rosterHeading.closest('[lang]')?.getAttribute('lang')).toBe('en');
    expect(search.labels?.[0].textContent).toContain('Presentation title or venue');
    expect(title.labels?.[0].textContent).toContain('Presentation title');
    expect(startInput.labels?.[0].textContent).toContain('Start (UTC)');
    expect(search.value).toBe('presentation');
    expect(startInput.value).toBe(originalStart);
    expect(schedule()).toBe([
      i18n.formatDateTime(initial.presentation.startAt, { dateStyle: 'short', timeStyle: 'short' }),
      i18n.formatDateTime(initial.presentation.endAt, { dateStyle: 'short', timeStyle: 'short' }),
    ].join(' – '));
    expect(schedule()).not.toBe(japaneseTime);
    title.value = 'Updated presentation';
    title.dispatchEvent(new Event('input'));
    venue.value = '';
    venue.dispatchEvent(new Event('input'));
    title.form!.requestSubmit();
    harness.detectChanges();

    expect(command).toHaveBeenCalledWith('PATCH', 'events/event/presentations/later', {
      expectedVersionNo: 4,
      schedule: { title: 'Updated presentation', venue: null,
        startAt: initial.presentation.startAt, endAt: initial.presentation.endAt },
    });
    expect(root.querySelector('[data-testid="aq-presentation-edit-title"]')).toBeNull();
    expect(grid.rows.map(row => row.presentation.title)).toEqual(['Synthetic presentation', 'Updated presentation']);
    grid.actionInvoked.emit({ actionId: 'edit', row: selectedRow });
    harness.detectChanges();
    expect(root.querySelector('[data-testid="aq-presentation-edit-title"]')).toBeNull();
    expect(read.mock.calls.filter(([path, params]) => path === 'events/event/presentations'
      && params?.['search'] === 'presentation' && !params['cursor'])).toHaveLength(2);
    expect(root.querySelector('[data-testid="aq-presentation-grid"]')).not.toBeNull();
    expect(section.querySelector('[role=status]')?.textContent).toBe('Presentation changes saved.');
    i18n.setLocale('ja');
    harness.detectChanges();
    expect(section.querySelector('[role=status]')?.textContent).toBe('発表の変更を保存しました。');
    expect(rosterHeading.textContent).toBe('名簿の取り込み');
    expect(rosterHeading.closest('[lang]')?.getAttribute('lang')).toBe('ja');
    i18n.setLocale(initialLocale);
  });

  it('keeps a conflicting draft until the organizer explicitly reloads the current presentation', async () => {
    const first = { presentation: { id: 'talk', title: 'Original presentation',
      startAt: '2026-11-29T08:00:00Z', endAt: '2026-11-29T09:00:00Z' }, versionNo: 1 };
    const latest = { presentation: { ...first.presentation, title: 'Another organizer’s edit' }, versionNo: 2 };
    read.mockImplementation(path => {
      if (path === 'events/event/presentations') return of({ items: [first] });
      if (path === 'events/event/presentations/talk') return of(latest);
      return readDefault(path);
    });
    command.mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 409 })));
    command.mockReturnValueOnce(of({ presentation: { ...latest.presentation, title: 'Confirmed edit' }, versionNo: 3 }));

    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    root.querySelector<HTMLButtonElement>('[data-testid="aq-edit-presentation"]')!.click();
    harness.detectChanges();
    const title = () => root.querySelector<HTMLInputElement>('[data-testid="aq-presentation-edit-title"]')!;
    title().value = 'My draft';
    title().dispatchEvent(new Event('input'));
    title().form!.requestSubmit();
    harness.detectChanges();

    expect(title().value).toBe('My draft');
    expect(title().form!.querySelector<HTMLButtonElement>('[type="submit"]')?.disabled).toBe(true);
    expect(read).not.toHaveBeenCalledWith('events/event/presentations/talk');
    root.querySelector<HTMLButtonElement>('[data-testid="aq-presentation-edit-reload"]')!.click();
    harness.detectChanges();
    expect(title().value).toBe(latest.presentation.title);
    title().value = 'Confirmed edit';
    title().dispatchEvent(new Event('input'));
    title().form!.requestSubmit();
    harness.detectChanges();
    expect(command.mock.calls.map(([, , body]) => body.expectedVersionNo)).toEqual([1, 2]);
  });

  it('validates changed UTC times and clears protected event rows after an indistinguishable 404', async () => {
    const first = { presentation: { id: 'talk', title: 'Synthetic presentation',
      startAt: '2026-03-08T08:00:00Z', endAt: '2026-03-08T09:00:00Z' }, versionNo: 1 };
    const second = { presentation: { ...first.presentation, id: 'other-talk', title: 'Other protected presentation' }, versionNo: 2 };
    read.mockImplementation(path => path === 'events/event/presentations' ? of({ items: [first, second] }) : readDefault(path));
    command.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 404 })));

    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    root.querySelector<HTMLButtonElement>('[data-testid="aq-edit-presentation"]')!.click();
    harness.detectChanges();
    const start = root.querySelector<HTMLInputElement>('[data-testid="aq-presentation-edit-start"]')!;
    const changeStart = (value: string) => {
      start.value = value;
      start.dispatchEvent(new Event('input'));
      start.form!.requestSubmit();
      harness.detectChanges();
    };

    changeStart('2026-03-08T10:15');
    expect(command).not.toHaveBeenCalled();
    changeStart('2026-03-08T02:30');
    expect(command).toHaveBeenCalledWith('PATCH', 'events/event/presentations/talk', {
      expectedVersionNo: 1,
      schedule: { title: first.presentation.title, venue: null,
        startAt: '2026-03-08T02:30:00.000Z', endAt: first.presentation.endAt },
    });
    expect(root.querySelector('[data-testid="aq-presentation-edit-start"]')).toBeNull();
    expect(root.textContent).not.toContain(first.presentation.title);
    expect(root.textContent).not.toContain(second.presentation.title);
    expect(root.querySelector('[role="alert"]')).not.toBeNull();
  });

  it('duplicates only reviewed schedule fields into a new presentation and preserves the source row', async () => {
    const original = { presentation: { id: 'source', title: 'Original presentation', venue: 'Synthetic venue',
      startAt: '2026-11-29T08:00:30.123+09:00', endAt: '2026-11-29T09:00:00+09:00' }, versionNo: 6,
      participantSettings: { assignments: [{ personRef: 'synthetic-person', role: 'presenter' }] } };
    const duplicate = { presentation: { ...original.presentation, id: 'duplicate', title: 'Reviewed copy' }, versionNo: 1 };
    let rows = [original];
    read.mockImplementation(path => path === 'events/event/presentations' ? of({ items: rows }) : readDefault(path));
    command.mockImplementation(() => {
      rows = [original, { ...duplicate, participantSettings: { assignments: [] } }];
      return of(duplicate);
    });
    const harness = await RouterTestingHarness.create('/manage/event');
    const root = harness.routeNativeElement!;
    root.querySelector<HTMLButtonElement>('[data-testid="aq-duplicate-presentation"]')!.click();
    harness.detectChanges();

    const title = root.querySelector<HTMLInputElement>('[data-testid="aq-presentation-edit-title"]')!;
    expect(title.value).toContain(original.presentation.title);
    expect(command).not.toHaveBeenCalled();
    title.value = 'Reviewed copy';
    title.dispatchEvent(new Event('input'));
    title.form!.requestSubmit();
    harness.detectChanges();

    expect(command).toHaveBeenCalledExactlyOnceWith('POST', 'events/event/presentations', {
      schedule: { title: 'Reviewed copy', venue: original.presentation.venue,
        startAt: original.presentation.startAt, endAt: original.presentation.endAt },
    });
    expect(root.textContent).toContain('Original presentation');
    expect(root.textContent).toContain('Reviewed copy');
    expect(root.querySelectorAll('[data-testid="aq-edit-presentation"]')).toHaveLength(2);
  });

  it('offers both blank roster templates under management and localizes the download labels', async () => {
    const harness = await RouterTestingHarness.create('/manage/event');
    const roster = harness.routeNativeElement!.querySelector('[aria-labelledby="aq-management-roster"]')!;
    const links = [...roster.querySelectorAll<HTMLAnchorElement>('a[download]')];
    expect(links.map(link => [link.getAttribute('href'), link.download])).toEqual([
      ['aq-templates/presentation-roster.csv', 'presentation-roster.csv'],
      ['aq-templates/presentation-roster-ooxml.zip', 'presentation-roster.xlsx'],
    ]);
    expect(roster.querySelector<HTMLInputElement>('input[type=file]')?.accept).toContain('.csv,.xlsx');
    const i18n = TestBed.inject(I18nService);
    const initialLocale = i18n.locale();
    try {
      i18n.setLocale('en');
      harness.detectChanges();
      expect(links.map(link => link.textContent?.trim())).toEqual(['Download CSV template', 'Download XLSX template']);
      i18n.setLocale('ja');
      harness.detectChanges();
      expect(links.map(link => link.textContent?.trim())).toEqual(['CSVテンプレートをダウンロード', 'XLSXテンプレートをダウンロード']);
      read.mockImplementation(path => path === 'events/event/presentations'
        ? throwError(() => new HttpErrorResponse({ status: 404 })) : readDefault(path));
      harness.routeNativeElement!.querySelector<HTMLButtonElement>('[data-testid="aq-refresh-management"]')!.click();
      harness.detectChanges();
      expect(harness.routeNativeElement!.querySelector('[aria-labelledby="aq-management-roster"]')).toBeNull();
      expect(command).not.toHaveBeenCalled();
    } finally {
      i18n.setLocale(initialLocale);
    }
  });

  it('localizes the roster preview and confirmation without changing the preview data', async () => {
    const harness = await RouterTestingHarness.create('/manage/event');
    const roster = harness.routeNativeElement!.querySelector('[aria-labelledby="aq-management-roster"]')!;
    const input = roster.querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(input, 'files', { value: [new File(['synthetic roster'], 'roster.csv')] });
    const i18n = TestBed.inject(I18nService);
    const initialLocale = i18n.locale();
    const chooseFile = () => {
      input.dispatchEvent(new Event('change'));
      harness.detectChanges();
    };

    try {
      i18n.setLocale('en');
      command.mockReturnValueOnce(of({ diagnostics: [{ row: 2, code: 'InvalidRosterRow' }], proposedAssignments: [] }));
      chooseFile();
      expect(roster.querySelector('[aria-label="Import errors"]')?.textContent).toContain('Check the column count and values.');
      expect(roster.querySelector('button')?.disabled).toBe(true);

      i18n.setLocale('ja');
      harness.detectChanges();
      expect(roster.querySelector('[aria-label="取り込みエラー"]')?.textContent).toContain('2行目');
      expect(roster.textContent).toContain('列の数や値を確認してください。');

      command.mockReturnValueOnce(of({
        previewRef: 'preview',
        diagnostics: [],
        proposedAssignments: [{ row: 2, presentationId: 'presentation', role: 'reviewer', personRef: 'synthetic-actor' }],
        expectedSourceVersions: [{ presentationId: 'presentation', versionNo: 1 }],
      }));
      chooseFile();
      expect(roster.querySelector('[aria-label="確認する割り当て"]')?.textContent).toContain('評価者');
      i18n.setLocale('en');
      harness.detectChanges();
      expect(roster.textContent).toContain('1 assignment to review');
      expect(roster.querySelector('[aria-label="Assignments to confirm"]')?.textContent).toContain('Reviewer · synthetic-actor');
      expect(roster.textContent).toContain('発表 A');
      expect(roster.querySelector('button')?.textContent?.trim()).toBe('Confirm and import');
      expect(roster.querySelector('button')?.disabled).toBe(false);
      expect(command.mock.calls.map(([method, path]) => [method, path])).toEqual([
        ['POST', 'events/event/presentations/import-preview'],
        ['POST', 'events/event/presentations/import-preview'],
      ]);
    } finally {
      i18n.setLocale(initialLocale);
    }
  });

  it('opens the selected presentation’s participant editor and clears it on event navigation', async () => {
    read.mockImplementation(path => {
      switch (path) {
        case 'events/event/presentations':
          return of({ items: [{ presentation: { id: 'talk', title: 'Selected presentation' }, versionNo: 1 }] });
        case 'presentations/talk/participants':
          return of({ versionNo: 1, assignments: [], pendingPresenters: [] });
        default:
          return readDefault(path);
      }
    });
    const harness = await RouterTestingHarness.create('/manage/event');
    harness.routeNativeElement!.querySelector<HTMLButtonElement>('[data-testid="aq-assign-participants"]')!.click();
    harness.detectChanges();
    expect(harness.routeNativeElement!.querySelector('app-aq-participant-editor')?.textContent).toContain('Selected presentation');
    expect(read).toHaveBeenCalledWith('presentations/talk/participants');
    expect(memberReader).toHaveBeenCalledWith('project');

    await harness.navigateByUrl('/manage/other');
    expect(harness.routeNativeElement!.querySelector('app-aq-participant-editor')).toBeNull();
  });

  it('revalidates the event when participant access is denied and removes the protected workspace on event denial', async () => {
    let revoked = false;
    read.mockImplementation(path => {
      switch (path) {
        case 'events/event/presentations':
          return revoked ? throwError(() => new HttpErrorResponse({ status: 404 }))
            : of({ items: [{ presentation: { id: 'talk', title: 'Previously visible presentation' }, versionNo: 1 }] });
        case 'presentations/talk/participants':
          revoked = true;
          return throwError(() => new HttpErrorResponse({ status: 404 }));
        default:
          return readDefault(path);
      }
    });
    const harness = await RouterTestingHarness.create('/manage/event');
    harness.routeNativeElement!.querySelector<HTMLButtonElement>('[data-testid="aq-assign-participants"]')!.click();
    harness.detectChanges();
    await harness.fixture.whenStable();
    harness.detectChanges();
    expect(read.mock.calls.filter(([path]) => path === 'events/event/presentations')).toHaveLength(2);
    expect(memberReader).not.toHaveBeenCalled();
    expect(harness.routeNativeElement!.textContent).not.toContain('Previously visible presentation');
  });
});
