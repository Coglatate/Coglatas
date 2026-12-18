import { signal, type Signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import { EMPTY, of, Subject, throwError, type Observable } from 'rxjs';
import { AuthSessionFacade } from '../../core/auth/auth-session.facade';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { WorkspaceSelectionFacade, type WorkspaceSelectionSnapshot } from '../../core/workspace/workspace-selection.facade';
import { AQ_PRESENTATION_FEEDBACK_TEMPLATE, AqApi } from './aq-api';
import { AqWorkspaceDraftEditor } from './aq-workspace-draft-editor';
import { AqWorkspaceSurveys } from './aq-workspace-surveys';

describe('AQ workspace survey forms', () => {
  const currentUser = signal({ userId: 'person', displayName: 'Operator' });
  const authorizationRevision = signal(0);
  const initialSynchronizationSettled = signal(true);
  const auth = { currentUser, currentTenant: () => ({ tenantId: 'tenant', isAvailable: true, isPlatformScope: false }) };

  beforeEach(() => {
    currentUser.set({ userId: 'person', displayName: 'Operator' });
    authorizationRevision.set(0);
    initialSynchronizationSettled.set(true);
  });
  function render(read: ReturnType<typeof vi.fn>, command?: ReturnType<typeof vi.fn>,
    selection: Signal<{ workspaceId: string | null; status?: string }> = signal({ workspaceId: 'workspace' }),
    view: 'catalogue' | 'create' | 'edit' = 'catalogue', formId?: string, editorView?: string,
    catalogueAccess: Observable<unknown> = of({ canOpenCatalogue: true })) {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: AuthSessionFacade, useValue: auth },
        { provide: RealtimeFacade, useValue: { durableEvents$: EMPTY, registerSubscription: () => () => {}, isSynchronized: () => false, workspaceEditorPresenceBinding: () => null, authorizationRevision, initialSynchronizationSettled, registerCatchUp: () => () => {} } },
        { provide: WorkspaceSelectionFacade, useValue: { selection } },
        { provide: ActivatedRoute, useValue: { snapshot: { data: { surveyWorkspaceView: view } },
          queryParamMap: of(convertToParamMap(editorView ? { view: editorView } : {})),
          paramMap: of(convertToParamMap({ workspaceId: 'workspace', ...(formId ? { formId } : {}) })) } },
        { provide: AqApi, useValue: {
          read: (path: string, ...args: unknown[]) =>
            view === 'catalogue' && path === 'forms/workspace-access' ? catalogueAccess : Reflect.apply(read, undefined, [path, ...args]),
          command,
        } },
        { provide: I18nService, useValue: { locale: () => 'en', localeTag: () => 'en' } },
      ],
    });
    const fixture = TestBed.createComponent(AqWorkspaceSurveys);
    fixture.detectChanges();
    return fixture;
  }

  it.each([
    { canOpenCatalogue: true, defaultTemplateMode: 'default' },
    { canOpenCatalogue: true, defaultTemplateMode: 'required' },
    { canOpenCatalogue: true, onlyOwnAuthoring: true },
  ])('routes policy-controlled or limited catalogue authors to the dedicated creation surface (%o)', access => {
    const command = vi.fn();
    const pending = new Subject<unknown>();
    const fixture = render(vi.fn().mockReturnValue(of({ items: [] })), command, undefined, 'catalogue', undefined,
      undefined, pending);
    const root: HTMLElement = fixture.nativeElement;
    expect(root.querySelector('form fieldset')).toBeNull();
    pending.next(access);
    fixture.detectChanges();
    expect(root.querySelector('form fieldset')).toBeNull();
    expect(root.querySelector('a.coglatas-button--primary[href$="/survey-forms/new"]')).not.toBeNull();
    expect(command).not.toHaveBeenCalled();
  });

  it('opens the dedicated editor with the form ID confirmed by the create API', () => {
    const read = vi.fn().mockReturnValue(of({ canOpenCatalogue: true }));
    const created = new Subject<{ id: string; versionNo: number }>();
    const command = vi.fn().mockReturnValue(created);
    const fixture = render(read, command, undefined, 'create');
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const root: HTMLElement = fixture.nativeElement;
    expect(read).toHaveBeenCalledExactlyOnceWith('forms/workspace-access', { workspaceId: 'workspace' });
    const title = root.querySelector('input')!;
    title.value = 'Customer feedback';
    title.dispatchEvent(new Event('input'));
    const form = root.querySelector('form')!;
    form.dispatchEvent(new Event('submit'));
    form.dispatchEvent(new Event('submit'));
    expect(command).toHaveBeenCalledTimes(1);
    created.next({ id: 'created-form', versionNo: 1 });
    expect(navigate).toHaveBeenCalledExactlyOnceWith(
      ['/workspaces', 'workspace', 'survey-forms', 'created-form', 'edit'], { replaceUrl: true });
  });

  it('requires reconciliation before repeating a blank create with an ambiguous outcome', () => {
    const command = vi.fn().mockReturnValue(throwError(() => new HttpErrorResponse({ status: 503 })));
    const fixture = render(vi.fn().mockReturnValue(of({ canOpenCatalogue: true })), command, undefined, 'create');
    const root: HTMLElement = fixture.nativeElement;
    const title = root.querySelector('input')!;
    title.value = 'Customer feedback';
    title.dispatchEvent(new Event('input'));
    const form = root.querySelector('form')!;
    form.dispatchEvent(new Event('submit'));
    fixture.detectChanges();
    form.dispatchEvent(new Event('submit'));
    expect(command).toHaveBeenCalledTimes(1);
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Creation could not be confirmed');
    expect(root.querySelector('fieldset')?.disabled).toBe(true);
  });

  it('waits for initial session synchronization before mounting the editable draft', () => {
    initialSynchronizationSettled.set(false);
    const read = vi.fn().mockImplementation((path: string) => path.endsWith('/question-draft')
      ? of({ revision: 1, questions: [] })
      : of({ id: 'selected', title: 'Selected form', versionNo: 1 }));
    const fixture = render(read, undefined, undefined, 'edit', 'selected');
    const root: HTMLElement = fixture.nativeElement;
    expect(root.querySelector('app-aq-workspace-draft-editor')).toBeNull();
    expect(root.querySelector('[role="status"]')?.textContent).toContain('Loading');
    authorizationRevision.update(value => value + 1);
    fixture.detectChanges();
    expect(root.querySelector('app-aq-workspace-draft-editor')).toBeNull();

    initialSynchronizationSettled.set(true);
    fixture.detectChanges();
    expect(root.querySelector('app-aq-workspace-draft-editor')).not.toBeNull();
    expect(read.mock.calls.filter(([path]) => path.endsWith('/question-draft'))).toHaveLength(1);
  });

  it('loads a direct editor URL by its exact scoped ID without paging over the catalogue', () => {
    const read = vi.fn().mockImplementation((request: string) => {
      if (request.endsWith('/question-draft')) return of({ revision: 0, questions: [] });
      if (request.endsWith('/versions')) return of({ items: [] });
      return of({ id: 'selected', title: 'Selected form', versionNo: 1 });
    });
    const fixture = render(read, undefined, undefined, 'edit', 'selected');
    expect(read.mock.calls[0]).toEqual(['workspaces/workspace/survey-forms/selected']);
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('app-aq-workspace-draft-editor')).not.toBeNull();
    [...root.querySelectorAll<HTMLButtonElement>('nav button')]
      .find(button => button.textContent?.trim() === 'Settings')!.click();
    fixture.detectChanges();
    const revision = [...root.querySelectorAll('.aq-form-settings dt')].find(term => term.textContent?.trim() === 'Form revision');
    expect(revision?.nextElementSibling?.textContent?.trim()).toBe('1');
  });

  it.each([false, true])('only reads sharing settings for an editor authorized to change them (%s)', canChange => {
    const sharingPath = 'forms/selected/workspace-sharing';
    const read = vi.fn((path: string) => {
      if (path === sharingPath) return of({
        formId: 'selected', shareWithTeachers: true, shareWithAdministrators: false, revision: 2,
      });
      if (path.endsWith('/question-draft')) return of({ revision: 0, questions: [] });
      if (path.endsWith('/versions')) return of({ items: [] });
      return of({ id: 'selected', title: 'Selected form', versionNo: 1, canChangeWorkspaceSharing: canChange });
    });
    const fixture = render(read, undefined, undefined, 'edit', 'selected', 'settings');
    const root = fixture.nativeElement as HTMLElement;
    const panel = root.querySelector('app-aq-workspace-survey-sharing-settings');
    if (canChange) {
      expect(read).toHaveBeenCalledWith(sharingPath);
      expect(panel?.textContent).toContain('Privacy and sharing');
      expect(Array.from(panel!.querySelectorAll<HTMLInputElement>('input[type=checkbox]'), input => input.checked))
        .toEqual([true, false]);
    } else {
      expect(read).not.toHaveBeenCalledWith(sharingPath);
      expect(panel).toBeNull();
    }
  });

  it.each([false, true])('opens publication after the first question version (own author: %s)', onlyOwnAuthoring => {
    const form = { id: 'survey', title: 'Feedback', versionNo: 1, canPublishFirstVersion: true, canReadHistory: !onlyOwnAuthoring };
    const field = { fieldKey: 'question', label: 'How was it?', type: 'text', required: false };
    let published = false;
    const read = vi.fn().mockImplementation((path: string) => {
      if (path.endsWith('/question-draft')) return of({ revision: 4, questions: [{ field }] });
      if (path.endsWith('/workspace-publication')) return of({ versionNo: 0, receptionOpen: false });
      if (path.endsWith('/versions')) return of({ items: [{ id: 'version', versionNo: 1 }] });
      return of(published ? { ...form, versionNo: 2, canPublishFirstVersion: false,
        canManageOwnPublication: true } : form);
    });
    const command = vi.fn().mockImplementation(() => {
      published = true;
      return of({ id: 'version', versionNo: 1 });
    });
    const fixture = render(read, command, undefined, 'edit', form.id);
    const root: HTMLElement = fixture.nativeElement;
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);

    expect(button('Publication')).toBeUndefined();
    expect(read).not.toHaveBeenCalledWith('forms/survey/workspace-publication');
    button('Review first publication')!.click();
    fixture.detectChanges();
    button('Publish saved questions')!.click();
    fixture.detectChanges();

    expect(navigate).toHaveBeenCalledWith([], expect.objectContaining({
      queryParams: { view: 'publication' }, replaceUrl: true,
    }));
    expect(button('Publication')?.getAttribute('aria-pressed')).toBe('true');
    expect(read).toHaveBeenCalledWith('forms/survey/workspace-publication');
    expect(root.querySelector('app-aq-workspace-publication')?.textContent).toContain('Public Survey');
    expect(button('Responses')).toBeDefined();
    expect(button('Analytics')).toBeDefined();
    const editor: AqWorkspaceDraftEditor = fixture.debugElement.query(By.directive(AqWorkspaceDraftEditor)).componentInstance;
    expect(editor.canPublishNextVersion()).toBe(true);
    if (onlyOwnAuthoring) expect(read.mock.calls.some(([path]) => path.endsWith('/history'))).toBe(false);
  });

  it('does not grant next-version publication from history access alone', () => {
    const read = vi.fn((path: string) => {
      if (path.endsWith('/question-draft')) return of({ revision: 1, questions: [] });
      if (path.endsWith('/versions')) return of({ items: [{ id: 'version', versionNo: 1 }] });
      return of({ id: 'survey', title: 'Feedback', versionNo: 2, canReadHistory: true, canManageOwnPublication: false });
    });
    const fixture = render(read, undefined, undefined, 'edit', 'survey');
    const editor: AqWorkspaceDraftEditor = fixture.debugElement.query(By.directive(AqWorkspaceDraftEditor)).componentInstance;
    expect(editor.canPublishNextVersion()).toBe(false);
  });

  it.each(['allow', 'changed revision', 'deny', 'replace actor'] as const)
    ('keeps a pending link review only after an unchanged authorized recheck (%s)', outcome => {
      const form = { id: 'survey', title: 'Feedback', versionNo: 2, canReadHistory: true };
      const access = new Subject<typeof form>();
      let rechecking = false;
      const read = vi.fn((path: string) => {
        if (path.endsWith('/question-draft')) return of({ revision: 1, questions: [] });
        if (path.endsWith('/versions')) return of({ items: [{ id: 'version', versionNo: 1 }] });
        if (path.endsWith('/workspace-publication')) return of({ formVersionId: 'version',
          versionNo: rechecking && outcome === 'changed revision' ? 2 : 1, receptionOpen: true, hasActivePublicCode: false });
        return rechecking ? access : of(form);
      });
      const command = vi.fn();
      const selection = signal<{ workspaceId: string | null; status: string }>({ workspaceId: 'workspace', status: 'selected' });
      const fixture = render(read, command, selection, 'edit', form.id, 'publication');
      const root: HTMLElement = fixture.nativeElement;
      const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
      button('Issue response link')!.click();
      fixture.detectChanges();
      expect(button('Confirm link issuance')).toBeDefined();

      rechecking = true;
      selection.set({ workspaceId: null, status: 'loading' });
      authorizationRevision.update(revision => revision + 1);
      fixture.detectChanges();
      expect(button('Confirm link issuance')).toBeUndefined();
      if (outcome === 'replace actor') {
        currentUser.set({ userId: 'different', displayName: 'Replacement' });
        fixture.detectChanges();
      }
      selection.set({ workspaceId: 'workspace', status: 'selected' });
      fixture.detectChanges();
      if (outcome === 'deny') access.error(new HttpErrorResponse({ status: 403 }));
      else access.next(form);
      fixture.detectChanges();
      expect(!!button('Confirm link issuance')).toBe(outcome === 'allow');
      expect(command).not.toHaveBeenCalled();
    });

  function openEditorMetadata(command: ReturnType<typeof vi.fn>) {
    const draft = { id: 'survey', title: 'Original', description: 'Instructions', versionNo: 1, canPublishFirstVersion: true, canReadHistory: true };
    const read = vi.fn().mockImplementation((path: string) => path.endsWith('/question-draft')
      ? of({ revision: 1, questions: [] })
      : of(draft));
    const fixture = render(read, command, undefined, 'edit', draft.id);
    const root: HTMLElement = fixture.nativeElement;
    const view = (name: string) => [...root.querySelectorAll<HTMLButtonElement>('nav button')]
      .find(button => button.textContent?.trim() === name)!;
    view('Settings').click();
    fixture.detectChanges();
    root.querySelector<HTMLButtonElement>('[aria-label="Edit draft details · Original"]')!.click();
    fixture.detectChanges();
    const form = root.querySelector<HTMLFormElement>('.aq-form-settings form')!;
    const change = (field: 'input' | 'textarea', value: string) => {
      const control = root.querySelector('.aq-form-settings ' + field) as HTMLInputElement | HTMLTextAreaElement;
      control.value = value;
      control.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    };
    return { draft, read, fixture, root, form, change, view,
      dirty: () => fixture.componentInstance.hasUnsavedChanges(),
      submit: () => form.dispatchEvent(new Event('submit', { cancelable: true })) };
  }

  function warnsBeforeUnload(): boolean {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  }

  it('moves keyboard focus into Settings editing and restores it after cancellation', () => {
    const { fixture, form, root } = openEditorMetadata(vi.fn());
    expect(document.activeElement).toBe(form.querySelector('input'));
    const cancel = Array.from(form.querySelectorAll('button')).find(button => button.textContent?.trim() === 'Cancel')!;
    cancel.focus();
    cancel.click();
    fixture.detectChanges();
    expect(document.activeElement).toBe(root.querySelector('[aria-label="Edit draft details · Original"]'));
  });

  it('protects title and description edits independently and clears protection when restored', () => {
    const { change, dirty } = openEditorMetadata(vi.fn());
    expect(dirty()).toBe(false);
    expect(warnsBeforeUnload()).toBe(false);
    change('input', 'Edited title');
    expect(dirty()).toBe(true);
    expect(warnsBeforeUnload()).toBe(true);
    change('textarea', 'Edited description');
    change('input', 'Original');
    expect(dirty()).toBe(true);
    change('textarea', 'Instructions');
    expect(dirty()).toBe(false);
    expect(warnsBeforeUnload()).toBe(false);
  });

  it('keeps the Settings editor mounted across views and exposes authorized version history', () => {
    const { change, dirty, fixture, form, root, view } = openEditorMetadata(vi.fn());
    const settings = root.querySelector<HTMLElement>('section[aria-label="Settings"]')!;
    expect(settings.hidden).toBe(false);
    expect(settings.querySelector('app-aq-form-history')).not.toBeNull();
    change('textarea', 'Keep across views');
    view('Questions').click();
    fixture.detectChanges();
    expect(settings.hidden).toBe(true);
    expect(dirty()).toBe(true);
    view('Settings').click();
    fixture.detectChanges();
    expect(settings.hidden).toBe(false);
    expect(settings.querySelector('form')).toBe(form);
    expect(form.querySelector('textarea')?.value).toBe('Keep across views');
  });

  it('protects pending metadata saves and applies a confirmed receipt without recreating the question editor', () => {
    const pending = new Subject();
    const { change, dirty, draft, submit, fixture, root, read } = openEditorMetadata(vi.fn().mockReturnValue(pending));
    const description = root.querySelector<HTMLTextAreaElement>('.aq-form-settings textarea')!;
    expect(description.getAttribute('aria-describedby')).toBe('aq-survey-instructions-help');
    expect(root.querySelector('#aq-survey-instructions-help')?.textContent).toContain('Published versions with a content language use their saved copy.');
    const editor = root.querySelector('app-aq-workspace-draft-editor');
    submit();
    expect(dirty()).toBe(true);
    expect(warnsBeforeUnload()).toBe(true);
    const { description: _, ...withoutDescription } = draft;
    pending.next({ ...withoutDescription, title: 'Saved title' });
    fixture.detectChanges();
    expect(dirty()).toBe(false);
    expect(warnsBeforeUnload()).toBe(false);
    expect(root.querySelector('app-aq-workspace-draft-editor')).toBe(editor);
    expect(document.activeElement).toBe(root.querySelector('[aria-label="Edit draft details · Saved title"]'));
    expect(read.mock.calls.filter(([path]) => path === 'workspaces/workspace/survey-forms/survey')).toHaveLength(1);
    root.querySelector<HTMLButtonElement>('[aria-label="Edit draft details · Saved title"]')!.click();
    fixture.detectChanges();
    expect(root.querySelector<HTMLTextAreaElement>('.aq-form-settings textarea')?.value).toBe('');
    change('textarea', 'Updated instructions');
    expect(dirty()).toBe(true);
  });

  it('withholds the draft saved status while Settings changes are unsaved or pending', () => {
    const field = { fieldKey: 'question', label: 'Saved question', type: 'text', required: false };
    const savedQuestion = { revision: 2, questions: [{ field }] };
    const pending = new Subject();
    const command = vi.fn().mockReturnValueOnce(of(savedQuestion)).mockReturnValueOnce(pending);
    const { change, draft, fixture, root, submit, view } = openEditorMetadata(command);
    view('Questions').click();
    fixture.detectChanges();
    [...root.querySelectorAll<HTMLButtonElement>('button')].find(button =>
      button.textContent?.trim() === 'Add text question')!.click();
    fixture.detectChanges();
    const input = root.querySelector<HTMLInputElement>('app-aq-common-question-row input[type=text]')!;
    input.value = field.label;
    input.dispatchEvent(new Event('input'));
    root.querySelector('form.aq-form-canvas')!.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();
    expect(root.textContent).toContain('Draft saved.');

    view('Settings').click();
    fixture.detectChanges();
    change('input', 'New title');
    expect(root.textContent).toContain('Form details have unsaved changes.');
    expect(root.textContent).not.toContain('Draft saved.');
    submit();
    fixture.detectChanges();
    expect(root.textContent).not.toContain('Draft saved.');

    pending.next({ ...draft, title: 'New title' });
    fixture.detectChanges();
    expect(root.textContent).toContain('Draft saved.');
  });

  it('keeps newer keyboard focus when a metadata save receipt arrives after a view change', () => {
    const pending = new Subject();
    const { draft, fixture, form, root, submit, view } = openEditorMetadata(vi.fn().mockReturnValue(pending));
    form.querySelector<HTMLButtonElement>('button[type="submit"]')!.focus();
    submit();
    const questions = view('Questions');
    questions.focus();
    questions.click();
    fixture.detectChanges();

    pending.next({ ...draft, title: 'Saved while away' });
    fixture.detectChanges();
    expect(document.activeElement).toBe(questions);
    expect(root.querySelector<HTMLElement>('section[aria-label="Settings"]')?.hidden).toBe(true);
  });

  it.each([409, 503])('keeps metadata edits after a failed save (%i) unless the author confirms reload', status => {
    const { change, dirty, form, submit, fixture, root, read } =
      openEditorMetadata(vi.fn().mockReturnValue(throwError(() => new HttpErrorResponse({ status }))));
    change('textarea', 'Keep these instructions');
    submit();
    fixture.detectChanges();
    expect(dirty()).toBe(true);
    expect(warnsBeforeUnload()).toBe(true);
    const confirmation = vi.spyOn(window, 'confirm').mockReturnValue(false);
    try {
      const reload = root.querySelector<HTMLButtonElement>('[role="alert"] + button')!;
      const initialReads = read.mock.calls.length;
      reload.click();
      fixture.detectChanges();
      expect(read).toHaveBeenCalledTimes(initialReads);
      expect(form.querySelector('textarea')?.value).toBe('Keep these instructions');
      confirmation.mockReturnValue(true);
      reload.click();
      fixture.detectChanges();
      expect(read).toHaveBeenCalledTimes(initialReads + 1);
      expect(dirty()).toBe(false);
    } finally {
      confirmation.mockRestore();
    }
  });

  it('clears prior metadata edits and ignores a late save receipt after an authorization recheck', () => {
    const pending = new Subject();
    const { change, draft, submit, fixture, root, dirty } = openEditorMetadata(vi.fn().mockReturnValue(pending));
    change('input', 'Prior actor title');
    submit();
    authorizationRevision.update(revision => revision + 1);
    fixture.detectChanges();
    pending.next({ ...draft, title: 'Prior actor title' });
    fixture.detectChanges();
    expect(root.textContent).not.toContain('Prior actor title');
    expect(root.querySelector('[aria-label="Edit draft details · Original"]')).not.toBeNull();
    expect(dirty()).toBe(false);
  });


  it.each([
    ['allow', false], ['deny', false], ['replace actor', false],
    ['allow', true], ['deny', true], ['replace actor', true],
  ] as const)('handles unsaved questions during an authorization recheck (%s, selection loading: %s)', (result, loadingGap) => {
    const form = { id: 'survey', title: 'Original', versionNo: 1, canReadHistory: true };
    const draft = { revision: 1, questions: [], sections: [] };
    const recheck = new Subject<typeof form>();
    let checking = false;
    const read = vi.fn((path: string) => {
      if (path.endsWith('/question-draft')) return of(draft);
      if (path === 'workspaces/workspace/survey-forms/survey') return checking ? recheck : of(form);
      return of({ items: [] });
    });
    const selection = signal<{ workspaceId: string | null; status: string }>({ workspaceId: 'workspace', status: 'selected' });
    const fixture = render(read, undefined, selection, 'edit', form.id);
    const root: HTMLElement = fixture.nativeElement;
    const button = [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === 'Add text question')!;
    button.click();
    fixture.detectChanges();
    let question = root.querySelector<HTMLInputElement>('app-aq-draft-question-card input')!;
    question.value = 'Retain my question';
    question.dispatchEvent(new Event('input'));
    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(true);

    checking = true;
    if (loadingGap) selection.set({ workspaceId: null, status: 'loading' });
    authorizationRevision.update(revision => revision + 1);
    fixture.detectChanges();
    expect(root.querySelector('app-aq-draft-question-card')).toBeNull();
    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(true);

    if (result === 'replace actor') {
      currentUser.set({ userId: 'different', displayName: 'Replacement' });
      fixture.detectChanges();
    }
    if (loadingGap) {
      selection.set({ workspaceId: 'workspace', status: 'selected' });
      fixture.detectChanges();
      expect(root.querySelector('app-aq-draft-question-card')).toBeNull();
    }
    if (result === 'deny') recheck.error(new HttpErrorResponse({ status: 403 }));
    else recheck.next(form);
    fixture.detectChanges();

    question = root.querySelector<HTMLInputElement>('app-aq-draft-question-card input')!;
    expect(question?.value).toBe(result === 'allow' ? 'Retain my question' : undefined);
    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(result === 'allow');
  });

  it('offers Workspace theme settings only after the protected read and clears inherited overrides by revision', () => {
    const path = 'workspaces/workspace/survey-appearance';
    const tokens = {
      background: '#FFFFFF', text: '#29374C', actionBackground: '#315BD8', actionText: '#F0F4FA',
      mode: 'light', font: 'systemSerif', radius: 'medium', spacing: 'comfortable',
    };
    const sources = Object.fromEntries(Object.keys(tokens).map(key => [key, key === 'font' ? 'workspace' : 'default']));
    const read = vi.fn().mockImplementation((request: string) => request === path
      ? of({ revision: 7, overrides: { font: 'systemSerif' }, tokens, sources, contrastIssues: [] })
      : of({ items: [] }));
    const command = vi.fn().mockReturnValue(of({
      revision: 8, overrides: {}, tokens: { ...tokens, font: 'coglatas' },
      sources: { ...sources, font: 'default' }, contrastIssues: [],
    }));

    const fixture = render(read, command);
    const root = fixture.nativeElement as HTMLElement;
    const panel = root.querySelector('app-aq-appearance-settings')!;
    const button = (label: string) => [...panel.querySelectorAll('button')].find(item => item.textContent?.trim() === label)!;
    expect(panel.querySelector('select')).toBeNull();
    button('Load Workspace theme').click();
    fixture.detectChanges();
    expect(read).toHaveBeenLastCalledWith(path);
    expect(panel.textContent).toContain('systemSerif · Workspace');
    const font = [...panel.querySelectorAll('label')].find(item => item.textContent?.trim().startsWith('Font'))
      ?.querySelector('select')!;
    font.value = '';
    font.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    button('Save Workspace theme').click();
    fixture.detectChanges();
    expect(command).toHaveBeenCalledExactlyOnceWith('PUT', path, { expectedRevision: 7, overrides: {} });
    expect(panel.textContent).toContain('coglatas · Default');

    read.mockReturnValueOnce(throwError(() => ({ status: 404 })));
    button('Reload Workspace theme').click();
    fixture.detectChanges();
    expect(panel.querySelector('select')).toBeNull();
    expect(panel.textContent).not.toContain('coglatas · Default');
  });

  it.each(['', AQ_PRESENTATION_FEEDBACK_TEMPLATE])(
    'creates a Workspace survey draft without an Event for template version "%s"', template => {
    const read = vi.fn()
      .mockReturnValueOnce(of({ items: [] }))
      .mockReturnValueOnce(of({ items: [{ id: 'survey', title: 'A workspace survey' }] }));
    const command = vi.fn().mockReturnValue(of({ id: 'survey', versionNo: 1 }));
    const fixture = render(read, command);
    expect(read).toHaveBeenCalledWith('workspaces/workspace/survey-forms', {});
    const input: HTMLInputElement = fixture.nativeElement.querySelector('input');
    input.value = '  A workspace survey  ';
    input.dispatchEvent(new Event('input'));
    const select: HTMLSelectElement = fixture.nativeElement.querySelector('select');
    select.value = template;
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    fixture.nativeElement.querySelector('form').dispatchEvent(new Event('submit'));
    fixture.detectChanges();

    expect(command).toHaveBeenCalledExactlyOnceWith('POST', 'forms',
      { owner: { scopeType: 'workspace', scopeId: 'workspace' }, purpose: 'survey', title: 'A workspace survey',
        ...(template ? { standardTemplateVersion: template } : {}) });
    expect(select.value).toBe('');
    expect(fixture.nativeElement.querySelector('li').textContent).toContain('A workspace survey');
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('keeps the applied filters on the next page and clears them together', () => {
    const read = vi.fn()
      .mockReturnValueOnce(of({ items: [{ id: 'initial', title: 'Unfiltered survey' }] }))
      .mockReturnValueOnce(of({ items: [{ id: 'match', title: 'First match' }], nextCursor: 'next' }))
      .mockReturnValueOnce(of({ items: [{ id: 'next', title: 'Second match' }] }))
      .mockReturnValueOnce(of({ items: [{ id: 'initial', title: 'Unfiltered survey' }] }));
    const fixture = render(read);
    const root = fixture.nativeElement as HTMLElement;
    const input = root.querySelector<HTMLInputElement>('input[type=search]')!;
    const filters = input.form!;
    const state = filters.querySelector('select')!;
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label)!;
    expect(filters.querySelector('button[type=submit]')?.classList.contains('coglatas-button--secondary')).toBe(true);
    expect(root.querySelector('.aq-catalogue-row .coglatas-button--secondary')?.getAttribute('aria-label'))
      .toContain('Unfiltered survey');
    input.value = '  replies  ';
    input.dispatchEvent(new Event('input'));
    state.value = 'published';
    state.dispatchEvent(new Event('change'));
    filters.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();
    expect(read).toHaveBeenLastCalledWith('workspaces/workspace/survey-forms', { search: 'replies', state: 'published' });
    expect(root.textContent).not.toContain('Unfiltered survey');

    button('Load more').click();
    fixture.detectChanges();
    expect(read).toHaveBeenLastCalledWith('workspaces/workspace/survey-forms', { cursor: 'next', search: 'replies', state: 'published' });
    expect(root.textContent).toContain('First match');
    expect(root.textContent).toContain('Second match');

    button('Clear filters').click();
    fixture.detectChanges();
    expect(read).toHaveBeenLastCalledWith('workspaces/workspace/survey-forms', {});
    expect(root.textContent).toContain('Unfiltered survey');
  });

  it('sends the reviewed publication version when an authorized operator updates published metadata', () => {
    const published = { id: 'published', title: 'Published survey', versionNo: 3, canEditPublishedMetadata: true };
    const updated = { ...published, title: 'Renamed published survey' };
    const read = vi.fn().mockReturnValueOnce(of({ items: [published] }))
      .mockReturnValueOnce(of({ items: [updated] }));
    const command = vi.fn().mockReturnValue(of(updated));
    const fixture = render(read, command);
    const root = fixture.nativeElement as HTMLElement;
    root.querySelector<HTMLButtonElement>('button[aria-label="Edit published details · Published survey"]')!.click();
    fixture.detectChanges();
    const form = root.querySelector<HTMLFormElement>('li form')!;
    form.querySelector('input')!.value = updated.title;
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();

    expect(command).toHaveBeenCalledExactlyOnceWith('PATCH', 'forms/published/metadata', {
      expectedTitle: published.title, expectedDescription: null, title: updated.title, description: null,
      expectedVersionNo: published.versionNo,
    });
    expect(root.textContent).toContain(updated.title);
  });

  it('preserves typed input during a same-actor session metadata refresh', () => {
    const read = vi.fn().mockReturnValue(of({ items: [] }));
    const fixture = render(read);
    const input = (fixture.nativeElement as HTMLElement).querySelector('input')!;
    input.value = 'Unsaved survey title';
    input.dispatchEvent(new Event('input'));

    currentUser.set({ userId: 'person', displayName: 'Renamed Operator' });
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).querySelector('input')).toBe(input);
    expect(input.value).toBe('Unsaved survey title');
    expect(read).toHaveBeenCalledTimes(1);
  });

  it.each(['same actor', 'replacement actor', 'submitted draft'])(
    'keeps only unsubmitted same-scope Survey details during Workspace authorization loading for %s', outcome => {
      const read = vi.fn().mockReturnValue(of({ canOpenCatalogue: true }));
      const command = vi.fn().mockReturnValue(new Subject());
      const selected: WorkspaceSelectionSnapshot = { status: 'selected', workspaceId: 'workspace', source: 'route' };
      const selection = signal<WorkspaceSelectionSnapshot>(selected);
      const fixture = render(read, command, selection, 'create');
      const root = fixture.nativeElement as HTMLElement;
      const creation = () => root.querySelector('form')!;
      const title = creation().querySelector('input')!;
      const description = creation().querySelector('textarea')!;
      title.value = 'New Workspace Survey';
      title.dispatchEvent(new Event('input'));
      description.value = 'Locally entered description';
      description.dispatchEvent(new Event('input'));

      if (outcome === 'submitted draft') {
        creation().dispatchEvent(new Event('submit', { cancelable: true }));
        expect(command).toHaveBeenCalledOnce();
      }
      selection.set({ status: 'loading', workspaceId: null, source: null });
      authorizationRevision.update(value => value + 1);
      fixture.detectChanges();
      expect(root.querySelector('form')).toBeNull();

      if (outcome === 'replacement actor') {
        currentUser.set({ userId: 'replacement', displayName: 'Replacement Operator' });
        fixture.detectChanges();
      }
      selection.set(selected);
      fixture.detectChanges();

      const retainedTitle = creation().querySelector('input')!.value;
      const retainedDescription = creation().querySelector('textarea')!.value;
      if (outcome === 'same actor') {
        expect(retainedTitle).toBe(title.value);
        expect(retainedDescription).toBe(description.value);
        creation().dispatchEvent(new Event('submit', { cancelable: true }));
        expect(command).toHaveBeenCalledExactlyOnceWith('POST', 'forms', {
          owner: { scopeType: 'workspace', scopeId: 'workspace' },
          purpose: 'survey', title: 'New Workspace Survey', description: 'Locally entered description',
        });
      } else {
        expect(retainedTitle).toBe('');
        expect(retainedDescription).toBe('');
      }
    });

  it('discards an old Workspace list response after same-route actor replacement', () => {
    const stale = new Subject();
    const read = vi.fn().mockReturnValueOnce(stale).mockReturnValue(of({ items: [] }));
    const fixture = render(read);
    currentUser.set({ userId: 'different-person', displayName: 'Replacement Operator' });
    stale.next({ items: [{ id: 'hidden', title: 'Prior actor survey' }] });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('Prior actor survey');
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('clears protected catalogue results and rechecks access on authorization invalidation', () => {
    const current = new Subject();
    const read = vi.fn().mockReturnValueOnce(of({ items: [{ id: 'survey', title: 'Protected survey' }] }))
      .mockReturnValue(current);
    const fixture = render(read);
    expect(fixture.nativeElement.textContent).toContain('Protected survey');
    authorizationRevision.update(value => value + 1);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('Protected survey');
    current.error(new HttpErrorResponse({ status: 403 }));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('form')).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('updates unpublished survey details using the displayed baseline and reloads the catalogue', () => {
    const draft = { id: 'draft', title: 'Original draft', description: 'Original description', versionNo: 1 };
    const published = { id: 'published', title: 'Published survey', versionNo: 2 };
    const updated = { ...draft, title: 'Renamed draft', description: null };
    const read = vi.fn().mockReturnValueOnce(of({ items: [draft, published] }))
      .mockReturnValueOnce(of({ items: [updated, published] }));
    const command = vi.fn().mockReturnValue(of(updated));
    const fixture = render(read, command);
    const root = fixture.nativeElement as HTMLElement;
    const edit = () => root.querySelector<HTMLButtonElement>('button[aria-label="Edit draft details · Original draft"]');
    expect(root.querySelector('button[aria-label="Edit published details · Published survey"]')).toBeNull();
    edit()!.click();
    fixture.detectChanges();
    const form = root.querySelector<HTMLFormElement>('li form')!;
    form.querySelector('input')!.value = ' Renamed draft ';
    form.querySelector('textarea')!.value = '';
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();

    expect(command).toHaveBeenCalledExactlyOnceWith('PATCH', 'forms/draft/metadata', {
      expectedTitle: draft.title, expectedDescription: draft.description, title: updated.title, description: null,
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(root.textContent).toContain(updated.title);
    expect(root.querySelector('li form')).toBeNull();
  });

  it('saves a changed confirmation message using the displayed baseline', () => {
    const draft = { id: 'draft', title: 'Original draft', confirmationMessage: 'Original message', versionNo: 1 };
    const updated = { ...draft, confirmationMessage: 'Updated message' };
    const read = vi.fn().mockReturnValueOnce(of({ items: [draft] })).mockReturnValueOnce(of({ items: [updated] }));
    const command = vi.fn().mockReturnValue(of(updated));
    const fixture = render(read, command);
    const root = fixture.nativeElement as HTMLElement;
    root.querySelector<HTMLButtonElement>('button[aria-label="Edit draft details · Original draft"]')!.click();
    fixture.detectChanges();

    const form = root.querySelector<HTMLFormElement>('li form')!;
    const message = form.querySelector<HTMLTextAreaElement>('textarea[aria-describedby="aq-survey-confirmation-help"]')!;
    expect(message.value).toBe(draft.confirmationMessage);
    message.value = ' Updated message ';
    message.dispatchEvent(new Event('input'));
    form.dispatchEvent(new Event('submit', { cancelable: true }));

    expect(command).toHaveBeenCalledExactlyOnceWith('PATCH', 'forms/draft/metadata', {
      expectedTitle: draft.title, expectedDescription: null, title: draft.title, description: null,
      confirmation: { expectedMessage: draft.confirmationMessage, message: updated.confirmationMessage },
    });
  });
  it('saves the reviewed default content language and translations without replacing live instructions', () => {
    const draft = { id: 'draft', title: 'Original draft', description: 'Live instructions', versionNo: 1 };
    const contentSettings = { defaultLanguage: 'ja', instructionsJa: '日本語の説明', instructionsEn: 'Read this first' };
    const updated = { ...draft, contentSettings };
    const read = vi.fn().mockReturnValueOnce(of({ items: [draft] })).mockReturnValueOnce(of({ items: [updated] }));
    const command = vi.fn().mockReturnValue(of(updated));
    const fixture = render(read, command);
    const root = fixture.nativeElement as HTMLElement;
    root.querySelector<HTMLButtonElement>('button[aria-label="Edit draft details · Original draft"]')!.click();
    fixture.detectChanges();

    const form = root.querySelector<HTMLFormElement>('li form')!;
    const locale = form.querySelector<HTMLSelectElement>('select[aria-describedby="aq-survey-localization-help"]')!;
    locale.value = 'ja';
    locale.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    const japanese = form.querySelector<HTMLTextAreaElement>('textarea[lang="ja"]')!;
    const english = form.querySelector<HTMLTextAreaElement>('textarea[lang="en"]')!;
    japanese.value = contentSettings.instructionsJa;
    english.value = ` ${contentSettings.instructionsEn} `;
    japanese.dispatchEvent(new Event('input'));
    english.dispatchEvent(new Event('input'));
    form.dispatchEvent(new Event('submit', { cancelable: true }));

    expect(command).toHaveBeenCalledExactlyOnceWith('PATCH', 'forms/draft/metadata', {
      expectedTitle: draft.title, expectedDescription: draft.description, title: draft.title, description: draft.description,
      contentSettings: { expected: null, settings: contentSettings },
    });
  });

  it('reopens a selected draft only after fresh authorization for the same actor', () => {
    const renewedPage = new Subject();
    const cataloguePath = 'workspaces/workspace/survey-forms/survey';
    const initialForm = { id: 'survey', title: 'Previous draft title', versionNo: 1 };
    let catalogueReads = 0;
    const read = vi.fn((path: string) => {
      if (path === cataloguePath) {
        catalogueReads++;
        if (catalogueReads === 1) return of(initialForm);
        if (catalogueReads === 2) return renewedPage;
        return of({ ...initialForm, title: 'Replacement actor draft' });
      }
      return path.endsWith('/question-draft') ? of({ revision: 0, questions: [] }) : of({ items: [] });
    });
    const fixture = render(read, undefined, undefined, 'edit', initialForm.id);
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('app-aq-workspace-draft-editor')).not.toBeNull();

    authorizationRevision.update(value => value + 1);
    fixture.detectChanges();
    expect(root.querySelector('app-aq-workspace-draft-editor')).toBeNull();
    expect(root.textContent).not.toContain('Previous draft title');
    renewedPage.next({ ...initialForm, title: 'Current draft title' });
    fixture.detectChanges();
    expect(root.querySelector('app-aq-workspace-draft-editor')?.textContent).toContain('Current draft title');

    currentUser.set({ userId: 'another-operator', displayName: 'Replacement' });
    fixture.detectChanges();
    expect(root.querySelector('app-aq-workspace-draft-editor')?.textContent).toContain('Replacement actor draft');
    expect(root.textContent).not.toContain('Current draft title');
  });

  it.each(['same actor', 'replacement actor', 'confirmed denial'])(
    'restores an open draft across selection revalidation for %s only with current access', outcome => {
      const cataloguePath = 'workspaces/workspace/survey-forms/survey';
      const initialForm = { id: 'survey', title: 'Prior protected draft', versionNo: 1 };
      const renewedPage = new Subject();
      let catalogueReads = 0;
      const read = vi.fn((path: string) => path === cataloguePath
        ? (++catalogueReads === 1 ? of(initialForm) : renewedPage)
        : path.endsWith('/question-draft') ? of({ revision: 0, questions: [] }) : of({ items: [] }));
      const selected: WorkspaceSelectionSnapshot = { status: 'selected', workspaceId: 'workspace', source: 'route' };
      const selection = signal<WorkspaceSelectionSnapshot>(selected);
      const fixture = render(read, undefined, selection, 'edit', initialForm.id);
      const root = fixture.nativeElement as HTMLElement;
      expect(root.querySelector('app-aq-workspace-draft-editor')).not.toBeNull();

      selection.set({ status: 'loading', workspaceId: null, source: null });
      authorizationRevision.update(value => value + 1);
      fixture.detectChanges();
      expect(root.querySelector('app-aq-workspace-draft-editor')).toBeNull();
      expect(root.textContent).not.toContain(initialForm.title);
      expect(catalogueReads).toBe(1);

      if (outcome === 'replacement actor') currentUser.set({ userId: 'new-person', displayName: 'New operator' });
      if (outcome === 'confirmed denial') selection.set({ status: 'unavailable', workspaceId: null, source: null });
      fixture.detectChanges();
      selection.set(selected);
      fixture.detectChanges();
      expect(root.querySelector('app-aq-workspace-draft-editor')).toBeNull();
      expect(catalogueReads).toBe(2);

      if (outcome === 'confirmed denial') renewedPage.error(new HttpErrorResponse({ status: 403 }));
      else renewedPage.next({ ...initialForm, title: 'Fresh authorized draft' });
      fixture.detectChanges();
      if (outcome !== 'confirmed denial') {
        const editor = root.querySelector('app-aq-workspace-draft-editor');
        expect(editor).not.toBeNull();
        expect(editor!.textContent).toContain('Fresh authorized draft');
      } else {
        expect(root.querySelector('app-aq-workspace-draft-editor')).toBeNull();
      }
    });

  it.each(['new draft', 'same revision', 'changed revision', 'changed version', 'already persisted', 'replacement actor'])(
    'recovers an unsaved draft after authorization only within the current draft boundary for %s', outcome => {
      const catalogue = 'workspaces/workspace/survey-forms/survey';
      const form = { id: 'survey', title: 'Workspace draft', versionNo: 1 };
      const field = { fieldKey: 'versioned-question', label: 'Saved question', type: 'text', required: false };
      const latest = { ...field, label: 'Another writer saved' };
      const local = { ...field, label: 'Unsaved question' };
      let questionReads = 0;
      const read = vi.fn((path: string) => {
        if (path === catalogue) return of(questionReads > 0 && outcome === 'changed version' ? { ...form, versionNo: 2 } : form);
        if (!path.endsWith('/question-draft')) return of({ items: [] });
        questionReads++;
        if (outcome === 'new draft') return of({ revision: 0, questions: [] });
        if (questionReads > 1 && outcome === 'changed revision') {
          return of({ revision: 2, questions: [{ field: latest, versionNo: 2 }] });
        }
        if (questionReads > 1 && outcome === 'already persisted') {
          return of({ revision: 2, questions: [{ field: local, versionNo: 2 }] });
        }
        return of({ revision: 1, questions: [{ field, versionNo: 1 }] });
      });
      const command = vi.fn().mockReturnValue(of({ revision: 2, questions: [{ field: local, versionNo: 2 }] }));
      const selected: WorkspaceSelectionSnapshot = { status: 'selected', workspaceId: 'workspace', source: 'route' };
      const selection = signal<WorkspaceSelectionSnapshot>(selected);
      const fixture = render(read, command, selection, 'edit', form.id);
      const root = fixture.nativeElement as HTMLElement;
      const editor = () => root.querySelector('app-aq-workspace-draft-editor');
      const questionInput = () => editor()?.querySelector<HTMLInputElement>('form app-aq-common-question-row input[type=text]');
      if (outcome === 'new draft') {
        [...editor()!.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Add text question')!.click();
        fixture.detectChanges();
      }
      const question = questionInput()!;
      question.value = local.label;
      question.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      expect(command).not.toHaveBeenCalled();

      selection.set({ status: 'loading', workspaceId: null, source: null });
      authorizationRevision.update(value => value + 1);
      fixture.detectChanges();
      expect(editor()).toBeNull();
      expect(root.textContent).not.toContain('Unsaved question');

      if (outcome === 'replacement actor') {
        currentUser.set({ userId: 'replacement', displayName: 'Replacement Operator' });
        fixture.detectChanges();
      }
      selection.set(selected);
      fixture.detectChanges();

      if (outcome === 'replacement actor') {
        expect(questionInput()?.value).toBe(field.label);
        expect(questionReads).toBe(2);
      } else {
        expect(questionInput()?.value).toBe(local.label);
        expect(questionReads).toBe(2);
        editor()!.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        if (outcome === 'changed revision') {
          expect(editor()!.querySelector('.aq-panel input[type=text]')).toHaveProperty('value', latest.label);
          expect(command).not.toHaveBeenCalled();
        } else if (outcome === 'changed version' || outcome === 'already persisted') {
          expect(command).not.toHaveBeenCalled();
        } else if (outcome === 'new draft') {
          expect(command).toHaveBeenCalledExactlyOnceWith('PUT', 'forms/survey/question-draft', {
            expectedVersionNo: 0,
            fields: [expect.objectContaining({ fieldKey: expect.any(String), label: local.label, type: 'text' })],
          });
        } else {
          expect(command).toHaveBeenCalledExactlyOnceWith('PATCH', 'forms/survey/question-draft/questions', {
            field: local, expectedVersionNo: 1,
          });
        }
      }
    });

  it('submits an optional survey description and shows the authoritative catalogue value', () => {
    const description = 'Synthetic instructions for respondents';
    const read = vi.fn().mockReturnValueOnce(of({ items: [] })).mockReturnValueOnce(of({
      items: [{ id: 'survey', title: 'Synthetic survey', description }],
    }));
    const command = vi.fn().mockReturnValue(of({ id: 'survey', versionNo: 1 }));
    const fixture = render(read, command);
    const form = (fixture.nativeElement as HTMLElement).querySelector('form')!;
    const title = form.querySelector('input')!;
    const field = form.querySelector('textarea')!;
    title.value = 'Synthetic survey';
    title.dispatchEvent(new Event('input'));
    field.value = description;
    field.dispatchEvent(new Event('input'));
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();

    expect(command).toHaveBeenCalledExactlyOnceWith('POST', 'forms', {
      owner: { scopeType: 'workspace', scopeId: 'workspace' }, purpose: 'survey',
      title: 'Synthetic survey', description,
    });
    expect(fixture.nativeElement.querySelector('li').textContent).toContain(description);
  });

  it('ignores a list response after the route loses its selected workspace', () => {
    const reply = new Subject<{ items: { id: string; title: string }[] }>();
    const read = vi.fn().mockReturnValue(reply);
    const selection = signal<{ workspaceId: string | null }>({ workspaceId: 'workspace' });
    const fixture = render(read, undefined, selection);
    selection.set({ workspaceId: null });
    reply.next({ items: [{ id: 'hidden', title: 'Protected survey' }] });
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).not.toContain('Protected survey');
    expect(fixture.nativeElement.querySelector('form')).toBeNull();
  });

  it('browses a scoped library and pins the selected version when creating a draft', () => {
    const command = vi.fn().mockReturnValue(of({ id: 'survey', versionNo: 1 }));
    const read = vi.fn().mockImplementation((path: string, query: { scopeType?: string }) =>
      of({ items: path === 'survey-templates' && query.scopeType === 'personal'
        ? [{ id: 'library-template', versionId: 'pinned-version', title: 'Personal template' }] : [] }));
    const fixture = render(read, command);
    const root = fixture.nativeElement as HTMLElement;
    const click = (label: string) => {
      const trigger = Array.from(root.querySelectorAll('button')).find(button => button.textContent?.trim() === label)!;
      trigger.focus();
      trigger.click();
      fixture.detectChanges();
    };
    click('Browse template library');
    click('Personal');
    expect(read).toHaveBeenLastCalledWith('survey-templates', { scopeType: 'personal', scopeId: 'person' });
    click('Personal template');
    expect(document.activeElement).toBe(root.querySelector('select'));
    const title = root.querySelector('input')!;
    title.value = 'Library copy';
    title.dispatchEvent(new Event('input'));
    expect(root.querySelector('select')?.value).toBe('pinned-version');
    root.querySelector('form')!.dispatchEvent(new Event('submit'));
    expect(command).toHaveBeenCalledExactlyOnceWith('POST', 'forms', {
      owner: { scopeType: 'workspace', scopeId: 'workspace' }, purpose: 'survey', title: 'Library copy',
      template: { templateId: 'library-template', templateVersionId: 'pinned-version', intentId: expect.any(String) },
    });
  });

  it('previews the protected immutable questions before choosing a template version', () => {
    const command = vi.fn().mockReturnValue(of({ id: 'survey', versionNo: 1 }));
    const read = vi.fn((path: string) => {
      if (path === 'survey-templates') return of({
        items: [{ id: 'template', versionId: 'pinned', title: 'Workshop template' }],
      });
      if (path === 'survey-templates/template/versions/pinned') return of({
        id: 'pinned', title: 'Workshop template', versionNo: 3,
        fields: [{ fieldKey: 'session', label: 'Which session helped you?', type: 'text', required: true }],
      });
      return of({ items: [] });
    });
    const fixture = render(read, command);
    const root: HTMLElement = fixture.nativeElement;
    const click = (label: string) => {
      [...root.querySelectorAll('button')].find(button => button.textContent?.trim() === label)!.click();
      fixture.detectChanges();
    };
    click('Browse template library');
    click('Preview template');
    expect(read).toHaveBeenLastCalledWith('survey-templates/template/versions/pinned');
    click('Preview form appearance');
    expect(root.textContent).toContain('Which session helped you?');
    expect(command).not.toHaveBeenCalled();
    click('Use this version');
    expect(root.querySelector('select')?.value).toBe('pinned');
    expect(root.querySelector('app-aq-design-preview')).toBeNull();
  });

  it('uses an explicitly selected historical Tenant template version from a later cursor page', () => {
    const personalVersions = new Subject<{ items: { id: string; title: string; versionNo: number }[] }>();
    const command = vi.fn().mockReturnValue(of({ id: 'survey', versionNo: 1 }));
    const read = vi.fn().mockImplementation((path: string, query: { scopeType?: string; cursor?: string }) => {
      if (path === 'survey-templates') {
        if (query.scopeType === 'tenant') return of({
          items: [{ id: 'tenant-template', versionId: 'new-version', title: 'Current Tenant template' }],
        });
        if (query.scopeType === 'personal') return of({
          items: [{ id: 'personal-template', versionId: 'personal-version', title: 'Personal template' }],
        });
      }
      if (path === 'survey-templates/personal-template/versions') return personalVersions;
      if (path === 'survey-templates/tenant-template/versions') return query.cursor
        ? of({ items: [{ id: 'old-version', title: 'Original Tenant template', versionNo: 1 }] })
        : of({ items: [{ id: 'new-version', title: 'Current Tenant template', versionNo: 2 }], nextCursor: 'older' });
      return of({ items: [] });
    });
    const fixture = render(read, command);
    const root = fixture.nativeElement as HTMLElement;
    const click = (label: string) => {
      const trigger = [...root.querySelectorAll('button')].find(button => button.textContent?.trim() === label)!;
      trigger.focus();
      trigger.click();
      fixture.detectChanges();
    };
    click('Browse template library');
    click('Personal');
    click('Versions');
    click('Tenant');
    expect(read).toHaveBeenLastCalledWith('survey-templates', { scopeType: 'tenant', scopeId: 'tenant' });
    personalVersions.next({ items: [{ id: 'late-personal-version', title: 'Late Personal version', versionNo: 1 }] });
    personalVersions.complete();
    fixture.detectChanges();
    expect(root.textContent).not.toContain('Late Personal version');

    click('Versions');
    expect(read).toHaveBeenLastCalledWith('survey-templates/tenant-template/versions', {});
    click('Load more');
    expect(read).toHaveBeenLastCalledWith('survey-templates/tenant-template/versions', { cursor: 'older' });
    expect(root.textContent).toContain('Current Tenant template (version 2)');
    click('Original Tenant template (version 1)');
    const template = root.querySelector('select');
    expect(template?.value).toBe('old-version');
    expect(document.activeElement).toBe(template);

    const title = root.querySelector('input')!;
    title.value = 'Historical library copy';
    title.dispatchEvent(new Event('input'));
    root.querySelector('form')!.dispatchEvent(new Event('submit'));
    expect(command).toHaveBeenCalledExactlyOnceWith('POST', 'forms', {
      owner: { scopeType: 'workspace', scopeId: 'workspace' }, purpose: 'survey', title: 'Historical library copy',
      template: { templateId: 'tenant-template', templateVersionId: 'old-version', intentId: expect.any(String) },
    });
  });

  it('clears a selected template after its protected version catalog becomes inaccessible', () => {
    let denied = false;
    const read = vi.fn().mockImplementation((path: string) => {
      if (path === 'survey-templates') return of({
        items: [{ id: 'template', versionId: 'version', title: 'Selected template' }],
      });
      if (path === 'survey-templates/template/versions' && denied) {
        return throwError(() => new HttpErrorResponse({ status: 404 }));
      }
      return of({ items: [] });
    });
    const fixture = render(read);
    const root = fixture.nativeElement as HTMLElement;
    const click = (label: string) => {
      [...root.querySelectorAll('button')].find(button => button.textContent?.trim() === label)!.click();
      fixture.detectChanges();
    };
    click('Browse template library');
    click('Selected template');
    expect(root.querySelector('select')?.value).toBe('version');
    click('Browse template library');
    denied = true;
    click('Versions');
    expect(root.querySelector('select')?.value).toBe('');
    expect(root.textContent).not.toContain('Selected template');
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Templates could not be loaded.');
  });

  it('shows retirement only for a Personal template and submits the reviewed revision after confirmation', () => {
    const response = new Subject<{ id: string; revision: number }>();
    const command = vi.fn().mockReturnValue(response);
    const template = { id: 'template', scope: 'personal', title: 'My template', revision: 7, versionId: 'version' };
    let retired = false;
    const read = vi.fn().mockImplementation((path: string, query: { scopeType?: string }) => {
      if (path !== 'survey-templates') return of({ items: [] });
      return of({ items: query.scopeType === 'personal'
        ? (retired ? [] : [template])
        : [{ ...template, id: 'shared', scope: query.scopeType, title: 'Shared template' }] });
    });
    const fixture = render(read, command);
    const root = fixture.nativeElement as HTMLElement;
    const control = (label: string) => [...root.querySelectorAll('button')].find(button => button.textContent?.trim() === label);
    const click = (label: string) => {
      control(label)!.click();
      fixture.detectChanges();
    };
    click('Browse template library');
    expect(control('Retire')).toBeUndefined();
    click('Tenant');
    expect(control('Retire')).toBeUndefined();
    click('Personal');
    click('My template');
    expect(root.querySelector('select')?.value).toBe('version');
    click('Browse template library');
    click('Retire');
    expect(root.textContent).toContain('Reviewed revision 7');
    expect(document.activeElement).toBe(control('Cancel retirement'));
    expect(command).not.toHaveBeenCalled();
    click('Cancel retirement');
    expect(command).not.toHaveBeenCalled();

    click('Retire');
    click('Confirm retirement');
    expect(command).toHaveBeenCalledExactlyOnceWith('POST', 'survey-templates/template/retire', { expectedRevision: 7 });
    expect(control('Confirm retirement')?.disabled).toBe(true);
    retired = true;
    response.next({ id: 'template', revision: 8 });
    response.complete();
    fixture.detectChanges();
    expect(root.querySelector('select')?.value).toBe('');
    expect(control('Retire')).toBeUndefined();
    expect(root.textContent).toContain('Template retired.');
    expect(document.activeElement).toBe(control('Browse template library'));
  });

  it('reloads a stale Personal template retirement without retrying the write', () => {
    let revision = 4;
    const command = vi.fn().mockImplementation(() => {
      revision = 5;
      return throwError(() => new HttpErrorResponse({ status: 409 }));
    });
    const read = vi.fn().mockImplementation((path: string, query: { scopeType?: string }) =>
      of({ items: path === 'survey-templates' && query.scopeType === 'personal'
        ? [{ id: 'template', scope: 'personal', title: 'My template', revision, versionId: 'version-' + revision }]
        : [] }));
    const fixture = render(read, command);
    const root = fixture.nativeElement as HTMLElement;
    const click = (label: string) => {
      [...root.querySelectorAll('button')].find(button => button.textContent?.trim() === label)!.click();
      fixture.detectChanges();
    };
    click('Browse template library');
    click('Personal');
    click('Retire');
    click('Confirm retirement');
    expect(command).toHaveBeenCalledExactlyOnceWith('POST', 'survey-templates/template/retire', { expectedRevision: 4 });
    expect(root.querySelector('[role=alert]')?.textContent).toContain('The template changed.');
    expect(read).toHaveBeenLastCalledWith('survey-templates', { scopeType: 'personal', scopeId: 'person' });

    click('Retire');
    expect(root.textContent).toContain('Reviewed revision 5');
    expect(command).toHaveBeenCalledTimes(1);
  });
});
