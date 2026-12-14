import { ComponentFixture, TestBed } from '@angular/core/testing';
import { WorkspaceAdmissionIssuedShare, WorkspaceAdmissionShareComponent, validWorkspaceAdmissionShare } from './workspace-admission-share.component';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aW5kAAAAASUVORK5CYII=';
const now = Date.parse('2026-12-14T00:00:00Z');
const sample = (origin: string, workspaceId = 'workspace-a'): WorkspaceAdmissionIssuedShare => ({
  workspaceId, requestLimit: 100, expiresAtUtc: '2026-12-21T00:00:00Z',
  url: origin + '/app/join/workspace#token=' + 'a'.repeat(64), pngBase64: png
});

describe('validWorkspaceAdmissionShare', () => {
  it('accepts only the expected same-origin scoped fragment contract', () => {
    const origin = 'https://portal.example.test';
    const value = sample(origin);
    expect(validWorkspaceAdmissionShare(value, 'workspace-a', origin, now)).toBe(true);
    for (const invalid of [
      { ...value, workspaceId: 'foreign' },
      { ...value, url: sample('https://other.example.test').url },
      { ...value, url: value.url.replace('#token=', '?token=') },
      { ...value, url: value.url.replace('/join/workspace', '/register/invite') },
      { ...value, url: value.url + '&extra=true' },
      { ...value, expiresAtUtc: '2026-12-14T00:00:00Z' },
      { ...value, requestLimit: 501 },
      { ...value, pngBase64: 'not-a-png' }
    ]) {
      expect(validWorkspaceAdmissionShare(invalid, 'workspace-a', origin, now)).toBe(false);
    }
  });
});

describe('WorkspaceAdmissionShareComponent', () => {
  let fixture: ComponentFixture<WorkspaceAdmissionShareComponent>;
  let component: WorkspaceAdmissionShareComponent;
  let root: HTMLElement;
  let previousLocation: PropertyDescriptor | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
    vi.stubGlobal('location', { origin: 'https://portal.example.test' });
    fixture = TestBed.createComponent(WorkspaceAdmissionShareComponent);
    component = fixture.componentInstance;
    root = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('workspaceId', 'workspace-a');
    fixture.componentRef.setInput('canIssue', true);
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation);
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
    expect(requests).toEqual([{ workspaceId: 'workspace-a', requestLimit: 100, validForDays: 7 }]);
    expect(component.share()).toBeNull();
    expect(root.querySelector('img')).toBeNull();
  });

  it('shows a supplied share only for the current authorized workspace and clears it on scope change', () => {
    const value = sample('https://portal.example.test');
    fixture.componentRef.setInput('issuedShare', value);
    fixture.detectChanges();
    expect(root.querySelector<HTMLInputElement>('[data-testid="admission-issued-url"]')?.value).toBe(value.url);
    expect(root.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,' + png);

    fixture.componentRef.setInput('workspaceId', 'workspace-b');
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="admission-share-result"]')).toBeNull();
    component.issuedShare = value;
    expect(component.share()).toBeNull();
  });

  it('clears the issued response on denial, new issuance and explicit dismissal', () => {
    const value = sample('https://portal.example.test');
    component.issuedShare = value;
    expect(component.share()).not.toBeNull();
    component.canIssue = false;
    component.issuedShare = value;
    expect(component.share()).toBeNull();
    component.canIssue = true;
    component.issuedShare = value;
    component.issuing = true;
    expect(component.share()).toBeNull();
    component.issuing = false;
    component.issuedShare = value;
    component.dismiss();
    expect(component.share()).toBeNull();
  });

  it('refuses a copy after expiry and discards the stale display', async () => {
    component.issuedShare = sample('https://portal.example.test');
    vi.setSystemTime(Date.parse('2026-12-21T00:00:00Z'));
    await component.copyLink();
    expect(component.share()).toBeNull();
    expect(component.message()).toContain('no longer available');
  });
});
