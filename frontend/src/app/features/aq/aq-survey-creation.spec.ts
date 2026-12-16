import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';

import { AuthSessionFacade, DEFAULT_AUTH_SESSION } from '../../core/auth/auth-session.facade';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { ActiveWorkspaceFacade } from '../../core/workspace/active-workspace.facade';
import { WorkspaceSelectionFacade, type WorkspaceSelectionSnapshot } from '../../core/workspace/workspace-selection.facade';
import { AqApi } from './aq-api';
import { AqSurveyCreation } from './aq-survey-creation';

const access = of({ canOpenCatalogue: true });
const template = { id: 'template-a', title: 'Workshop', versionId: 'version-2' };
const historical = { id: 'version-1', title: 'First workshop', versionNo: 1 };

function render(read = vi.fn().mockReturnValue(access), command = vi.fn(), fragment: string | null = null, duplicateId = '') {
  const authorizationRevision = signal(0);
  const initialSynchronizationSettled = signal(true);
  const currentUser = signal(DEFAULT_AUTH_SESSION.currentUser);
  const selection = signal<WorkspaceSelectionSnapshot>({ status: 'selected', workspaceId: 'workspace-a', source: 'route' });
  const transitionRevision = signal(0);
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: ActivatedRoute, useValue: {
        queryParamMap: of(convertToParamMap({ from: duplicateId })), paramMap: of(convertToParamMap({ workspaceId: 'workspace-a' })), snapshot: { fragment },
      } },
      { provide: AuthSessionFacade, useValue: {
        currentUser,
        currentTenant: () => DEFAULT_AUTH_SESSION.currentTenant,
      } },
      { provide: I18nService, useValue: { locale: () => 'en', localeTag: () => 'en' } },
      { provide: RealtimeFacade, useValue: { authorizationRevision, initialSynchronizationSettled } },
      { provide: ActiveWorkspaceFacade, useValue: { activeWorkspace: signal({ id: 'workspace-a', label: 'Workspace A' }) } },
      { provide: WorkspaceSelectionFacade, useValue: {
        selection, transitionRevision,
      } },
      { provide: AqApi, useValue: { read, command } },
    ],
  });
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
  const fixture = TestBed.createComponent(AqSurveyCreation);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const submit = () => {
    root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();
  };
  const click = (label: string) => {
    Array.from(root.querySelectorAll<HTMLButtonElement>('button'))
      .find(button => (button.getAttribute('aria-label') ?? button.textContent?.trim()) === label)!.click();
    fixture.detectChanges();
  };
  return {
    currentUser, authorizationRevision, initialSynchronizationSettled, selection, transitionRevision,
    fixture, root, navigate, submit, click,
  };
}

describe('AQ survey creation', () => {
  it('starts an invited author from the school template and retries the same creation intent', () => {
    const read = vi.fn().mockReturnValue(of({
      canOpenCatalogue: true, onlyOwnAuthoring: true, defaultTemplateMode: 'required',
      defaultTemplateAvailable: true, canSkipDefaultTemplate: false,
    }));
    const command = vi.fn().mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 502 })))
      .mockReturnValueOnce(of({ id: 'from-school-template' }));
    const { root, click, submit, navigate } = render(read, command, 'templates', 'unowned-form');
    expect(root.querySelector('button[aria-pressed="true"]')?.textContent?.trim()).toBe('School default template');
    expect(root.textContent).not.toContain('Blank form');
    expect(root.textContent).not.toContain('Browse template library');
    expect(root.textContent).not.toContain('Duplicate published survey');
    expect(read.mock.calls).toEqual([['forms/workspace-access', { workspaceId: 'workspace-a' }]]);
    root.querySelector<HTMLInputElement>('.confirmation input')!.value = 'Classroom feedback';
    submit();
    click('Retry the same creation');
    expect(command.mock.calls[0]).toEqual(['POST', 'forms', {
      owner: { scopeType: 'workspace', scopeId: 'workspace-a' }, purpose: 'survey',
      title: 'Classroom feedback', creationIntentId: expect.any(String),
    }]);
    expect(command.mock.calls[1]).toEqual(command.mock.calls[0]);
    expect(navigate).toHaveBeenCalledExactlyOnceWith(
      ['/workspaces', 'workspace-a', 'survey-forms', 'from-school-template', 'edit'], { replaceUrl: true },
    );
  });

  it('sends an explicit blank choice only when the optional school template may be skipped', () => {
    const read = vi.fn().mockReturnValue(of({
      canOpenCatalogue: true, defaultTemplateMode: 'default', defaultTemplateAvailable: true, canSkipDefaultTemplate: true,
    }));
    const command = vi.fn().mockReturnValue(of({ id: 'blank' }));
    const { root, click, submit } = render(read, command);
    expect(root.querySelector('button[aria-pressed="true"]')?.textContent?.trim()).toBe('School default template');
    click('Blank form');
    submit();
    expect(command).toHaveBeenCalledExactlyOnceWith('POST', 'forms', {
      owner: { scopeType: 'workspace', scopeId: 'workspace-a' }, purpose: 'survey', title: 'Untitled survey',
      skipDefaultTemplate: true,
    });
  });

  it('blocks an unavailable school default until creation access is refreshed', () => {
    const read = vi.fn().mockReturnValueOnce(of({
      canOpenCatalogue: true, defaultTemplateMode: 'default', defaultTemplateAvailable: false, canSkipDefaultTemplate: true,
    })).mockReturnValueOnce(access);
    const command = vi.fn().mockReturnValue(of({ id: 'blank' }));
    const { root, click, submit } = render(read, command);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('starting template is unavailable');
    expect(root.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
    expect(root.textContent).not.toContain('Blank form');
    submit();
    expect(command).not.toHaveBeenCalled();
    click('Try again');
    submit();
    expect(command).toHaveBeenCalledExactlyOnceWith('POST', 'forms', {
      owner: { scopeType: 'workspace', scopeId: 'workspace-a' }, purpose: 'survey', title: 'Untitled survey',
    });
  });

  it('requires a fresh selection after the server rejects a now-mandatory default', () => {
    const read = vi.fn().mockReturnValueOnce(access).mockReturnValueOnce(of({
      canOpenCatalogue: true, defaultTemplateMode: 'required', defaultTemplateAvailable: true,
    }));
    const command = vi.fn().mockReturnValueOnce(throwError(() => new HttpErrorResponse({
      status: 409, error: { code: 'DefaultTemplateRequired', message: 'A default template is required.' },
    }))).mockReturnValueOnce(of({ id: 'after-refresh' }));
    const { root, click, submit } = render(read, command);
    submit();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('setting changed');
    submit();
    expect(command).toHaveBeenCalledTimes(1);
    click('Try again');
    submit();
    expect(command.mock.calls[1][2]).toMatchObject({ creationIntentId: expect.any(String) });
  });

  it('only offers a blank draft when access is limited to own survey authoring', () => {
    const read = vi.fn().mockReturnValue(of({ canOpenCatalogue: true, onlyOwnAuthoring: true }));
    const { root } = render(read, vi.fn(), 'templates', 'unowned-form');
    expect(root.textContent).toContain('Blank form');
    expect(root.textContent).not.toContain('Browse template library');
    expect(root.textContent).not.toContain('Duplicate published survey');
    expect(read.mock.calls.map(([path]) => path)).toEqual(['forms/workspace-access']);
  });

  it('focuses the route heading once without recapturing focus on authorization refresh', async () => {
    const { authorizationRevision, fixture, root } = render();
    await fixture.whenStable();
    expect(document.activeElement).toBe(root.querySelector('h1'));

    const back = root.querySelector<HTMLAnchorElement>('.back')!;
    back.focus();
    authorizationRevision.set(1);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(back);
  });

  it('waits for initial authorization synchronization before showing editable inputs', () => {
    const { authorizationRevision, initialSynchronizationSettled, fixture, root } = render();
    initialSynchronizationSettled.set(false);
    fixture.detectChanges();
    expect(root.querySelector('form')).toBeNull();

    authorizationRevision.set(1);
    fixture.detectChanges();
    expect(root.querySelector('form')).toBeNull();

    initialSynchronizationSettled.set(true);
    fixture.detectChanges();
    expect(root.querySelector('form')).not.toBeNull();
  });
  it('keeps user-entered details through an asynchronous authorization refresh before creating', () => {
    const refresh = new Subject<{ canOpenCatalogue: boolean }>();
    const read = vi.fn().mockReturnValueOnce(access).mockReturnValueOnce(refresh);
    const command = vi.fn().mockReturnValue(of({ id: 'form-a' }));
    const { authorizationRevision, selection, transitionRevision, fixture, root, submit } = render(read, command);
    const input = root.querySelector<HTMLInputElement>('.confirmation input')!;
    input.value = 'Workshop survey';
    input.dispatchEvent(new Event('input'));
    const description = root.querySelector<HTMLTextAreaElement>('.confirmation textarea')!;
    description.value = 'Choose an activity.';
    description.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    selection.set({ status: 'loading', workspaceId: null, source: null });
    authorizationRevision.set(1);
    fixture.detectChanges();
    expect(root.querySelector('form')).toBeNull();
    expect(command).not.toHaveBeenCalled();

    selection.set({ status: 'selected', workspaceId: 'workspace-a', source: 'route' });
    transitionRevision.set(1);
    fixture.detectChanges();
    expect(root.querySelector('form')).toBeNull();
    refresh.next({ canOpenCatalogue: true });
    fixture.detectChanges();
    expect(root.querySelector<HTMLInputElement>('.confirmation input')?.value).toBe('Workshop survey');
    expect(root.querySelector<HTMLTextAreaElement>('.confirmation textarea')?.value).toBe('Choose an activity.');
    submit();
    expect(command).toHaveBeenCalledExactlyOnceWith('POST', 'forms', {
      owner: { scopeType: 'workspace', scopeId: 'workspace-a' }, purpose: 'survey',
      title: 'Workshop survey', description: 'Choose an activity.',
    });
  });

  it('creates a survey using the submitted input values', () => {
    const command = vi.fn().mockReturnValue(of({ id: 'form-a' }));
    const { root, submit } = render(undefined, command);
    root.querySelector<HTMLInputElement>('.confirmation input')!.value = 'Workshop survey';
    root.querySelector<HTMLTextAreaElement>('.confirmation textarea')!.value = 'Choose an activity.';
    submit();
    expect(command).toHaveBeenCalledWith('POST', 'forms', expect.objectContaining({
      title: 'Workshop survey', description: 'Choose an activity.',
    }));
  });

  it('clears the editable details when a different actor opens the creation screen', () => {
    const { currentUser, fixture, root } = render();
    const input = root.querySelector<HTMLInputElement>('.confirmation input')!;
    input.value = 'Workshop survey';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    currentUser.set({ ...currentUser()!, userId: 'another-actor' });
    fixture.detectChanges();

    expect(root.querySelector<HTMLInputElement>('.confirmation input')?.value).toBe('');
  });

  it('clears entered details after selecting a different Workspace', () => {
    const { selection, fixture, root } = render();
    const input = root.querySelector<HTMLInputElement>('.confirmation input')!;
    input.value = 'Workshop survey';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    selection.set({ status: 'selected', workspaceId: 'other-workspace', source: 'explicit' });
    fixture.detectChanges();
    expect(root.querySelector('form')).toBeNull();
    selection.set({ status: 'selected', workspaceId: 'workspace-a', source: 'route' });
    fixture.detectChanges();
    expect(root.querySelector<HTMLInputElement>('.confirmation input')?.value).toBe('');
  });

  it('creates a blank survey once and opens the exact returned editor', () => {
    const pending = new Subject<{ id: string }>();
    const command = vi.fn().mockReturnValue(pending);
    const { root, navigate, submit } = render(undefined, command);
    expect(root.textContent).toContain('Workspace A');
    const blank = root.querySelector<HTMLButtonElement>('.source-card button');
    expect(blank?.textContent?.trim()).toBe('Blank form');
    const description = root.querySelector('#' + blank?.getAttribute('aria-describedby'));
    expect(description?.textContent?.trim()).toBe('Build a survey one question at a time.');
    expect(blank?.contains(description)).toBe(false);
    submit();
    submit();
    expect(command).toHaveBeenCalledExactlyOnceWith('POST', 'forms', {
      owner: { scopeType: 'workspace', scopeId: 'workspace-a' }, purpose: 'survey', title: 'Untitled survey',
    });
    pending.next({ id: 'created-survey' });
    expect(navigate).toHaveBeenCalledExactlyOnceWith(
      ['/workspaces', 'workspace-a', 'survey-forms', 'created-survey', 'edit'], { replaceUrl: true },
    );
  });

  it('searches all authorized libraries on the server and carries the query into the next page', () => {
    const found = { id: 'outside-loaded-page', title: 'Workshop archived process', scope: 'personal', versionId: 'published-version' };
    const next = { ...found, id: 'another-match', title: 'Workshop facilitation', scope: 'tenant' };
    const read = vi.fn()
      .mockReturnValueOnce(access)
      .mockReturnValueOnce(of({ items: [template] }))
      .mockReturnValueOnce(of({ items: [template] }))
      .mockReturnValueOnce(of({ items: [found], nextCursor: 'matching-page' }))
      .mockReturnValueOnce(of({ items: [next] }));
    const command = vi.fn();
    const { root, click, fixture } = render(read, command, 'templates');
    click('All libraries');
    expect(read).toHaveBeenLastCalledWith('survey-templates', { scopeType: 'all', scopeId: 'workspace-a' });

    const search = root.querySelector<HTMLInputElement>('input[type="search"]')!;
    search.value = ' Workshop ';
    search.dispatchEvent(new Event('input'));
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    search.dispatchEvent(enter);
    fixture.detectChanges();

    expect(enter.defaultPrevented).toBe(true);
    expect(command).not.toHaveBeenCalled();
    expect(read).toHaveBeenLastCalledWith('survey-templates', { scopeType: 'all', scopeId: 'workspace-a', search: 'Workshop' });
    expect(root.textContent).toContain(found.title);
    click('Load more');
    expect(read).toHaveBeenLastCalledWith('survey-templates', {
      scopeType: 'all', scopeId: 'workspace-a', search: 'Workshop', cursor: 'matching-page',
    });
    expect(root.textContent).toContain(next.title);
  });

  it('previews the standard template and locks ambiguous non-idempotent creation', () => {
    const command = vi.fn().mockReturnValue(throwError(() => new HttpErrorResponse({ status: 0 })));
    const { root, click, submit, navigate } = render(undefined, command);
    click('Presentation feedback');
    const activeSource = root.querySelector('.source-card button[aria-pressed="true"]');
    expect(activeSource?.textContent?.trim()).toBe('Presentation feedback');
    expect(activeSource?.querySelector('.source-marker')?.getAttribute('aria-hidden')).toBe('true');
    expect(root.textContent).toContain('What stood out from the presentation?');
    submit();
    expect(command).toHaveBeenCalledExactlyOnceWith('POST', 'forms', expect.objectContaining({
      standardTemplateVersion: 'presentation-feedback-v1',
    }));
    expect(root.textContent).toContain('Creation could not be confirmed');
    expect(root.querySelector('form')).toBeNull();
    expect(root.textContent).not.toContain('Retry the same creation');
    expect(navigate).not.toHaveBeenCalled();
  });

  it('uses the exact reviewed version and reuses its creation intent after an uncertain result', () => {
    const read = vi.fn().mockReturnValueOnce(access)
      .mockReturnValueOnce(of({ items: [template] }))
      .mockReturnValueOnce(of({ items: [historical] }))
      .mockReturnValueOnce(of({ ...historical, fields: [
        { fieldKey: 'review', label: 'Which session helped most?', type: 'text', required: true },
      ] }));
    const command = vi.fn().mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 502 })))
      .mockReturnValueOnce(of({ id: 'from-template' }));
    const { root, click, submit, navigate } = render(read, command, 'templates');
    expect(read).toHaveBeenLastCalledWith('survey-templates', { scopeType: 'workspace', scopeId: 'workspace-a' });
    click('Versions · Workshop');
    click('Version 1 · First workshop');
    expect(read).toHaveBeenLastCalledWith('survey-templates/' + template.id + '/versions/' + historical.id);
    expect(root.textContent).toContain('Which session helped most?');
    submit();
    click('Retry the same creation');
    expect(command).toHaveBeenCalledTimes(2);
    expect(command.mock.calls[0][2]).toMatchObject({
      title: historical.title, template: { templateId: template.id, templateVersionId: historical.id },
    });
    expect(command.mock.calls[1]).toEqual(command.mock.calls[0]);
    expect(navigate).toHaveBeenCalledWith(
      ['/workspaces', 'workspace-a', 'survey-forms', 'from-template', 'edit'], { replaceUrl: true },
    );
  });

  it('copies the reviewed published version into a different form and visits its editor', () => {
    const source = { id: 'source-form', title: 'Original survey', state: 'published' };
    const version = { id: 'source-version', versionNo: 2 };
    const question = { fieldKey: 'original', label: 'Reviewed question', type: 'text', required: true };
    const read = vi.fn().mockReturnValueOnce(access)
      .mockReturnValueOnce(of(source))
      .mockReturnValueOnce(of({ items: [version] }))
      .mockReturnValueOnce(of({ ...version, fields: [question] }));
    const command = vi.fn().mockReturnValue(of({ id: 'independent-copy' }));
    const { root, click, submit, navigate } = render(read, command, null, source.id);
    expect(read).toHaveBeenNthCalledWith(2, 'workspaces/workspace-a/survey-forms/source-form');
    const send = root.querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(send?.disabled).toBe(true);
    click('Version 2');
    expect(root.textContent).toContain('Reviewed question');
    expect(send?.disabled).toBe(false);
    submit();
    expect(command).toHaveBeenCalledExactlyOnceWith('POST', 'forms', {
      owner: { scopeType: 'workspace', scopeId: 'workspace-a' }, purpose: 'survey', title: source.title,
      copyFrom: { formId: source.id, versionId: version.id },
    });
    expect(navigate).toHaveBeenCalledExactlyOnceWith(
      ['/workspaces', 'workspace-a', 'survey-forms', 'independent-copy', 'edit'], { replaceUrl: true },
    );
  });

  it('denies an unavailable copy source before fetching versions or submitting', () => {
    const read = vi.fn().mockReturnValueOnce(access)
      .mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 404 })));
    const command = vi.fn();
    const { root, submit } = render(read, command, null, 'other-workspace-form');
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('source survey is unavailable');
    submit();
    expect(read).toHaveBeenCalledTimes(2);
    expect(command).not.toHaveBeenCalled();
  });

  it('ignores a pending create response after authorization changes', () => {
    const pending = new Subject<{ id: string }>();
    const read = vi.fn().mockReturnValueOnce(access).mockReturnValueOnce(of({ canOpenCatalogue: false }));
    const { authorizationRevision, fixture, root, submit, navigate } = render(read, vi.fn().mockReturnValue(pending));
    submit();
    authorizationRevision.set(1);
    fixture.detectChanges();
    pending.next({ id: 'old-scope' });
    fixture.detectChanges();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('unavailable');
    expect(navigate).not.toHaveBeenCalled();
  });

  it('keeps an uncertain creation blocked after a same-scope authorization refresh', () => {
    const pending = new Subject<{ id: string }>();
    const refresh = new Subject<{ canOpenCatalogue: boolean }>();
    const read = vi.fn().mockReturnValueOnce(access).mockReturnValueOnce(refresh);
    const command = vi.fn().mockReturnValue(pending);
    const { authorizationRevision, fixture, root, submit, navigate } = render(read, command);
    submit();
    authorizationRevision.set(1);
    fixture.detectChanges();
    refresh.next({ canOpenCatalogue: true });
    fixture.detectChanges();
    pending.next({ id: 'response-from-earlier-authorization' });
    fixture.detectChanges();

    expect(root.textContent).toContain('Creation could not be confirmed');
    expect(root.querySelector('form')).toBeNull();
    expect(command).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
  });
});
