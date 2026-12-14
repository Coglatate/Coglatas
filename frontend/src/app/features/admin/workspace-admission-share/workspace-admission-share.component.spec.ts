import { ComponentFixture, TestBed } from '@angular/core/testing';
import { I18nService } from '../../../core/i18n/i18n.service';
import { WorkspaceAdmissionIssuedShare, WorkspaceAdmissionShareComponent, validWorkspaceAdmissionShare } from './workspace-admission-share.component';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aW5kAAAAASUVORK5CYII=';
const now = Date.parse('2026-12-14T00:00:00Z');
const sample = (origin: string, workspaceId = 'workspace-a'): WorkspaceAdmissionIssuedShare => ({
  workspaceId, contextId: 'actor-generation', requestLimit: 100, expiresAtUtc: '2026-12-21T00:00:00Z',
  url: origin + '/app/join/workspace#token=' + 'a'.repeat(64), pngBase64: png
});

describe('validWorkspaceAdmissionShare', () => {
  it('accepts only the expected same-origin scoped fragment contract', () => {
    const origin = 'https://portal.example.test';
    const value = sample(origin);
    expect(validWorkspaceAdmissionShare(value, 'workspace-a', 'actor-generation', origin, now)).toBe(true);
    for (const invalid of [
      { ...value, workspaceId: 'foreign' },
      { ...value, contextId: 'foreign-actor' },
      { ...value, url: sample('https://other.example.test').url },
      { ...value, url: value.url.replace('#token=', '?token=') },
      { ...value, url: value.url.replace('/join/workspace', '/register/invite') },
      { ...value, url: value.url + '&extra=true' },
      { ...value, expiresAtUtc: '2026-12-14T00:00:00Z' },
      { ...value, requestLimit: 501 },
      { ...value, pngBase64: 'not-a-png' }
    ]) {
      expect(validWorkspaceAdmissionShare(invalid, 'workspace-a', 'actor-generation', origin, now)).toBe(false);
    }
  });
});

describe('WorkspaceAdmissionShareComponent', () => {
  let fixture: ComponentFixture<WorkspaceAdmissionShareComponent>;
  let component: WorkspaceAdmissionShareComponent;
  let root: HTMLElement;
  const currentOrigin = () => globalThis.location.origin;
  const setShare = (value: WorkspaceAdmissionIssuedShare | null) => {
    fixture.componentRef.setInput('issuedShare', value);
    fixture.detectChanges();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    TestBed.inject(I18nService).setLocale('en');
    fixture = TestBed.createComponent(WorkspaceAdmissionShareComponent);
    component = fixture.componentInstance;
    root = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('workspaceId', 'workspace-a');
    fixture.componentRef.setInput('contextId', 'actor-generation');
    fixture.componentRef.setInput('canIssue', true);
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    localStorage.removeItem('coglatas.locale');
    vi.useRealTimers();
  });

  it('emits bounded settings only after explicit request and does not fabricate a share', () => {
    const requests: unknown[] = [];
    component.issueRequested.subscribe(value => requests.push(value));
    component.limit.set(501);
    component.requestIssue();
    component.limit.set(100);
    component.days.set(1.5);
    component.requestIssue();
    expect(requests).toEqual([]);
    component.days.set(7);
    component.requestIssue();
    expect(requests).toEqual([{ workspaceId: 'workspace-a', contextId: 'actor-generation', requestLimit: 100, validForDays: 7 }]);
    expect(component.share()).toBeNull();
    expect(root.querySelector('img')).toBeNull();
  });

  it('shows a supplied share only for the current authorized workspace and clears it on scope change', () => {
    const value = sample(currentOrigin());
    fixture.componentRef.setInput('issuedShare', value);
    fixture.detectChanges();
    expect(root.querySelector<HTMLInputElement>('[data-testid="admission-issued-url"]')?.value).toBe(value.url);
    expect(root.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,' + png);

    fixture.componentRef.setInput('workspaceId', 'workspace-b');
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="admission-share-result"]')).toBeNull();
    setShare({ ...value });
    expect(component.share()).toBeNull();
  });

  it('clears the issued response on denial, new issuance and explicit dismissal', () => {
    const value = sample(currentOrigin());
    setShare(value);
    expect(component.share()).not.toBeNull();
    fixture.componentRef.setInput('canIssue', false);
    fixture.detectChanges();
    setShare({ ...value });
    expect(component.share()).toBeNull();
    fixture.componentRef.setInput('canIssue', true);
    fixture.detectChanges();
    expect(component.share()).toBeNull();
    setShare({ ...value });
    fixture.componentRef.setInput('issuing', true);
    fixture.detectChanges();
    expect(component.share()).toBeNull();
    fixture.componentRef.setInput('issuing', false);
    fixture.detectChanges();
    expect(component.share()).toBeNull();
    setShare({ ...value });
    component.dismiss();
    expect(component.share()).toBeNull();
  });

  it('uses all inputs in the same update and clears expired QR and URL automatically', () => {
    const value = { ...sample(currentOrigin(), 'workspace-b'), expiresAtUtc: '2026-12-14T00:00:01+00:00' };
    fixture.componentRef.setInput('issuedShare', value);
    fixture.componentRef.setInput('workspaceId', 'workspace-b');
    fixture.detectChanges();
    expect(component.share()).not.toBeNull();
    vi.advanceTimersByTime(1000);
    fixture.detectChanges();
    expect(component.share()).toBeNull();
    expect(root.querySelector('img')).toBeNull();
    expect(component.message()).toBe('admission.share.expired');
  });

  it('clears old actor share artifacts even when the Workspace stays the same', () => {
    const old = sample(currentOrigin());
    setShare(old);
    expect(component.share()).not.toBeNull();

    fixture.componentRef.setInput('contextId', 'replacement-actor');
    fixture.detectChanges();
    expect(component.share()).toBeNull();
    setShare({ ...old });
    expect(component.share()).toBeNull();

    setShare({ ...old, contextId: 'replacement-actor' });
    expect(component.share()).not.toBeNull();
    fixture.componentRef.setInput('contextId', '');
    fixture.detectChanges();
    expect(component.share()).toBeNull();
    expect(component.canPrepare()).toBe(false);
  });

  it('localizes share labels, expiry details and the QR description without changing the issued URL', () => {
    const value = sample(currentOrigin());
    setShare(value);
    TestBed.inject(I18nService).setLocale('ja');
    fixture.detectChanges();
    expect(root.querySelector('h2')?.textContent).toContain('ワークスペース参加リンク');
    expect(root.querySelector('img')?.getAttribute('alt')).toBe('ワークスペース参加申請用QRコード');
    expect(root.textContent).toContain('最大申請件数：100');
    expect(root.querySelector<HTMLInputElement>('[data-testid="admission-issued-url"]')?.value).toBe(value.url);
  });

  it('refuses a copy after expiry and discards the stale display', async () => {
    setShare(sample(currentOrigin()));
    vi.setSystemTime(Date.parse('2026-12-21T00:00:00Z'));
    await component.copyLink();
    expect(component.share()).toBeNull();
    expect(component.message()).toBe('admission.share.expired');
  });
});
