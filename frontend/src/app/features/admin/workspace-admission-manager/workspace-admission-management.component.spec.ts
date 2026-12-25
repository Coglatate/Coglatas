import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { AuthSessionFacade, COGLATAS_AUTH_SESSION_MOCK, DEFAULT_AUTH_SESSION } from '../../../core/auth/auth-session.facade';
import { authSessionInterceptor } from '../../../core/auth/auth-session.interceptor';
import { I18nService } from '../../../core/i18n/i18n.service';
import { WorkspaceAdmissionManagementComponent } from './workspace-admission-management.component';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const linkId = '00000000-0000-4000-8000-000000000002';
const requestId = '00000000-0000-4000-8000-000000000003';
const path = '/api/workspaces/' + workspaceId + '/admission';
const now = '2026-12-14T00:00:00Z', until = '2026-12-21T00:00:00Z';
const link = { linkId, issuedAtUtc: now, expiresAtUtc: until, revokedAtUtc: null, requestLimit: 10,
  submittedRequestCount: 1, versionNo: 2 };
const row = { linkId, requestId, applicantName: 'Synthetic applicant', requestedAtUtc: now, reviewUntilUtc: until,
  status: 'Pending', requestVersion: 1, linkVersion: 2, reviewAllowed: true };
const envelope = (items: readonly unknown[]) => ({ data: { workspaceId, items, nextCursor: null } });

describe('WorkspaceAdmissionManagementComponent', () => {
  let fixture: ComponentFixture<WorkspaceAdmissionManagementComponent>;
  let http: HttpTestingController;
  let auth: AuthSessionFacade;
  let root: HTMLElement;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse(now));
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(withInterceptors([authSessionInterceptor])),
        provideHttpClientTesting(), { provide: COGLATAS_AUTH_SESSION_MOCK, useValue: DEFAULT_AUTH_SESSION }]
    });
    TestBed.inject(I18nService).setLocale('en');
    http = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthSessionFacade);
    fixture = TestBed.createComponent(WorkspaceAdmissionManagementComponent);
    root = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('workspaceId', workspaceId);
    fixture.componentRef.setInput('actorGeneration', 'current-actor');
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    http.verify();
    localStorage.removeItem('coglatas.locale');
    vi.useRealTimers();
  });

  function load(): void {
    http.expectOne(path + '/links?take=50').flush(envelope([link]));
    http.expectOne(path + '/requests?take=50').flush(envelope([row]));
    fixture.detectChanges();
  }

  it('binds server-approved metadata into share and review surfaces and localizes the parent', () => {
    load();
    expect(root.querySelector('app-workspace-admission-share')).not.toBeNull();
    expect(root.querySelector('app-workspace-admission-review')).not.toBeNull();
    expect(root.textContent).toContain('Synthetic applicant');
    expect(root.textContent).toContain(linkId);
    TestBed.inject(I18nService).setLocale('ja');
    fixture.detectChanges();
    expect(root.textContent).toContain('ワークスペース参加管理');
    expect(root.textContent).toContain('Synthetic applicant');
  });

  it('requires explicit current link confirmation and clears it on actor replacement', () => {
    load();
    const component = fixture.componentInstance;
    const selected = component.state()!.links()!.items[0];
    component.prepareRevoke(selected);
    fixture.detectChanges();
    expect(root.querySelector('.admission-management__confirmation')).not.toBeNull();
    auth.setMockSession({ ...DEFAULT_AUTH_SESSION });
    fixture.detectChanges();
    expect(component.confirmation()).toBeNull();
    expect(component.state()).toBeNull();
    expect(root.textContent).not.toContain(linkId);
    expect(root.textContent).not.toContain('Synthetic applicant');
    component.confirmRevoke();
    http.expectNone(path + '/links/' + linkId + '/revoke');
  });
});
