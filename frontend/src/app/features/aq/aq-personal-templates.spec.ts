import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';

import { AuthSessionFacade, DEFAULT_AUTH_SESSION } from '../../core/auth/auth-session.facade';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { WorkspaceSelectionFacade } from '../../core/workspace/workspace-selection.facade';
import { AqApi } from './aq-api';
import { AqPersonalTemplates } from './aq-personal-templates';

const actorId = DEFAULT_AUTH_SESSION.currentUser?.userId;
const existing = { id: 'personal-template', title: 'My template', scope: 'personal', revision: 4, versionId: 'template-version-4' };
const source = { id: 'source-form', title: 'Source form', state: 'published' };
const version = { id: 'source-version', versionNo: 2 };
const field = { fieldKey: 'q-1', label: 'Reviewed source question', type: 'text', required: true };

function backend(path: string, query?: Record<string, string>) {
  switch (path) {
    case 'forms/workspace-access': return of({ canOpenCatalogue: true });
    case 'survey-templates': return of({ items: [existing, { ...existing, id: 'other', scope: 'workspace' }] });
    case 'survey-templates/personal-template/versions': return query?.['cursor'] ? of({
      items: [{ id: 'template-version-4', title: 'My template', versionNo: 4 }],
    }) : of({ items: [{ id: 'template-version-2', title: 'Earlier title', versionNo: 2 }], nextCursor: 'later' });
    case 'workspaces/workspace-a/survey-forms': return of({ items: [source] });
    case 'workspaces/workspace-a/survey-forms/source-form': return of(source);
    case 'forms/source-form/versions': return of({ items: [version] });
    case 'forms/source-form/versions/source-version': return of({ ...version, fields: [field] });
    default: throw new Error('Unexpected route ' + path);
  }
}

function render(command = vi.fn(), read = vi.fn(backend)) {
  const authorizationRevision = signal(0);
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: ActivatedRoute, useValue: {
        paramMap: of(convertToParamMap({ workspaceId: 'workspace-a' })),
      } },
      { provide: AuthSessionFacade, useValue: {
        currentUser: () => DEFAULT_AUTH_SESSION.currentUser,
        currentTenant: () => DEFAULT_AUTH_SESSION.currentTenant,
      } },
      { provide: I18nService, useValue: { locale: () => 'en', localeTag: () => 'en' } },
      { provide: RealtimeFacade, useValue: { authorizationRevision } },
      { provide: WorkspaceSelectionFacade, useValue: {
        selection: signal({ status: 'selected', workspaceId: 'workspace-a' }), transitionRevision: signal(0),
      } },
      { provide: AqApi, useValue: { read, command } },
    ],
  });
  const fixture = TestBed.createComponent(AqPersonalTemplates);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const button = (label: string) => Array.from(root.querySelectorAll<HTMLButtonElement>('button'))
    .find(button => (button.getAttribute('aria-label') ?? button.textContent?.trim()) === label)!;
  const click = (label: string) => {
    button(label).click();
    fixture.detectChanges();
  };
  const review = () => {
    const select = root.querySelector<HTMLSelectElement>('.review select')!;
    select.value = source.id;
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    click('Version 2');
  };
  const setTitle = (value: string) => {
    const input = root.querySelector<HTMLInputElement>('input[required]')!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };
  return { authorizationRevision, fixture, root, button, click, review, setTitle };
}

describe('AQ personal template management', () => {
  it('uses the current library title search for every page and clears it on authorization change', () => {
    const workshop = { ...existing, title: 'Workshop' };
    const read = vi.fn((path: string, query?: Record<string, string>) => {
      if (path === 'survey-templates' && query?.['search'] === 'work') {
        return query['cursor']
          ? of({ items: [{ ...workshop, id: 'later-template', title: 'Workshop follow-up' }] })
          : of({ items: [workshop], nextCursor: 'filtered-later' });
      }
      return backend(path, query);
    });
    const { authorizationRevision, fixture, root, click } = render(vi.fn(), read);
    const form = root.querySelector<HTMLFormElement>('.template-search')!;
    const input = form.querySelector('input')!;
    input.value = '  work  ';
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();

    expect(read).toHaveBeenLastCalledWith('survey-templates', { scopeType: 'personal', scopeId: actorId, search: 'work' });
    expect(root.textContent).toContain('Workshop');
    const order = form.querySelector('select')!;
    order.value = 'title-desc';
    order.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(read).toHaveBeenLastCalledWith('survey-templates', {
      scopeType: 'personal', scopeId: actorId, search: 'work', sort: 'title-desc',
    });
    click('Load more');
    expect(read).toHaveBeenLastCalledWith('survey-templates', {
      scopeType: 'personal', scopeId: actorId, search: 'work', sort: 'title-desc', cursor: 'filtered-later',
    });
    expect(root.textContent).toContain('Workshop follow-up');

    authorizationRevision.update(revision => revision + 1);
    fixture.detectChanges();
    expect(read).toHaveBeenLastCalledWith('survey-templates', { scopeType: 'personal', scopeId: actorId });
    expect(root.querySelector<HTMLInputElement>('.template-search input')?.value).toBe('');
    expect(root.querySelector<HTMLSelectElement>('.template-search select')?.value).toBe('');
    expect(root.textContent).not.toContain('Workshop follow-up');
  });

  it('publishes a personal template from a reviewed immutable version', () => {
    const command = vi.fn().mockReturnValue(of(existing));
    const read = vi.fn(backend);
    const { button, click, review, setTitle, root } = render(command, read);
    expect(read).toHaveBeenCalledWith('survey-templates', { scopeType: 'personal', scopeId: actorId });
    expect(root.querySelectorAll('.template').length).toBe(1);
    click('New personal template');
    expect(button('Publish template').disabled).toBe(true);
    setTitle('My personal preset');
    expect(button('Publish template').disabled).toBe(true);
    review();
    expect(root.textContent).toContain(field.label);
    click('Publish template');
    expect(command).toHaveBeenCalledExactlyOnceWith('POST', 'survey-templates', {
      expectedRevision: 0, source: { formId: source.id, versionId: version.id }, title: 'My personal preset',
      owner: { scopeType: 'personal', scopeId: actorId },
    });
    expect(root.textContent).toContain('Template published.');
  });

  it('publishes to a managed Workspace and keeps the Tenant library read-only', () => {
    const workspaceTemplate = { ...existing, id: 'workspace-template', title: 'Shared workshop', scope: 'workspace' };
    const command = vi.fn().mockReturnValue(of(workspaceTemplate));
    const read = vi.fn((path: string, query?: Record<string, string>) => {
      if (path === 'forms/workspace-access') return of({ canOpenCatalogue: true, canManageWorkspaceTemplates: true });
      if (path === 'survey-templates' && query?.['scopeType'] === 'workspace') return of({ items: [workspaceTemplate] });
      if (path === 'survey-templates' && query?.['scopeType'] === 'tenant') return of({
        items: [{ ...workspaceTemplate, title: 'Tenant workshop', scope: 'tenant' }],
      });
      return backend(path, query);
    });
    const { button, click, review, setTitle, root } = render(command, read);
    click('Workspace');
    expect(read).toHaveBeenLastCalledWith('survey-templates', { scopeType: 'workspace', scopeId: 'workspace-a' });
    click('New template');
    setTitle('Shared workshop');
    review();
    click('Publish template');
    expect(command).toHaveBeenCalledOnce();
    expect(command.mock.calls[0][2]).toMatchObject({ owner: { scopeType: 'workspace', scopeId: 'workspace-a' } });

    click('Tenant');
    expect(read).toHaveBeenLastCalledWith('survey-templates', {
      scopeType: 'tenant', scopeId: DEFAULT_AUTH_SESSION.currentTenant?.tenantId,
    });
    expect(root.textContent).toContain('Tenant workshop');
    expect(button('New template')).toBeUndefined();
    expect(button('Retire · Tenant workshop')).toBeUndefined();
    expect(button('Version history · Tenant workshop')).toBeDefined();
  });

  it('publishes a new version against only the reviewed template revision', () => {
    const command = vi.fn().mockReturnValue(of({ ...existing, revision: 5 }));
    const { click, review } = render(command);
    click('Publish new version · My template');
    review();
    click('Publish new version');
    expect(command).toHaveBeenCalledExactlyOnceWith('POST', 'survey-templates/personal-template/versions', {
      expectedRevision: 4, source: { formId: source.id, versionId: version.id }, title: existing.title,
    });
  });

  it('requires retirement confirmation and reloads after a revision conflict', () => {
    const command = vi.fn().mockReturnValue(throwError(() => new HttpErrorResponse({ status: 409 })));
    const read = vi.fn(backend);
    const { click, root } = render(command, read);
    click('Retire · My template');
    expect(command).not.toHaveBeenCalled();
    click('Confirm retirement');
    expect(command).toHaveBeenCalledExactlyOnceWith('POST', 'survey-templates/personal-template/retire', { expectedRevision: 4 });
    expect(read).toHaveBeenCalledTimes(4);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('The template changed');
    expect(root.querySelector('#retire-template-title')).toBeNull();
  });

  it('pages immutable history and marks the exact current version', () => {
    const read = vi.fn(backend);
    const label = 'Version history · My template';
    const { root, click, button } = render(undefined, read);
    const target = root.querySelector<HTMLElement>('#' + button(label).getAttribute('aria-controls'));
    expect(target?.hidden).toBe(true);
    click(label);
    expect(button(label).getAttribute('aria-expanded')).toBe('true');
    expect(target?.hidden).toBe(false);
    expect(root.querySelector('app-aq-personal-template-history')?.textContent).toContain('Earlier title');
    click('Load more');
    expect(read).toHaveBeenLastCalledWith('survey-templates/personal-template/versions', { cursor: 'later' });
    const history = root.querySelector('app-aq-personal-template-history')!;
    expect(history.textContent).toContain('Version 4');
    expect(history.querySelector('small')?.closest('li')?.textContent).toContain('My template');
    click(label);
    expect(root.querySelector('app-aq-personal-template-history')).toBeNull();
    expect(target?.hidden).toBe(true);
  });

  it('drops pending write messages after authorization invalidation', () => {
    const pending = new Subject<typeof existing>();
    const read = vi.fn(backend);
    const { authorizationRevision, click, fixture, root } = render(vi.fn().mockReturnValue(pending), read);
    click('Retire · My template');
    click('Confirm retirement');
    read.mockReturnValueOnce(of({ canOpenCatalogue: false }));
    authorizationRevision.set(1);
    fixture.detectChanges();
    pending.next(existing);
    fixture.detectChanges();
    expect(root.textContent).toContain('Personal templates are unavailable');
    expect(root.textContent).not.toContain(existing.title);
    expect(root.textContent).not.toContain('Template retired');
  });
});
