import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { AuthSessionFacade, DEFAULT_AUTH_SESSION } from '../../core/auth/auth-session.facade';
import { I18nService } from '../../core/i18n/i18n.service';
import { WorkspaceSelectionFacade } from '../../core/workspace/workspace-selection.facade';
import { WorkspacesFacade } from '../workspaces/workspaces.facade';
import { AqApi } from './aq-api';
import { AqWorkspaceAccessPanel } from './aq-workspace-access-panel';

const endpoint = '/api/tenant/capability-grants';

describe('AQ Forms entry and operator setup', () => {
  function render(manager = true, access = false) {
    const user = DEFAULT_AUTH_SESSION.currentUser!;
    const tenant = DEFAULT_AUTH_SESSION.currentTenant!;
    const session = signal({
      ...DEFAULT_AUTH_SESSION,
      currentUser: user,
      currentTenant: { ...tenant, currentUserRole: manager ? 'Owner' : 'Member' },
    });
    const selection = signal({ status: 'selected', workspaceId: 'workspace-a' });
    const read = vi.fn().mockReturnValue(of({ canOpenCatalogue: access }));
    const selectWorkspace = vi.fn().mockResolvedValue(true);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]), provideHttpClient(), provideHttpClientTesting(),
        { provide: AuthSessionFacade, useValue: { session } },
        { provide: WorkspaceSelectionFacade, useValue: { selection, selectWorkspace, transitionRevision: signal(0) } },
        { provide: WorkspacesFacade, useValue: { dashboard: signal({ status: 'ready', workspaces: [
          { id: 'workspace-a', displayName: 'Workspace A', currentUserRole: manager ? 'Owner' : 'Member', capabilities: ['openWorkspace'] },
          { id: 'workspace-b', displayName: 'Workspace B', currentUserRole: 'Member', capabilities: ['openWorkspace'] },
        ] }) } },
        { provide: AqApi, useValue: { read } },
        { provide: I18nService, useValue: { locale: () => 'en', localeTag: () => 'en' } },
      ],
    });
    const fixture = TestBed.createComponent(AqWorkspaceAccessPanel);
    fixture.componentRef.setInput('workspaceId', 'workspace-a');
    fixture.detectChanges();
    const http = TestBed.inject(HttpTestingController);
    const button = (capability: string): HTMLButtonElement | null =>
      fixture.nativeElement.querySelector('[data-testid="aq-grant-' + capability + '"]');
    return { fixture, http, read, session, selection, button, user, tenant };
  }

  afterEach(() => TestBed.resetTestingModule());

  it('opens only the server-approved workspace catalogue for a non-manager', () => {
    const { fixture, http, button } = render(false, true);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="aq-open-catalogue"]')?.getAttribute('href'))
      .toBe('/workspaces/workspace-a/survey-forms');
    expect(button('survey.questions.edit')).toBeNull();
    http.expectNone(endpoint);
  });

  it('explains denial without granting anything to an ordinary member', () => {
    const { fixture, http, button } = render(false, false);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="aq-open-catalogue"]')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Survey creation is not available');
    expect(button('survey.questions.edit')).toBeNull();
    http.expectNone(endpoint);
  });

  it('requires an explicit click and uses the authorized API for the exact current actor and workspace', () => {
    const { fixture, http, read, button, user, tenant } = render();
    http.expectOne({ method: 'GET', url: endpoint }).flush({ data: [] });
    fixture.detectChanges();
    http.expectNone({ method: 'POST', url: endpoint });
    expect(button('survey.questions.edit')).not.toBeNull();
    button('survey.questions.edit')!.click();
    const grant = http.expectOne({ method: 'POST', url: endpoint });
    expect(grant.request.body).toEqual({
      subjectUserId: user.userId, capabilityKey: 'survey.questions.edit', scopeType: 1,
      scopeId: 'workspace-a', expiresAt: null,
    });
    expect(fixture.nativeElement.querySelector('[data-testid="aq-open-catalogue"]')).toBeNull();
    read.mockReturnValue(of({ canOpenCatalogue: true }));
    grant.flush({ data: {} });
    fixture.detectChanges();
    http.expectOne({ method: 'GET', url: endpoint }).flush({ data: [{
      tenantId: tenant.tenantId, subjectUserId: user.userId, scopeId: 'workspace-a',
      scopeType: 1, capabilityKey: 'survey.questions.edit',
    }] });
    fixture.detectChanges();
    expect(button('survey.questions.edit')).toBeNull();
    expect(button('survey.manage')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="aq-open-catalogue"]')).not.toBeNull();
    http.verify();
  });

  it('never reissues an existing grant or issues a grant from a malformed inventory', () => {
    const { fixture, http, button, user, tenant } = render();
    http.expectOne(endpoint).flush({ data: [{
      tenantId: tenant.tenantId, subjectUserId: user.userId, scopeId: 'workspace-a',
      scopeType: 'Workspace', capabilityKey: 'survey.manage', revokedAt: '2026-01-01T00:00:00Z',
    }] });
    fixture.detectChanges();
    expect(button('survey.manage')).toBeNull();
    fixture.nativeElement.querySelector('[data-testid="aq-refresh-access"]').click();
    fixture.detectChanges();
    http.expectOne(endpoint).flush({ data: [{ capabilityKey: 'survey.manage' }] });
    fixture.detectChanges();
    expect(button('survey.manage')).toBeNull();
    expect(button('survey.questions.edit')).toBeNull();
    http.verify();
  });

  it('does not expose access from a failed or stale response after changing the workspace', () => {
    const { fixture, http, read, selection } = render(false, true);
    const delayed = new Subject<{ canOpenCatalogue: boolean }>();
    read.mockReturnValueOnce(delayed).mockReturnValueOnce(throwError(() => new Error('Unavailable')));
    fixture.nativeElement.querySelector('[data-testid="aq-refresh-access"]').click();
    fixture.detectChanges();
    selection.set({ status: 'selected', workspaceId: 'workspace-b' });
    fixture.componentRef.setInput('workspaceId', 'workspace-b');
    fixture.detectChanges();
    delayed.next({ canOpenCatalogue: true });
    delayed.complete();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="aq-open-catalogue"]')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Survey access could not be verified');
    http.expectNone(endpoint);
  });
});
