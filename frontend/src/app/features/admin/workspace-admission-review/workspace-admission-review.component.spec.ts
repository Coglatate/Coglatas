import { ComponentFixture, TestBed } from '@angular/core/testing';
import { I18nService } from '../../../core/i18n/i18n.service';
import {
  AdmissionReviewBatch, AdmissionReviewContext, AdmissionReviewPage, AdmissionReviewRow,
  WorkspaceAdmissionReviewComponent
} from './workspace-admission-review.component';

const id = (value: number) => '00000000-0000-4000-8000-' + value.toString(16).padStart(12, '0');
const now = Date.parse('2026-12-14T00:00:00Z');
const context: AdmissionReviewContext = { workspaceId: id(1), contextId: 'current-actor-generation', canReview: true };
const row = (value: number, extra: Partial<AdmissionReviewRow> = {}): AdmissionReviewRow => ({
  requestId: id(value), linkId: id(2), applicantName: 'Synthetic applicant ' + value,
  requestedAtUtc: '2026-12-13T00:00:00Z', reviewUntilUtc: '2026-12-15T00:00:00Z',
  status: 'Pending', requestVersion: value, linkVersion: 4, reviewAllowed: true, ...extra
});
const makePage = (rows: readonly AdmissionReviewRow[], pageId = 'page-1'): AdmissionReviewPage =>
  ({ workspaceId: context.workspaceId, contextId: context.contextId, pageId, rows });

describe('WorkspaceAdmissionReviewComponent', () => {
  let fixture: ComponentFixture<WorkspaceAdmissionReviewComponent>;
  let component: WorkspaceAdmissionReviewComponent;
  let root: HTMLElement;
  let commands: AdmissionReviewBatch[];

  function setPage(page: AdmissionReviewPage | null): void {
    fixture.componentRef.setInput('page', page);
    fixture.detectChanges();
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    TestBed.inject(I18nService).setLocale('en');
    fixture = TestBed.createComponent(WorkspaceAdmissionReviewComponent);
    component = fixture.componentInstance;
    root = fixture.nativeElement as HTMLElement;
    commands = [];
    component.reviewRequested.subscribe(command => commands.push(command));
    fixture.componentRef.setInput('context', context);
    setPage(makePage([row(3), row(4), row(5, { status: 'Approved' }), row(6, { reviewAllowed: false }),
      row(7, { reviewUntilUtc: '2026-12-14T00:00:00Z' })]));
  });

  afterEach(() => {
    fixture.destroy();
    localStorage.removeItem('coglatas.locale');
    vi.useRealTimers();
  });

  it('selects only eligible pending rows and emits exact reviewed versions after confirmation', () => {
    component.selectPage();
    expect([...component.selected()]).toEqual([id(3), id(4)]);
    component.prepare('approve');
    fixture.detectChanges();
    expect(root.querySelector('#admission-confirm-title')?.textContent).toContain('Confirm approval');
    expect(commands).toEqual([]);

    component.confirm();
    fixture.detectChanges();
    expect(commands).toEqual([{
      workspaceId: context.workspaceId, contextId: context.contextId, pageId: 'page-1',
      decision: 'approve', items: [
        { requestId: id(3), linkId: id(2), expectedRequestVersion: 3, expectedLinkVersion: 4 },
        { requestId: id(4), linkId: id(2), expectedRequestVersion: 4, expectedLinkVersion: 4 }
      ]
    }]);
    expect(component.awaitingRefresh()).toBe(true);
    expect(component.rows()[0].status).toBe('Pending');
    component.selectPage();
    component.prepare('approve');
    component.confirm();
    expect(commands).toHaveLength(1);
  });

  it('allows a single rejection and cancelling without emitting a decision', () => {
    const target = component.rows()[1];
    component.toggle(target, true);
    component.prepare('reject');
    expect(component.confirmation()?.rows).toEqual([target]);
    component.cancel();
    component.confirm();
    expect(commands).toEqual([]);
    component.prepare('reject');
    component.confirm();
    expect(commands[0].decision).toBe('reject');
    expect(commands[0].items).toEqual([
      { requestId: target.requestId, linkId: target.linkId, expectedRequestVersion: 4, expectedLinkVersion: 4 }
    ]);
  });

  it('invalidates selections on new authoritative pages and does not accept an old actor context', () => {
    component.selectPage();
    component.prepare('approve');
    setPage(makePage([row(3, { requestVersion: 9 })], 'page-2'));
    expect(component.confirmation()).toBeNull();
    expect(component.selected().size).toBe(0);
    component.confirm();
    expect(commands).toEqual([]);

    fixture.componentRef.setInput('context', { ...context, contextId: 'new-actor-generation' });
    fixture.detectChanges();
    expect(component.currentPage()).toBeNull();
    expect(root.textContent).not.toContain('Synthetic applicant 3');
    component.selectPage();
    component.prepare('approve');
    component.confirm();
    expect(commands).toEqual([]);
  });

  it('clears confirmation and selected names on an invalid replacement with the same page identity', () => {
    component.selectPage();
    component.prepare('approve');
    fixture.detectChanges();
    expect(root.querySelector('#admission-confirm-title')).not.toBeNull();

    setPage(makePage([row(3, { requestVersion: 0 })]));
    expect(component.currentPage()).toBeNull();
    expect(component.confirmation()).toBeNull();
    expect(component.selected().size).toBe(0);
    expect(root.querySelector('#admission-confirm-title')).toBeNull();
    expect(root.textContent).not.toContain('Synthetic applicant 3');
    component.confirm();
    expect(commands).toEqual([]);
  });

  it('localizes fixed review text and retains applicant names', () => {
    component.selectPage();
    component.prepare('approve');
    TestBed.inject(I18nService).setLocale('ja');
    fixture.detectChanges();
    expect(root.querySelector('#admission-confirm-title')?.textContent).toContain('承認の確認');
    expect(root.textContent).toContain('Synthetic applicant 3');
    expect(root.textContent).toContain('2件選択中');
  });

  it('clears private rows on denial and rejects foreign, malformed or ambiguous pages', () => {
    for (const invalid of [
      { ...makePage([row(3)]), workspaceId: id(8) },
      makePage([row(3), row(3)], 'duplicate'),
      makePage([row(3, { requestVersion: 0 })], 'invalid-version'),
      makePage(Array.from({ length: 51 }, (_, index) => row(index + 10)), 'oversized')
    ]) {
      setPage(invalid);
      expect(component.currentPage()).toBeNull();
      expect(root.querySelectorAll('.admission-row')).toHaveLength(0);
    }
    setPage(makePage([row(3)], 'valid'));
    fixture.componentRef.setInput('context', { ...context, canReview: false });
    fixture.detectChanges();
    expect(component.currentPage()).toBeNull();
    expect(root.textContent).not.toContain('Synthetic applicant 3');
  });

  it('clears the prior actor rows even when a new authorized page arrives while busy', () => {
    component.selectPage();
    component.prepare('approve');
    const nextContext = { ...context, contextId: 'replacement-actor' };
    fixture.componentRef.setInput('context', nextContext);
    fixture.componentRef.setInput('page', { ...makePage([row(9)], 'new-context-page'), contextId: nextContext.contextId });
    fixture.componentRef.setInput('reviewing', true);
    fixture.detectChanges();

    expect(component.currentPage()).toBeNull();
    expect(component.confirmation()).toBeNull();
    expect(root.textContent).not.toContain('Synthetic applicant 3');
    component.confirm();
    expect(commands).toEqual([]);

    fixture.componentRef.setInput('reviewing', false);
    fixture.detectChanges();
    expect(component.rows().map(item => item.requestId)).toEqual([id(9)]);
  });

  it('does not unlock a previously submitted page after transient absence or denial', () => {
    component.selectPage();
    component.prepare('approve');
    component.confirm();
    expect(commands).toHaveLength(1);

    setPage(null);
    setPage(makePage([row(3)], 'page-1'));
    expect(component.awaitingRefresh()).toBe(true);
    fixture.componentRef.setInput('context', { ...context, canReview: false });
    fixture.detectChanges();
    expect(component.currentPage()).toBeNull();
    fixture.componentRef.setInput('context', context);
    fixture.detectChanges();
    expect(component.awaitingRefresh()).toBe(true);
    component.selectPage();
    component.prepare('approve');
    component.confirm();
    expect(commands).toHaveLength(1);
  });

  it('rechecks expiry at confirmation and requires a fresh page after a command', () => {
    component.toggle(component.rows()[0], true);
    component.prepare('approve');
    vi.setSystemTime(Date.parse('2026-12-15T00:00:00Z'));
    component.confirm();
    expect(commands).toEqual([]);
    expect(component.notice()).toBe('admission.review.expiredSelection');

    vi.setSystemTime(now);
    setPage(makePage([row(3)], 'next-page'));
    component.selectPage();
    component.prepare('approve');
    component.confirm();
    setPage(makePage([row(3, { requestVersion: 7 })], 'next-page'));
    expect(component.awaitingRefresh()).toBe(true);
    setPage(makePage([row(3, { requestVersion: 7, status: 'Approved' })], 'new-page'));
    expect(component.awaitingRefresh()).toBe(false);
    expect(component.rows()[0].status).toBe('Approved');
  });
});
