import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { AuthSessionFacade } from '../../core/auth/auth-session.facade';
import { I18nService } from '../../core/i18n/i18n.service';
import { WorkspaceSelectionFacade } from '../../core/workspace/workspace-selection.facade';
import { AQ_PRESENTATION_FEEDBACK_TEMPLATE, AqApi } from './aq-api';
import { AqWorkspaceSurveys } from './aq-workspace-surveys';

describe('AQ workspace survey forms', () => {
  const auth = { currentUser: () => ({ userId: 'person' }), currentTenant: () => ({ tenantId: 'tenant' }) };
  function render(read: ReturnType<typeof vi.fn>, command?: ReturnType<typeof vi.fn>,
    selection = signal<{ workspaceId: string | null }>({ workspaceId: 'workspace' })) {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: AuthSessionFacade, useValue: auth },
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
      Array.from(root.querySelectorAll('button')).find(button => button.textContent?.trim() === label)!.click();
      fixture.detectChanges();
    };
    click('Browse template library');
    click('Personal');
    expect(read).toHaveBeenLastCalledWith('survey-templates', { scopeType: 'personal', scopeId: 'person' });
    click('Personal template');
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
});
