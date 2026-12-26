import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { By } from '@angular/platform-browser';
import { vi } from 'vitest';

import { COGLATAS_AUTH_SESSION_MOCK, DEFAULT_AUTH_SESSION } from '../../../core/auth/auth-session.facade';
import { authSessionInterceptor } from '../../../core/auth/auth-session.interceptor';
import { FrontendFeatureFlagsService } from '../../../core/feature-flags/frontend-feature-flags.service';
import { AppDataGridComponent } from '../../../shared/grid/app-data-grid/app-data-grid.component';
import { InviteAdminPageComponent } from './invite-admin-page.component';
import { InviteRosterImportComponent } from './invite-roster-import.component';

describe('InviteAdminPageComponent', () => {
  let fixture: ComponentFixture<InviteAdminPageComponent>;
  let component: InviteAdminPageComponent;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [InviteAdminPageComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptors([authSessionInterceptor])),
        provideHttpClientTesting(),
        {
          provide: COGLATAS_AUTH_SESSION_MOCK,
          useValue: DEFAULT_AUTH_SESSION
        }
      ]
    });

    httpMock = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(InviteAdminPageComponent);
    component = fixture.componentInstance;
    flushInitialLoad();
  });

  afterEach(() => {
    httpMock.verify();
  });

  it('uses the Community grid for the scoped invite list even when the legacy switch is enabled', () => {
    vi.spyOn(TestBed.inject(FrontendFeatureFlagsService), 'syncfusionGridEnabled').mockReturnValue(true);
    component.load();
    httpMock.expectOne('/api/workspaces').flush([{ id: 'workspace-a', name: 'Workspace A' }]);
    httpMock.expectOne('/api/admin/invites').flush({
      items: [{ id: 'invite-a', workspaceId: 'workspace-a', email: 'pending@example.invalid', role: 3 }],
    });
    fixture.detectChanges();

    const grid = fixture.debugElement.query(By.directive(AppDataGridComponent));
    expect(grid.componentInstance.syncfusionRequested()).toBe(false);
    expect(grid.nativeElement.querySelector('ag-grid-angular')).not.toBeNull();
  });

  it('posts backend enum role values with CSRF header and auth cookies enabled', () => {
    component.email.set('new-user@example.invalid');

    component.createInvite();

    httpMock.expectOne('/api/security/csrf-token').flush({
      token: 'csrf-invite',
      headerName: 'X-CSRF-Token'
    });

    const inviteRequest = httpMock.expectOne('/api/admin/invites');
    expect(inviteRequest.request.withCredentials).toBe(true);
    expect(inviteRequest.request.headers.get('X-CSRF-Token')).toBe('csrf-invite');
    expect(inviteRequest.request.body).toEqual({
      workspaceId: 'workspace-a',
      email: 'new-user@example.invalid',
      role: 3,
      expiresAt: null
    });

    inviteRequest.flush({
      id: 'invite-a',
      workspaceId: 'workspace-a',
      email: 'new-user@example.invalid',
      role: 3,
      inviteUrl: 'https://portal.example.test/app/register/invite?token=safe-token',
      expiresAt: '2026-07-13T00:00:00Z'
    });

    httpMock.expectOne('/api/admin/invites').flush({
      items: [
        {
          id: 'invite-a',
          workspaceId: 'workspace-a',
          email: 'new-user@example.invalid',
          role: 3,
          expiresAt: '2026-07-13T00:00:00Z'
        }
      ]
    });

    expect(component.invites()[0]?.role).toBe('Member');
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain(
      'https://portal.example.test/app/register/invite?token=safe-token'
    );
    expect((fixture.nativeElement as HTMLElement).textContent).toContain(
      'Email delivery is not implemented. Send this link manually.'
    );
  });

  it('shows ProblemDetails validation errors instead of a generic invite failure', () => {
    component.email.set('new-user@example.invalid');

    component.createInvite();

    httpMock.expectOne('/api/security/csrf-token').flush({
      token: 'csrf-invite',
      headerName: 'X-CSRF-Token'
    });

    httpMock.expectOne('/api/admin/invites').flush(
      {
        title: 'One or more validation errors occurred.',
        errors: {
          Role: ['The JSON value could not be converted to WorkspaceRole.']
        }
      },
      { status: 400, statusText: 'Bad Request' }
    );

    fixture.detectChanges();

    expect(component.message()).toBe('Role: The JSON value could not be converted to WorkspaceRole.');
    expect((fixture.nativeElement as HTMLElement).textContent).toContain(
      'Role: The JSON value could not be converted to WorkspaceRole.'
    );
  });

  it('shows manual copy fallback when clipboard support is unavailable', () => {
    component.createdInvite.set({
      email: 'new-user@example.invalid',
      role: 'Member',
      inviteUrl: 'https://portal.example.test/app/register/invite?token=safe-token',
      expiresAt: '7/13/2026, 12:00:00 AM'
    });

    component.copyInviteUrl();

    expect(component.message()).toBe('Copy is not available in this browser. Select and copy the invite URL.');
  });

  it('keeps revoke and resend controls hidden when the UI does not implement them', () => {
    fixture.detectChanges();

    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).not.toContain('Revoke');
    expect(text).not.toContain('Resend');
  });

  it('creates a bulk batch without an individual email and shows each returned link only in creation results', () => {
    component.openCreateDialog('bulk');
    component.bulkEmails.set('first@example.invalid\nSECOND@example.invalid; first@EXAMPLE.invalid, ');
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="invite-admin-email"]')).toBeNull();
    expect(root.querySelector('[data-testid="invite-admin-bulk-count"]')?.textContent).toContain('2 unique addresses');
    expect(component.canSubmit()).toBe(false);
    expect(component.canSubmitBulk()).toBe(true);

    component.confirmCreateInvite();
    httpMock.expectOne('/api/security/csrf-token').flush({
      token: 'csrf-bulk',
      headerName: 'X-CSRF-Token'
    });

    const request = httpMock.expectOne('/api/admin/invites/bulk');
    expect(request.request.method).toBe('POST');
    expect(request.request.withCredentials).toBe(true);
    expect(request.request.headers.get('X-CSRF-Token')).toBe('csrf-bulk');
    expect(request.request.body).toEqual({
      workspaceId: 'workspace-a',
      emails: ['first@example.invalid', 'SECOND@example.invalid'],
      role: 3,
      expiresAt: null
    });
    const firstUrl = 'https://portal.example.test/app/register/invite?token=first-synthetic';
    const secondUrl = 'https://portal.example.test/app/register/invite?token=second-synthetic';
    request.flush([
      { id: 'invite-b', email: 'SECOND@example.invalid', role: 3, inviteUrl: secondUrl },
      { id: 'invite-a', email: 'first@example.invalid', role: 3, inviteUrl: firstUrl }
    ]);
    httpMock.expectOne('/api/admin/invites').flush({
      items: [
        { id: 'invite-a', email: 'first@example.invalid', role: 3 },
        { id: 'invite-b', email: 'SECOND@example.invalid', role: 3 }
      ]
    });
    fixture.detectChanges();

    const results = root.querySelector('[data-testid="invite-admin-bulk-results"]');
    expect(results?.querySelectorAll('li').length).toBe(2);
    const firstRecipient = results?.querySelector('[aria-label="Copy invite URL for first@example.invalid"]')?.closest('li');
    const secondRecipient = results?.querySelector('[aria-label="Copy invite URL for SECOND@example.invalid"]')?.closest('li');
    expect(firstRecipient?.textContent).toContain(firstUrl);
    expect(firstRecipient?.textContent).not.toContain(secondUrl);
    expect(secondRecipient?.textContent).toContain(secondUrl);
    expect(secondRecipient?.textContent).not.toContain(firstUrl);
    expect(component.bulkEmails()).toBe('');
    expect(component.createdInvite()).toBeNull();
    expect(component.createDialogOpen()).toBe(false);

    component.clearCreatedInvites();
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="invite-admin-bulk-results"]')).toBeNull();
    expect(root.textContent).not.toContain(firstUrl);
    expect(root.textContent).not.toContain(secondUrl);
    expect(component.invites().length).toBe(2);
  });

  it('does not send empty or over-limit batches even when the individual email is populated', () => {
    component.email.set('unrelated@example.invalid');
    component.openCreateDialog('bulk');
    component.bulkEmails.set('  ; , ');
    expect(component.canSubmitBulk()).toBe(false);
    component.confirmCreateInvite();

    component.bulkEmails.set(Array.from({ length: 501 }, (_, index) => `user${index}@example.invalid`).join('\n'));
    expect(component.canSubmitBulk()).toBe(false);
    component.confirmCreateInvite();

    httpMock.expectNone('/api/admin/invites/bulk');
    httpMock.expectNone('/api/security/csrf-token');
  });

  it('preserves the batch input on validation failure without creating visible links', () => {
    component.openCreateDialog('bulk');
    component.bulkEmails.set('invalid-address');
    component.confirmCreateInvite();
    httpMock.expectOne('/api/security/csrf-token').flush({
      token: 'csrf-bulk',
      headerName: 'X-CSRF-Token'
    });
    httpMock.expectOne('/api/admin/invites/bulk').flush(
      { error: 'Invalid email address.' },
      { status: 400, statusText: 'Bad Request' }
    );
    fixture.detectChanges();

    expect(component.bulkEmails()).toBe('invalid-address');
    expect(component.createDialogOpen()).toBe(true);
    expect(component.submitting()).toBe(false);
    expect(component.createdBulkInvites()).toEqual([]);
    expect(component.message()).toContain('Invalid email address.');
  });

  it('clears bulk results when authorization is denied during the list refresh', () => {
    component.openCreateDialog('bulk');
    component.bulkEmails.set('first@example.invalid');
    component.confirmCreateInvite();
    httpMock.expectOne('/api/security/csrf-token').flush({
      token: 'csrf-bulk',
      headerName: 'X-CSRF-Token'
    });
    const link = 'https://portal.example.test/app/register/invite?token=denial-synthetic';
    httpMock.expectOne('/api/admin/invites/bulk').flush([
      { id: 'invite-a', email: 'first@example.invalid', role: 3, inviteUrl: link }
    ]);
    httpMock.expectOne('/api/admin/invites').flush(
      { error: 'Forbidden' },
      { status: 403, statusText: 'Forbidden' }
    );
    fixture.detectChanges();

    expect(component.status()).toBe('permissionDenied');
    expect(component.createdBulkInvites()).toEqual([]);
    expect(component.createdNotice()).toBeNull();
    expect((fixture.nativeElement as HTMLElement).textContent).not.toContain(link);
  });

  it('offers CSV only for bulk creation and requires resolving a preview before submitting', async () => {
    component.openCreateDialog('single');
    fixture.detectChanges();
    expect(fixture.debugElement.query(By.directive(InviteRosterImportComponent))).toBeNull();

    component.openCreateDialog('bulk');
    component.bulkEmails.set('previous@example.invalid');
    fixture.detectChanges();
    const picker = fixture.debugElement.query(By.directive(InviteRosterImportComponent))
      .componentInstance as InviteRosterImportComponent;
    const bytes = new TextEncoder().encode('name,email\nIgnored,first@example.invalid\nIgnored,second@example.invalid');
    await picker.selectFile({ size: bytes.byteLength, arrayBuffer: async () => bytes.buffer });
    fixture.detectChanges();

    expect(component.bulkEmails()).toBe('previous@example.invalid');
    expect(component.canSubmitBulk()).toBe(false);
    component.confirmCreateInvite();
    httpMock.expectNone('/api/admin/invites/bulk');
    httpMock.expectNone('/api/security/csrf-token');

    picker.apply();
    fixture.detectChanges();
    expect(component.bulkEmails()).toBe('first@example.invalid\nsecond@example.invalid');
    expect(component.canSubmitBulk()).toBe(true);
    httpMock.expectNone('/api/admin/invites/bulk');

    component.confirmCreateInvite();
    httpMock.expectOne('/api/security/csrf-token').flush({ token: 'csrf-csv', headerName: 'X-CSRF-Token' });
    const request = httpMock.expectOne('/api/admin/invites/bulk');
    expect(request.request.body).toEqual({
      workspaceId: 'workspace-a',
      emails: ['first@example.invalid', 'second@example.invalid'],
      role: 3,
      expiresAt: null
    });
    request.flush([
      { id: 'invite-a', email: 'first@example.invalid', role: 3, inviteUrl: 'https://portal.example.test/app/register/invite?token=csv-first' },
      { id: 'invite-b', email: 'second@example.invalid', role: 3, inviteUrl: 'https://portal.example.test/app/register/invite?token=csv-second' }
    ]);
    httpMock.expectOne('/api/admin/invites').flush({ items: [] });
    fixture.detectChanges();
    expect(component.createdBulkInvites().map((invite) => invite.email)).toEqual(['first@example.invalid', 'second@example.invalid']);
    expect(fixture.debugElement.query(By.directive(InviteRosterImportComponent))).toBeNull();
  });

  it('requires cancellation of a pending or failed roster import before submitting a pre-existing draft', async () => {
    component.openCreateDialog('bulk');
    component.bulkEmails.set('previous@example.invalid');
    fixture.detectChanges();
    const picker = fixture.debugElement.query(By.directive(InviteRosterImportComponent))
      .componentInstance as InviteRosterImportComponent;

    let complete: (bytes: ArrayBuffer) => void;
    const pending = picker.selectFile({
      size: 40,
      arrayBuffer: () => new Promise<ArrayBuffer>((resolve) => { complete = resolve; })
    });
    expect(component.canSubmitBulk()).toBe(false);
    component.confirmCreateInvite();
    httpMock.expectNone('/api/admin/invites/bulk');
    complete(new TextEncoder().encode('email\ninvalid-value').buffer);
    await pending;
    expect(component.canSubmitBulk()).toBe(false);
    component.confirmCreateInvite();
    httpMock.expectNone('/api/security/csrf-token');
    picker.clear();
    expect(component.canSubmitBulk()).toBe(true);
    expect(component.bulkEmails()).toBe('previous@example.invalid');
  });

  for (const mode of ['single', 'bulk'] as const) {
    it(`serializes refresh and preserves the authorized ${mode} link across a failed list refresh`, () => {
      component.load();
      const workspaceRequest = httpMock.expectOne('/api/workspaces');
      fixture.detectChanges();
      const root = fixture.nativeElement as HTMLElement;
      const refresh = root.querySelector('[data-testid="invite-admin-refresh"]') as HTMLButtonElement;
      expect(refresh.disabled).toBe(true);
      component.load();
      refresh.click();
      httpMock.expectNone('/api/workspaces');

      workspaceRequest.flush([{ id: 'workspace-a', name: 'Workspace A' }]);
      const initialList = httpMock.expectOne('/api/admin/invites');
      component.load();
      component.openCreateDialog(mode);
      expect(component.createDialogOpen()).toBe(false);
      httpMock.expectNone('/api/workspaces');
      initialList.flush({ items: [] });

      component.openCreateDialog(mode);
      component.email.set('first@example.invalid');
      component.bulkEmails.set('first@example.invalid');
      component.confirmCreateInvite();
      httpMock.expectOne('/api/security/csrf-token').flush({ token: 'csrf-serialized', headerName: 'X-CSRF-Token' });
      const request = httpMock.expectOne(mode === 'single' ? '/api/admin/invites' : '/api/admin/invites/bulk');
      component.load();
      httpMock.expectNone('/api/workspaces');

      const url = 'https://portal.example.test/app/register/invite?token=serialization-synthetic';
      const response = { id: 'invite-a', email: 'first@example.invalid', role: 3, inviteUrl: url };
      request.flush(mode === 'single' ? response : [response]);
      const followup = httpMock.expectOne('/api/admin/invites');
      component.load();
      component.openCreateDialog(mode);
      httpMock.expectNone('/api/workspaces');
      expect(component.createDialogOpen()).toBe(false);
      followup.flush({ error: 'Unavailable' }, { status: 500, statusText: 'Server Error' });
      fixture.detectChanges();

      expect(component.status()).toBe('ready');
      expect(component.operationBusy()).toBe(false);
      expect(component.message()).toContain('Any created links remain available');
      expect(mode === 'single' ? component.createdInvite()?.inviteUrl : component.createdBulkInvites()[0]?.inviteUrl).toBe(url);
      expect(root.textContent).toContain(url);
    });
  }

  it('allows explicit retry after a failed serialized workspace load', () => {
    component.load();
    httpMock.expectOne('/api/workspaces').flush({ error: 'Unavailable' }, { status: 500, statusText: 'Server Error' });
    expect(component.status()).toBe('error');
    expect(component.operationBusy()).toBe(false);

    component.load();
    httpMock.expectOne('/api/workspaces').flush([{ id: 'workspace-a', name: 'Workspace A' }]);
    httpMock.expectOne('/api/admin/invites').flush({ items: [] });
    expect(component.status()).toBe('ready');
    expect(component.operationBusy()).toBe(false);
  });

  for (const mode of ['single', 'bulk'] as const) {
    it(`rejects invalid expiration without locking the ${mode} form or issuing a request`, () => {
      component.openCreateDialog(mode);
      component.email.set('first@example.invalid');
      component.bulkEmails.set('first@example.invalid');
      component.expiresAt.set('invalid-date');
      component.confirmCreateInvite();
      expect(component.submitting()).toBe(false);
      expect(component.createDialogOpen()).toBe(true);
      expect(component.message()).toContain('valid expiration');
      httpMock.expectNone('/api/security/csrf-token');
      component.expiresAt.set('');
      expect(mode === 'single' ? component.canSubmit() : component.canSubmitBulk()).toBe(true);
    });
  }

  it('issues a single invite through the actual dialog confirmation button', () => {
    const root = fixture.nativeElement as HTMLElement;
    (root.querySelector('[data-testid="invite-admin-open-create"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    const input = root.querySelector('[data-testid="invite-admin-email"]') as HTMLInputElement;
    input.value = 'first@example.invalid';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    const confirm = root.querySelector('.coglatas-dialog__confirm') as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);
    confirm.click();
    httpMock.expectOne('/api/security/csrf-token').flush({ token: 'csrf-click', headerName: 'X-CSRF-Token' });
    const request = httpMock.expectOne({ method: 'POST', url: '/api/admin/invites' });
    request.flush({ email: 'first@example.invalid', role: 3, inviteUrl: 'https://portal.example.test/app/register/invite?token=click-synthetic' });
    httpMock.expectOne('/api/admin/invites').flush({ items: [] });
    expect(component.createdInvite()?.inviteUrl).toContain('click-synthetic');
    expect(component.createDialogOpen()).toBe(false);
  });

  it('releases list loading after a timeout without silently disabling creation', () => {
    vi.useFakeTimers();
    try {
      component.load();
      httpMock.expectOne('/api/workspaces').flush([{ id: 'workspace-a', name: 'Workspace A' }]);
      const pending = httpMock.expectOne('/api/admin/invites');
      vi.advanceTimersByTime(30_001);
      expect(pending.cancelled).toBe(true);
      expect(component.operationBusy()).toBe(false);
      expect(component.message()).toContain('could not be refreshed');
      component.openCreateDialog('single');
      expect(component.createDialogOpen()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports an uncertain creation timeout, releases the lock and refreshes without repeating POST', () => {
    vi.useFakeTimers();
    try {
      component.openCreateDialog('single');
      component.email.set('first@example.invalid');
      component.confirmCreateInvite();
      httpMock.expectOne('/api/security/csrf-token').flush({ token: 'csrf-timeout', headerName: 'X-CSRF-Token' });
      const pending = httpMock.expectOne({ method: 'POST', url: '/api/admin/invites' });
      vi.advanceTimersByTime(30_001);
      expect(pending.cancelled).toBe(true);
      expect(component.submitting()).toBe(false);
      expect(component.createDialogOpen()).toBe(false);
      expect(component.message()).toContain('outcome is unknown');
      httpMock.expectOne({ method: 'GET', url: '/api/admin/invites' }).flush({ items: [] });
      httpMock.expectNone({ method: 'POST', url: '/api/admin/invites' });
      expect(component.operationBusy()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  function flushInitialLoad(): void {
    const workspacesRequest = httpMock.expectOne('/api/workspaces');
    expect(workspacesRequest.request.withCredentials).toBe(true);
    workspacesRequest.flush([{ id: 'workspace-a', name: 'Workspace A' }]);

    const invitesRequest = httpMock.expectOne('/api/admin/invites');
    expect(invitesRequest.request.withCredentials).toBe(true);
    invitesRequest.flush({ items: [] });

    fixture.detectChanges();
  }
});
