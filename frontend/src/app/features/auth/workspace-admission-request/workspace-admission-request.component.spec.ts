import { ComponentFixture, TestBed } from '@angular/core/testing';
import { I18nService } from '../../../core/i18n/i18n.service';
import { AdmissionApplicantProjection, WorkspaceAdmissionRequestComponent } from './workspace-admission-request.component';

describe('WorkspaceAdmissionRequestComponent', () => {
  let fixture: ComponentFixture<WorkspaceAdmissionRequestComponent>;
  let component: WorkspaceAdmissionRequestComponent;
  let root: HTMLElement;
  let emitted: unknown[];
  const projection = (status: AdmissionApplicantProjection['status'], projectionId = 'current-projection'): AdmissionApplicantProjection =>
    ({ contextId: 'actor-generation', projectionId, status, workspaceName: 'Synthetic workspace' });

  function setProjection(value: AdmissionApplicantProjection): void {
    fixture.componentRef.setInput('projection', value);
    fixture.detectChanges();
  }

  beforeEach(() => {
    TestBed.inject(I18nService).setLocale('en');
    fixture = TestBed.createComponent(WorkspaceAdmissionRequestComponent);
    component = fixture.componentInstance;
    root = fixture.nativeElement as HTMLElement;
    emitted = [];
    component.submitRequested.subscribe(value => emitted.push(value));
    fixture.componentRef.setInput('contextId', 'actor-generation');
    setProjection(projection('eligible'));
  });

  afterEach(() => {
    localStorage.removeItem('coglatas.locale');
  });

  it('localizes fixed applicant text while preserving the workspace name', () => {
    TestBed.inject(I18nService).setLocale('ja');
    fixture.detectChanges();
    expect(root.querySelector('h2')?.textContent).toContain('ワークスペースへの参加申請');
    expect(root.textContent).toContain('Synthetic workspace');
    expect(root.querySelector('[data-testid="admission-submit-request"]')?.textContent).toContain('申請する');
  });

  it('requires explicit confirmation, emits no credential and waits for a fresh result', () => {
    component.request();
    expect(emitted).toEqual([]);
    component.confirmed.set(true);
    component.request();
    component.confirmed.set(true);
    component.request();
    expect(emitted).toEqual([{ contextId: 'actor-generation', projectionId: 'current-projection' }]);
    expect(component.current()?.status).toBe('eligible');
    setProjection(projection('pending', 'fresh-projection'));
    expect(root.textContent).toContain('awaiting review');
    expect(component.awaitingResult()).toBe(false);
    expect(root.querySelector('[data-testid="admission-submit-request"]')).toBeNull();
  });

  it('does not permit repeated submission of the same projection after transient absence', () => {
    component.confirmed.set(true);
    component.request();
    fixture.componentRef.setInput('projection', null);
    fixture.detectChanges();
    setProjection(projection('eligible'));
    expect(component.awaitingResult()).toBe(true);
    component.confirmed.set(true);
    component.request();
    expect(emitted).toHaveLength(1);
  });

  it('does not show private workspace details or controls before identity admission', () => {
    for (const status of ['signInRequired', 'identityRequired', 'unavailable'] as const) {
      setProjection(projection(status, status));
      expect(root.textContent).not.toContain('Synthetic workspace');
      expect(root.querySelector('[data-testid="admission-submit-request"]')).toBeNull();
      component.confirmed.set(true);
      component.request();
    }
    expect(emitted).toEqual([]);
  });

  it('invalidates a prior projection after context replacement and distinguishes approval from access', () => {
    component.confirmed.set(true);
    fixture.componentRef.setInput('contextId', 'next-actor');
    fixture.detectChanges();
    expect(component.current()).toBeNull();
    component.request();
    expect(emitted).toEqual([]);

    setProjection({ ...projection('approved', 'next-projection'), contextId: 'next-actor' });
    expect(root.textContent).toContain('Workspace access is checked separately');
    expect(root.querySelector('[data-testid="admission-submit-request"]')).toBeNull();
  });
});
