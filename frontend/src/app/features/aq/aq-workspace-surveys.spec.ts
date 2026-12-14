import { signal, type Signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { AuthSessionFacade } from '../../core/auth/auth-session.facade';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { WorkspaceSelectionFacade, type WorkspaceSelectionSnapshot } from '../../core/workspace/workspace-selection.facade';
import { AQ_PRESENTATION_FEEDBACK_TEMPLATE, AqApi } from './aq-api';
import { AqWorkspaceSurveys } from './aq-workspace-surveys';

describe('AQ workspace survey forms', () => {
  const currentUser = signal({ userId: 'person', displayName: 'Operator' });
  const authorizationRevision = signal(0);
  const auth = { currentUser, currentTenant: () => ({ tenantId: 'tenant', isAvailable: true, isPlatformScope: false }) };

  beforeEach(() => {
    currentUser.set({ userId: 'person', displayName: 'Operator' });
    authorizationRevision.set(0);
  });
  function render(read: ReturnType<typeof vi.fn>, command?: ReturnType<typeof vi.fn>,
    selection: Signal<{ workspaceId: string | null }> = signal({ workspaceId: 'workspace' })) {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: AuthSessionFacade, useValue: auth },
        { provide: RealtimeFacade, useValue: { authorizationRevision } },
        { provide: WorkspaceSelectionFacade, useValue: { selection } },
        { provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ workspaceId: 'workspace' })) } },
        { provide: AqApi, useValue: { read, command } },
        { provide: I18nService, useValue: { locale: () => 'en', localeTag: () => 'en' } },
      ],
    });
    const fixture = TestBed.createComponent(AqWorkspaceSurveys);
    fixture.detectChanges();
    return fixture;
  }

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
      const read = vi.fn().mockReturnValue(of({ items: [] }));
      const command = vi.fn().mockReturnValue(new Subject());
      const selected: WorkspaceSelectionSnapshot = { status: 'selected', workspaceId: 'workspace', source: 'route' };
      const selection = signal<WorkspaceSelectionSnapshot>(selected);
      const fixture = render(read, command, selection);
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

  it('reopens a selected draft only after fresh authorization for the same actor', () => {
    const renewedPage = new Subject();
    const cataloguePath = 'workspaces/workspace/survey-forms';
    const initialForm = { id: 'survey', title: 'Previous draft title', versionNo: 1 };
    let catalogueReads = 0;
    const read = vi.fn((path: string) => {
      if (path === cataloguePath) {
        catalogueReads++;
        if (catalogueReads === 1) return of({ items: [initialForm] });
        if (catalogueReads === 2) return renewedPage;
        return of({ items: [{ ...initialForm, title: 'Replacement actor draft' }] });
      }
      return path.endsWith('/question-draft') ? of({ revision: 0, questions: [] }) : of({ items: [] });
    });
    const fixture = render(read);
    const root = fixture.nativeElement as HTMLElement;
    root.querySelector<HTMLButtonElement>('button[aria-label="Edit draft · Previous draft title"]')!.click();
    fixture.detectChanges();
    expect(root.querySelector('app-aq-workspace-draft-editor')).not.toBeNull();

    authorizationRevision.update(value => value + 1);
    fixture.detectChanges();
    expect(root.querySelector('app-aq-workspace-draft-editor')).toBeNull();
    expect(root.textContent).not.toContain('Previous draft title');
    renewedPage.next({ items: [{ ...initialForm, title: 'Current draft title' }] });
    fixture.detectChanges();
    expect(root.querySelector('app-aq-workspace-draft-editor')?.textContent).toContain('Current draft title');

    currentUser.set({ userId: 'another-operator', displayName: 'Replacement' });
    fixture.detectChanges();
    expect(root.querySelector('app-aq-workspace-draft-editor')).toBeNull();
    expect(root.textContent).toContain('Replacement actor draft');
  });

  it.each(['same actor', 'replacement actor', 'confirmed denial'])(
    'restores an open draft across selection revalidation for %s only with current access', outcome => {
      const cataloguePath = 'workspaces/workspace/survey-forms';
      const initialForm = { id: 'survey', title: 'Prior protected draft', versionNo: 1 };
      const renewedPage = new Subject();
      let catalogueReads = 0;
      const read = vi.fn((path: string) => path === cataloguePath
        ? (++catalogueReads === 1 ? of({ items: [initialForm] }) : renewedPage)
        : path.endsWith('/question-draft') ? of({ revision: 0, questions: [] }) : of({ items: [] }));
      const selected: WorkspaceSelectionSnapshot = { status: 'selected', workspaceId: 'workspace', source: 'route' };
      const selection = signal<WorkspaceSelectionSnapshot>(selected);
      const fixture = render(read, undefined, selection);
      const root = fixture.nativeElement as HTMLElement;
      root.querySelector<HTMLButtonElement>('button[aria-label="Edit draft · Prior protected draft"]')!.click();
      fixture.detectChanges();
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

      renewedPage.next({ items: [{ ...initialForm, title: 'Fresh authorized draft' }] });
      fixture.detectChanges();
      if (outcome === 'same actor') {
        const editor = root.querySelector('app-aq-workspace-draft-editor');
        expect(editor).not.toBeNull();
        expect(editor!.textContent).toContain('Fresh authorized draft');
      } else {
        expect(root.querySelector('app-aq-workspace-draft-editor')).toBeNull();
      }
    });

  it.each(['new draft', 'same revision', 'changed revision', 'already persisted', 'replacement actor'])(
    'recovers an unsaved draft after authorization only within the current draft boundary for %s', outcome => {
      const catalogue = 'workspaces/workspace/survey-forms';
      const form = { id: 'survey', title: 'Workspace draft', versionNo: 1 };
      const field = { fieldKey: 'versioned-question', label: 'Saved question', type: 'text', required: false };
      const latest = { ...field, label: 'Another writer saved' };
      const local = { ...field, label: 'Unsaved question' };
      let questionReads = 0;
      const read = vi.fn((path: string) => {
        if (path === catalogue) return of({ items: [form] });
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
      const fixture = render(read, command, selection);
      const root = fixture.nativeElement as HTMLElement;
      const editor = () => root.querySelector('app-aq-workspace-draft-editor');
      const questionInput = () => editor()?.querySelector<HTMLInputElement>('form app-aq-common-question-row input[type=text]');
      root.querySelector<HTMLButtonElement>('button[aria-label="Edit draft · Workspace draft"]')!.click();
      fixture.detectChanges();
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
        expect(editor()).toBeNull();
        expect(questionReads).toBe(1);
      } else {
        expect(questionInput()?.value).toBe(local.label);
        expect(questionReads).toBe(2);
        editor()!.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        if (outcome === 'changed revision') {
          expect(editor()!.querySelector('.aq-panel input[type=text]')).toHaveProperty('value', latest.label);
          expect(command).not.toHaveBeenCalled();
        } else if (outcome === 'already persisted') {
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
