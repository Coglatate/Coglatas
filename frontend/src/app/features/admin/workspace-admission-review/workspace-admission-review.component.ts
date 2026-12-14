import { ChangeDetectionStrategy, Component, EventEmitter, Input, OnChanges, OnDestroy, Output, SimpleChanges, computed, inject, signal } from '@angular/core';

import { I18nService, TranslationKey } from '../../../core/i18n/i18n.service';

export type AdmissionReviewStatus = 'admission.review.pending' | 'admission.review.approved' | 'admission.review.rejected';
export type AdmissionReviewDecision = 'approve' | 'reject';

export interface AdmissionReviewContext {
  readonly workspaceId: string;
  /** Parent-owned, non-secret generation binding to current actor/session/scope. */
  readonly contextId: string;
  readonly canReview: boolean;
}

export interface AdmissionReviewRow {
  readonly requestId: string;
  readonly linkId: string;
  readonly applicantName: string;
  readonly requestedAtUtc: string;
  readonly reviewUntilUtc: string;
  readonly status: AdmissionReviewStatus;
  readonly requestVersion: number;
  readonly linkVersion: number;
  readonly reviewAllowed: boolean;
}

export interface AdmissionReviewPage {
  readonly workspaceId: string;
  readonly contextId: string;
  /** New identity for each authoritative page read, not a credential. */
  readonly pageId: string;
  readonly rows: readonly AdmissionReviewRow[];
}

export interface AdmissionReviewItem {
  readonly requestId: string;
  readonly linkId: string;
  readonly expectedRequestVersion: number;
  readonly expectedLinkVersion: number;
}

export interface AdmissionReviewBatch {
  readonly workspaceId: string;
  readonly contextId: string;
  readonly pageId: string;
  readonly decision: AdmissionReviewDecision;
  readonly items: readonly AdmissionReviewItem[];
}

const MAX_PAGE_ROWS = 50;
const MAX_LABEL_LENGTH = 256;
const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const emptyGuid = '00000000-0000-0000-0000-000000000000';
const validId = (value: unknown): value is string =>
  typeof value === 'string' && guid.test(value) && value !== emptyGuid;
const validLabel = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_LABEL_LENGTH;
const validVersion = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const validUtc = (value: unknown): value is string =>
  typeof value === 'string' && /(?:Z|\+00:00)$/u.test(value) && Number.isFinite(Date.parse(value));

function validPage(page: AdmissionReviewPage | null, context: AdmissionReviewContext | null): page is AdmissionReviewPage {
  if (!context?.canReview || !validId(context.workspaceId) || !validLabel(context.contextId) ||
      !page || page.workspaceId !== context.workspaceId || page.contextId !== context.contextId ||
      !validLabel(page.pageId) || !Array.isArray(page.rows) || page.rows.length > MAX_PAGE_ROWS) return false;
  const ids = new Set<string>();
  for (const row of page.rows) {
    if (!row || !validId(row.requestId) || !validId(row.linkId) || !validLabel(row.applicantName) ||
        !validVersion(row.requestVersion) || !validVersion(row.linkVersion) ||
        !validUtc(row.requestedAtUtc) || !validUtc(row.reviewUntilUtc) ||
        Date.parse(row.requestedAtUtc) >= Date.parse(row.reviewUntilUtc) ||
        !['admission.review.pending', 'admission.review.approved', 'admission.review.rejected'].includes(row.status) ||
        typeof row.reviewAllowed !== 'boolean' || ids.has(row.requestId.toLowerCase())) return false;
    ids.add(row.requestId.toLowerCase());
  }
  return true;
}

function canReviewRow(row: AdmissionReviewRow, now: number): boolean {
  return row.status === 'admission.review.pending' && row.reviewAllowed && Date.parse(row.reviewUntilUtc) > now;
}

type ReviewPageIdentity = Pick<AdmissionReviewPage, 'workspaceId' | 'contextId' | 'pageId'>;

function samePage(left: ReviewPageIdentity | null, right: ReviewPageIdentity | null): boolean {
  return !!left && !!right && left.workspaceId === right.workspaceId &&
    left.contextId === right.contextId && left.pageId === right.pageId;
}

interface ReviewConfirmation {
  readonly page: AdmissionReviewPage;
  readonly decision: AdmissionReviewDecision;
  readonly rows: readonly AdmissionReviewRow[];
}

/**
 * Unrouted presentation candidate. The parent supplies a current authorized
 * page and context generation, owns the actual command, per-item outcomes,
 * cancellation and authoritative reload. This component never grants access.
 */
@Component({
  selector: 'app-workspace-admission-review',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './workspace-admission-review.component.html',
  styleUrl: './workspace-admission-review.component.scss'
})
export class WorkspaceAdmissionReviewComponent implements OnChanges, OnDestroy {
  @Input() context: AdmissionReviewContext | null = null;
  @Input() page: AdmissionReviewPage | null = null;
  @Input() reviewing = false;

  @Output() readonly reviewRequested = new EventEmitter<AdmissionReviewBatch>();
  @Output() readonly refreshRequested = new EventEmitter<void>();

  readonly i18n = inject(I18nService);
  readonly currentPage = signal<AdmissionReviewPage | null>(null);
  readonly available = signal(false);
  readonly busy = signal(false);
  readonly awaitingRefresh = signal(false);
  readonly selected = signal<ReadonlySet<string>>(new Set());
  readonly confirmation = signal<ReviewConfirmation | null>(null);
  readonly notice = signal<TranslationKey | ''>('');
  readonly rows = computed(() => this.currentPage()?.rows ?? []);
  readonly blocked = computed(() => !this.available() || this.busy() || this.awaitingRefresh() || !this.currentPage());
  private emittedPage: ReviewPageIdentity | null = null;

  ngOnChanges(changes: SimpleChanges): void {
    const page = this.page;
    const contextChanged = !!changes['context'];
    const pageChanged = !samePage(this.currentPage(), page);
    this.available.set(this.context?.canReview === true);
    this.busy.set(this.reviewing);
    if (contextChanged || pageChanged || this.reviewing || !this.available()) {
      this.resetSelection();
    }

    if (!validPage(page, this.context)) {
      this.resetSelection();
      this.currentPage.set(null);
      this.notice.set('');
      return;
    }

    // Even during an active command, never retain the previous actor/page
    // when the current input belongs to a different generation.
    if (this.reviewing) {
      if (pageChanged) {
        this.currentPage.set(null);
        this.notice.set('');
      }
      return;
    }

    if (pageChanged) {
      this.currentPage.set({ ...page, rows: page.rows.map(row => ({ ...row })) });
      const alreadyEmitted = samePage(this.emittedPage, page);
      this.awaitingRefresh.set(alreadyEmitted);
      this.notice.set(alreadyEmitted ? 'admission.review.refreshRequired' : '');
    }
  }

  statusLabel(status: AdmissionReviewStatus): string {
    const key: TranslationKey = status === 'Pending' ? 'admission.review.pending' :
      status === 'Approved' ? 'admission.review.approved' : 'admission.review.rejected';
    return this.i18n.translate(key);
  }

  rowSelectable(row: AdmissionReviewRow): boolean {
    return !this.blocked() && !this.confirmation() && canReviewRow(row, Date.now());
  }

  toggle(row: AdmissionReviewRow, checked: boolean): void {
    if (!this.rowSelectable(row) || !this.rows().includes(row)) return;
    const selected = new Set(this.selected());
    if (checked) selected.add(row.requestId);
    else selected.delete(row.requestId);
    this.selected.set(selected);
  }

  selectPage(): void {
    if (this.blocked() || this.confirmation()) return;
    const now = Date.now();
    this.selected.set(new Set(this.rows().filter(row => canReviewRow(row, now)).map(row => row.requestId)));
  }

  clearSelection(): void {
    if (!this.confirmation()) this.selected.set(new Set());
  }

  prepare(decision: AdmissionReviewDecision): void {
    const page = this.currentPage();
    if (this.blocked() || !page || this.confirmation() || !['approve', 'reject'].includes(decision)) return;
    const rows = this.selectedRows(page);
    if (!rows) {
      this.resetSelection();
      this.notice.set('admission.review.staleSelection');
      return;
    }
    this.notice.set('');
    this.confirmation.set({ page, decision, rows });
  }

  cancel(): void {
    this.confirmation.set(null);
  }

  confirm(): void {
    const current = this.currentPage();
    const confirmation = this.confirmation();
    if (this.blocked() || !current || !confirmation || confirmation.page !== current ||
        !validPage(this.page, this.context) || this.page.pageId !== current.pageId ||
        this.page.contextId !== current.contextId) return;

    const rows = this.selectedRows(current);
    if (!rows || rows.length !== confirmation.rows.length ||
        rows.some((row, index) => row !== confirmation.rows[index])) {
      this.resetSelection();
      this.notice.set('admission.review.expiredSelection');
      return;
    }

    const command: AdmissionReviewBatch = {
      workspaceId: current.workspaceId,
      contextId: current.contextId,
      pageId: current.pageId,
      decision: confirmation.decision,
      items: rows.map(row => ({
        requestId: row.requestId,
        linkId: row.linkId,
        expectedRequestVersion: row.requestVersion,
        expectedLinkVersion: row.linkVersion
      }))
    };
    // Do not optimistically change status or emit a second command from this page.
    this.emittedPage = { workspaceId: current.workspaceId, contextId: current.contextId, pageId: current.pageId };
    this.awaitingRefresh.set(true);
    this.resetSelection();
    this.notice.set('admission.review.waiting');
    this.reviewRequested.emit(command);
  }

  requestRefresh(): void {
    if (!this.available() || this.busy()) return;
    this.resetSelection();
    this.refreshRequested.emit();
  }

  private selectedRows(page: AdmissionReviewPage): readonly AdmissionReviewRow[] | null {
    const selected = this.selected();
    const rows = page.rows.filter(row => selected.has(row.requestId));
    const now = Date.now();
    return rows.length > 0 && rows.length === selected.size && rows.every(row => canReviewRow(row, now))
      ? rows : null;
  }

  private resetSelection(): void {
    this.selected.set(new Set());
    this.confirmation.set(null);
  }

  ngOnDestroy(): void {
    this.resetSelection();
    this.currentPage.set(null);
    this.emittedPage = null;
    this.notice.set('');
  }
}
