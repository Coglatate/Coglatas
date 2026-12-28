import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { AuthSessionFacade } from '../../../core/auth/auth-session.facade';
import { I18nService } from '../../../core/i18n/i18n.service';
import { ActiveWorkspaceFacade } from '../../../core/workspace/active-workspace.facade';
import { SharedRegistrationLinksComponent } from './shared-registration-links.component';

describe('SharedRegistrationLinksComponent', () => {
  const workspaceId = '00000000-0000-4000-8000-000000000001';
  const linkId = '00000000-0000-4000-8000-000000000002';
  const endpoint = '/api/workspaces/' + workspaceId + '/registration-links';
  const firstPage = endpoint + '?page=1&pageSize=25';

  it('clears the issued URL and QR while the dismissed panel reloads its list', () => {
    TestBed.configureTestingModule({
      imports: [SharedRegistrationLinksComponent],
      providers: [
        provideHttpClient(), provideHttpClientTesting(),
        { provide: ActiveWorkspaceFacade, useValue: { activeWorkspace: () => ({ id: workspaceId }) } },
        { provide: AuthSessionFacade, useValue: {
          session: () => null, isAuthenticated: () => true, currentTenant: () => ({ isAvailable: true }),
          captureCurrentRequestGuard: () => () => true,
        } },
        { provide: I18nService, useValue: {
          translate: (key: string) => key, formatDateTime: (value: string) => value, locale: () => 'en-US',
        } },
      ],
    });
    const fixture = TestBed.createComponent(SharedRegistrationLinksComponent);
    fixture.componentRef.setInput('workspaceId', workspaceId);
    const http = TestBed.inject(HttpTestingController);
    const element = fixture.nativeElement as HTMLElement;
    const control = (id: string) => element.querySelector<HTMLButtonElement>('[data-testid="' + id + '"]');
    fixture.detectChanges();

    control('shared-registration-open')!.click();
    http.expectOne({ method: 'GET', url: firstPage }).flush({ data: { items: [], hasMore: false } });
    fixture.detectChanges();

    control('shared-registration-save')!.click();
    const token = 'a'.repeat(64);
    const url = globalThis.location.origin + '/app/register/invite#shared=' + token;
    const link = {
      linkId, workspaceId, registrationLimit: 150, registrationCount: 0, versionNo: 1,
      issuedAtUtc: '2026-12-21T00:00:00Z', expiresAtUtc: '2026-12-28T00:00:00Z',
      revokedAtUtc: null, enableOwnSurveyAuthoring: false,
    };
    const issue = http.expectOne({ method: 'POST', url: endpoint });
    fixture.componentRef.setInput('accessGranted', false);
    fixture.detectChanges();
    expect(issue.cancelled).toBe(false);
    expect(control('shared-registration-save')).toBeNull();
    issue.flush({
      data: { link, token, share: { url, pngBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB' } },
    });
    fixture.detectChanges();
    expect(element.querySelector('[data-testid="shared-registration-url"]')).toBeNull();
    fixture.componentRef.setInput('accessGranted', true);
    fixture.detectChanges();
    expect(element.querySelector<HTMLInputElement>('[data-testid="shared-registration-url"]')?.value).toBe(url);
    expect(element.querySelector('[data-testid="shared-registration-qr"]')).not.toBeNull();

    control('shared-registration-dismiss')!.click();
    const reload = http.expectOne({ method: 'GET', url: firstPage });
    fixture.detectChanges();
    expect(fixture.componentInstance.status()).toBe('loading');
    expect(fixture.componentInstance.shareUrl()).toBeNull();
    expect(fixture.componentInstance.shareQr()).toBeNull();
    expect(element.querySelector('[data-testid="shared-registration-url"]')).toBeNull();
    expect(element.querySelector('[data-testid="shared-registration-qr"]')).toBeNull();

    reload.flush({ data: { items: [link], hasMore: false } });
    fixture.detectChanges();
    expect(fixture.componentInstance.rows()).toEqual([link]);
    expect(fixture.componentInstance.status()).toBe('ready');
    expect(element.querySelector('[data-testid="shared-registration-url"]')).toBeNull();
    expect(element.querySelector('[data-testid="shared-registration-qr"]')).toBeNull();
    http.verify();
  });
});
