import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { AuthSessionFacade, DEFAULT_AUTH_SESSION } from '../../../core/auth/auth-session.facade';
import { I18nService } from '../../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../../core/realtime/realtime.facade';
import { WorkspaceSelectionFacade } from '../../../core/workspace/workspace-selection.facade';
import { WorkspacesFacade } from '../../workspaces/workspaces.facade';
import { CapabilityGrantsComponent } from './capability-grants.component';

const tenant = '10000000-0000-4000-8000-000000000001';
const actor = '10000000-0000-4000-8000-000000000002';
const workspace = '10000000-0000-4000-8000-000000000003';
const grantId = '10000000-0000-4000-8000-000000000004';
const endpoint = '/api/tenant/capability-grants';
const row = {
  id: grantId, tenantId: tenant, subjectUserId: actor, capabilityKey: 'survey.manage',
  scopeType: 1, scopeId: workspace, expiresAt: null, revokedAt: null,
};

describe('CapabilityGrantsComponent', () => {
  let fixture: ComponentFixture<CapabilityGrantsComponent>;
  let http: HttpTestingController;
  const authorizationRevision = signal(0);
  let session: ReturnType<typeof signal<typeof DEFAULT_AUTH_SESSION>>;

  beforeEach(async () => {
    authorizationRevision.set(0);
    session = signal({
      ...DEFAULT_AUTH_SESSION,
      currentUser: { ...DEFAULT_AUTH_SESSION.currentUser!, userId: actor },
      currentTenant: { ...DEFAULT_AUTH_SESSION.currentTenant!, tenantId: tenant },
    });
    await TestBed.configureTestingModule({
      imports: [CapabilityGrantsComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        { provide: RealtimeFacade, useValue: { authorizationRevision } },
        { provide: AuthSessionFacade, useValue: { session, loading: signal(false) } },
        { provide: I18nService, useValue: { locale: signal('en'), localeTag: signal('en') } },
        { provide: WorkspaceSelectionFacade, useValue: { transitionRevision: signal(0) } },
        { provide: WorkspacesFacade, useValue: { dashboard: signal({ status: 'ready', workspaces: [
          { id: workspace, displayName: 'Synthetic Workspace', capabilities: ['openWorkspace'] },
        ] }) } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(CapabilityGrantsComponent);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  function load(grants: unknown[] = [row]): void {
    fixture.detectChanges();
    http.expectOne('/api/tenant/users').flush([
      { tenantId: tenant, userId: actor, displayName: 'Synthetic Operator', status: 'Active' },
    ]);
    http.expectOne(endpoint).flush({ data: grants });
    fixture.detectChanges();
  }

  function button(label: string): HTMLButtonElement {
    const buttons = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button'));
    return buttons.find(element => element.textContent?.trim() === label)!;
  }

  it('lists the grantee and scope, then revokes only on explicit confirmation', () => {
    load();
    expect(fixture.nativeElement.textContent).toContain('Synthetic Operator');
    expect(fixture.nativeElement.textContent).toContain('Synthetic Workspace');
    button('Revoke grant').click();
    fixture.detectChanges();
    http.expectNone(endpoint + '/' + grantId + '/revoke');

    button('Confirm revocation').click();
    const request = http.expectOne(endpoint + '/' + grantId + '/revoke');
    expect(request.request.method).toBe('POST');
    loadAfterMutation(request, { ...row, revokedAt: '2026-12-13T12:00:00Z' });
    expect(fixture.nativeElement.textContent).toContain('Revoked');
    expect(button('Revoke grant')).toBeUndefined();
  });

  it('reissues the selected existing slot without expanding its scope', () => {
    load([{ ...row, revokedAt: '2026-12-13T12:00:00Z' }]);
    const page = fixture.nativeElement as HTMLElement;
    const [subject, capability, scope] = Array.from(page.querySelectorAll('select'));
    subject.value = actor;
    capability.value = 'survey.manage';
    capability.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(Array.from(scope.options).map(option => option.value)).toEqual(['', workspace]);
    scope.value = workspace;
    page.querySelector('form')!.dispatchEvent(new SubmitEvent('submit', { cancelable: true }));
    fixture.detectChanges();
    expect(page.textContent).toContain('This changes the existing grant');
    http.expectNone(endpoint);
    button('Confirm grant').click();
    const request = http.expectOne(endpoint);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({
      subjectUserId: actor, capabilityKey: 'survey.manage', scopeType: 1, scopeId: workspace, expiresAt: null,
    });
    loadAfterMutation(request, row);
  });

  it('clears protected grants and proposed mutations when the actor loses authority', () => {
    load();
    button('Revoke grant').click();
    fixture.detectChanges();
    expect(button('Confirm revocation')).toBeDefined();
    session.update(current => ({
      ...current, currentTenant: { ...current.currentTenant!, currentUserRole: 'Member' },
    }));
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Tenant Owner or Admin access is required');
    expect(fixture.nativeElement.textContent).not.toContain('Synthetic Operator');
    expect(button('Confirm revocation')).toBeUndefined();
    http.expectNone(endpoint + '/' + grantId + '/revoke');
  });

  it('clears the old projection as soon as authorization is invalidated', () => {
    load();
    button('Revoke grant').click();
    fixture.detectChanges();

    authorizationRevision.update(value => value + 1);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('Synthetic Operator');
    expect(button('Confirm revocation')).toBeUndefined();

    http.expectOne(endpoint).flush({}, { status: 403, statusText: 'Forbidden' });
    expect(http.expectOne('/api/tenant/users').cancelled).toBe(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Tenant Owner or Admin access is required');
  });

  it('rejects a mismatched tenant projection', () => {
    load([{ ...row, tenantId: workspace }]);
    expect(fixture.nativeElement.textContent).toContain('Current grants could not be loaded');
    expect(fixture.nativeElement.textContent).not.toContain('survey.manage');
  });

  function loadAfterMutation(
    request: ReturnType<HttpTestingController['expectOne']>,
    result: Omit<typeof row, 'revokedAt'> & { revokedAt: string | null },
  ): void {
    request.flush({ data: result });
    load([result]);
  }
});
