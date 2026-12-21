import { Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Location } from '@angular/common';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { EMPTY, catchError, combineLatest, distinctUntilChanged, expand, filter, forkJoin, fromEvent, interval, map, merge, Observable, Subscription, switchMap, take, throwIfEmpty, timer } from 'rxjs';
import { normalizeApiError } from '../../core/api/api-error.adapter';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { createCryptographicUuid, createLocalOpaqueId } from '../../core/security/client-id';
import { AnswerValue, AqApi, AqFeedbackWorkspaceRef, AQ_FEEDBACK_WORKSPACES_PAGE_SIZE, Page, aqSegment } from './aq-api';
import { AQ_FEEDBACK_EXPORT_COPY, type AqFeedbackExportStatus } from './aq-feedback-export-copy';
import { AqQuestionSummaryCard, QuestionSummary } from './aq-summary-card';
import { AQ_FEEDBACK_MODERATION_COPY, type AqFeedbackModerationStatus } from './aq-feedback-moderation-copy';
import { AQ_FEEDBACK_HOME_COPY } from './aq-feedback-home-copy';
import { AQ_FEEDBACK_INBOX_COPY } from './aq-feedback-inbox-copy';
import { AQ_FEEDBACK_DETAIL_COPY, type AqFeedbackDetailStatus } from './aq-feedback-detail-copy';

type Relation = 'own' | 'assigned' | 'granted' | 'managed';
type ActionMessage = { detailStatus: AqFeedbackDetailStatus } | { exportStatus: AqFeedbackExportStatus } | { followUpTaskCreated: true }
  | { moderationStatus: AqFeedbackModerationStatus };
interface ActionCapabilities extends NonNullable<AqFeedbackWorkspaceRef['capabilities']> {
  report: boolean;
  invite: boolean;
  privateNote: boolean;
  share: boolean;
}
interface Workspace extends AqFeedbackWorkspaceRef {
  relations: Relation[];
  capabilities?: ActionCapabilities;
}
interface Invitation {
  id: string;
  presentationLabel: string;
  direction: 'issued' | 'received';
  status: 'pending' | 'active' | 'declined' | 'revoked' | 'expired';
  versionNo: number;
  expiresAt?: string;
}
interface FeedbackAnswer {
  id: string;
  fieldKey: string;
  label?: string;
  visibility: 'visible' | 'hidden';
  value?: AnswerValue;
  choiceLabels?: (string | null)[];
  visibilityVersionNo?: number;
}
interface FeedbackRow { id: string; presentationId: string; submittedAt: string; answers: FeedbackAnswer[] }
interface Note { body: string }
interface ReportQueueEntry {
  report: { reportId: string; state: 'open' | 'resolved' | 'dismissed'; versionNo: number };
  openedAtUtc: string;
}
interface FollowUpTaskReference { projectId: string; taskId: string }
interface ReportDetail {
  report: ReportQueueEntry['report'];
  reason: string;
  canCreateFollowUpTask?: boolean;
  followUpTask?: FollowUpTaskReference;
}
interface FollowUpTaskResult {
  report: ReportQueueEntry['report'];
  followUpTask: FollowUpTaskReference;
}
const FOLLOW_UP_COPY = {
  ja: { create: 'タスクを作成', open: 'タスクを開く', created: 'フォローアップのタスクを作成しました。' },
  en: { create: 'Create follow-up Task', open: 'Open follow-up Task', created: 'Follow-up Task created.' },
};
interface Recipient { recipientRef: string; label: string }
interface ExportRequest { exportRequestId: string; execution?: 'durable' }
type ExportFormat = 'csv' | 'json' | 'xlsx' | 'pdf';
type ExportMode = 'aggregate' | 'detail';
interface PreparedExport { id: string; mode: ExportMode; execution?: 'durable' }
interface PendingExportCreation {
  readonly presentationId: string;
  readonly mode: ExportMode;
  readonly columns: readonly string[];
  readonly versionRef: string | null;
  readonly key: string;
}
interface ExportStatus {
  state: 'queued' | 'building' | 'ready' | 'failed' | 'cancelled' | 'expired' | 'revoked';
  attemptCount?: number;
}
interface ExportStatusReceipt extends ExportStatus {
  exportRequestId: string;
}
function isExportPending(state: ExportStatus['state']): boolean {
  return state === 'queued' || state === 'building';
}
interface Summary { responses: number; questions: QuestionSummary[] }
interface Comparison {
  comparison?: {
    cohorts: {
      cohortLabel: string;
      cells: {
        fieldKey: string;
        suppressed: boolean;
        sampleSize?: number;
        mean?: number;
        distribution?: { optionKey: string; responses: number }[];
      }[];
    }[];
  };
}

function displayFeedbackAnswer(answer: FeedbackAnswer, copy: (typeof AQ_FEEDBACK_INBOX_COPY)['ja' | 'en']): string {
  if (answer.choiceLabels) {
    return answer.choiceLabels.map(label => label || copy.unavailableChoiceLabel).join(copy.choiceSeparator);
  }
  const value = answer.value;
  if (value === undefined || value === null) return '';
  if (Array.isArray(value)) return copy.unavailableChoiceLabel;
  if (typeof value === 'boolean') return value ? copy.yes : copy.no;
  return String(value);
}

@Component({
  imports: [RouterLink],
  styleUrl: './aq-page.css',
  template: `
    <section [attr.lang]="i18n.localeTag()" class="aq-page">
      <h1>{{ copy.title }}</h1>
      <nav class="aq-actions" [attr.aria-label]="copy.navigation">
        <a routerLink="/aq/feedback/inbox">{{ copy.inbox }}</a>
        <a routerLink="/aq/manage">{{ copy.manage }}</a>
      </nav>
      @if (loading()) { <p role="status">{{ copy.loading }}</p> }
      @if (failed()) { <p role="alert">{{ copy.failed }}</p> }
      <button type="button" (click)="load()">{{ copy.refresh }}</button>
      @for (category of relations; track category) {
        <h2>{{ copy.relations[category] }}</h2>
        <ul class="aq-list">
          @for (item of related(category); track item.presentation.id) {
            <li>
              <a [routerLink]="['/aq/feedback', item.presentation.id]">{{ item.presentation.title }}</a>
              @if (category === 'managed') {
                <p><a [routerLink]="['/aq/manage', item.presentation.eventId]">{{ copy.manage }}</a></p>
              }
              @if (category === 'assigned' || category === 'managed') {
                <button type="button" [disabled]="comparisonBusy()" (click)="loadComparison(item.presentation.eventId)">{{ copy.comparison }}</button>
              }
            </li>
          } @empty { <li>{{ copy.empty }}</li> }
        </ul>
      }
      @if (more()) { <button type="button" [disabled]="loading()" (click)="load(more())">{{ copy.more }}</button> }
      @if (comparisonBusy()) { <p role="status">{{ copy.comparisonLoading }}</p> }
      @if (comparisonUnavailable()) { <p role="status">{{ copy.comparisonUnavailable }}</p> }
      @if (comparison(); as comparisonData) {
        <h2>{{ copy.comparison }}</h2>
        @for (cohort of comparisonData.cohorts; track cohort.cohortLabel) {
          <article class="aq-panel">
            <h3>{{ cohort.cohortLabel }}</h3>
            @for (cell of cohort.cells; track cell.fieldKey) {
              @if (cell.suppressed) { <p>{{ cell.fieldKey }} · {{ copy.suppressed }}</p> }
              @else {
                <p>{{ cell.fieldKey }} · {{ copy.validAnswers }} {{ cell.sampleSize === undefined ? '' : i18n.formatNumber(cell.sampleSize) }}
                  @if (cell.mean !== undefined) { · {{ copy.mean }} {{ i18n.formatNumber(cell.mean, meanOptions) }} }
                </p>
                @for (choice of cell.distribution ?? []; track choice.optionKey) {
                  <p>{{ choice.optionKey }} · {{ copy.choiceResponses(i18n.formatNumber(choice.responses)) }}</p>
                }
              }
            }
          </article>
        }
      }
      <h2>{{ copy.invitations }}</h2>
      @if (invitationFailure()) { <p role="alert">{{ copy.invitationFailed }}</p> }
      <ul class="aq-list">
        @for (invitation of invitations(); track invitation.id) {
          <li>
            <p>{{ invitation.presentationLabel }} · {{ invitation.direction === 'received' ? copy.received : copy.issued }} · {{ copy.invitationStatuses[invitation.status] }}</p>
            @if (invitation.expiresAt) {
              <p><time [attr.datetime]="invitation.expiresAt">{{ i18n.formatDateTime(invitation.expiresAt, dateOptions) }}</time></p>
            }
            <div class="aq-actions">
              @if (invitation.direction === 'received' && invitation.status === 'pending') {
                <button type="button" [disabled]="invitationBusy()" (click)="act(invitation, 'accept')">{{ copy.accept }}</button>
                <button type="button" [disabled]="invitationBusy()" (click)="act(invitation, 'decline')">{{ copy.decline }}</button>
              }
              @if (invitation.status === 'active' || (invitation.direction === 'issued' && invitation.status === 'pending')) {
                <button type="button" [disabled]="invitationBusy()" (click)="act(invitation, 'revoke')">{{ copy.revoke }}</button>
              }
            </div>
          </li>
        } @empty { <li>{{ copy.noInvitations }}</li> }
      </ul>
      @if (invitationMore()) {
        <button type="button" [disabled]="invitationBusy()" (click)="loadInvitations(invitationMore())">{{ copy.moreInvitations }}</button>
      }
    </section>
  `,
})
export class AqFeedbackHome {
  private readonly api = inject(AqApi);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly i18n = inject(I18nService);
  protected readonly dateOptions: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'medium' };
  protected readonly meanOptions: Intl.NumberFormatOptions = { maximumSignificantDigits: 21 };
  protected get copy() { return AQ_FEEDBACK_HOME_COPY[this.i18n.locale()]; }
  protected readonly relations: Relation[] = ['own', 'assigned', 'granted', 'managed'];
  protected readonly workspaces = signal<Workspace[]>([]);
  protected readonly invitations = signal<Invitation[]>([]);
  protected readonly loading = signal(false);
  protected readonly failed = signal(false);
  protected readonly invitationFailure = signal(false);
  protected readonly invitationBusy = signal(false);
  protected readonly more = signal('');
  protected readonly invitationMore = signal('');
  protected readonly comparison = signal<Comparison['comparison']>(undefined);
  protected readonly comparisonBusy = signal(false);
  protected readonly comparisonUnavailable = signal(false);
  private comparisonGeneration = 0;
  private generation = 0;
  private invitationGeneration = 0;

  constructor() {
    bindFeedbackRefresh(() => {
      this.workspaces.set([]);
      this.invitations.set([]);
      ++this.comparisonGeneration;
      this.comparison.set(undefined);
      this.comparisonBusy.set(false);
      this.comparisonUnavailable.set(false);
      this.load();
    });
  }

  protected related(relation: Relation): Workspace[] {
    return this.workspaces().filter(item => item.relations.includes(relation));
  }

  protected load(cursor?: string): void {
    const generation = ++this.generation;
    this.loading.set(true);
    this.failed.set(false);
    this.api.read<Page<Workspace>>('me/presentation-feedback', cursor ? { cursor } : {})
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: page => {
          if (generation !== this.generation) return;
          this.workspaces.set(cursor ? [...this.workspaces(), ...page.items] : page.items);
          this.more.set(page.nextCursor ?? '');
          this.loading.set(false);
        },
        error: () => {
          if (generation !== this.generation) return;
          this.workspaces.set([]);
          this.more.set('');
          this.failed.set(true);
          this.loading.set(false);
        },
      });
    if (!cursor) this.loadInvitations();
  }

  protected loadInvitations(cursor?: string): void {
    const generation = ++this.invitationGeneration;
    this.invitationBusy.set(true);
    this.api.read<Page<Invitation>>('me/feedback-invitations', cursor ? { cursor } : {})
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: page => {
          if (generation !== this.invitationGeneration) return;
          this.invitations.set(cursor ? [...this.invitations(), ...page.items] : page.items);
          this.invitationMore.set(page.nextCursor ?? '');
          this.invitationBusy.set(false);
        },
        error: () => {
          if (generation !== this.invitationGeneration) return;
          this.invitations.set([]);
          this.invitationMore.set('');
          this.invitationBusy.set(false);
        },
      });
  }

  protected loadComparison(eventId: string): void {
    const generation = ++this.comparisonGeneration;
    this.comparisonBusy.set(true);
    this.comparison.set(undefined);
    this.comparisonUnavailable.set(false);
    this.api.read<Comparison>('events/' + aqSegment(eventId) + '/feedback-summary')
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: result => {
          if (generation !== this.comparisonGeneration) return;
          this.comparison.set(result.comparison);
          this.comparisonUnavailable.set(!result.comparison);
          this.comparisonBusy.set(false);
        },
        error: () => {
          if (generation !== this.comparisonGeneration) return;
          this.comparisonUnavailable.set(true);
          this.comparisonBusy.set(false);
        },
      });
  }

  protected act(invitation: Invitation, action: 'accept' | 'decline' | 'revoke'): void {
    if (this.invitationBusy()) return;
    const expectedVersionNo = invitation.versionNo;
    const body = action === 'accept' ? { expectedVersionNo, consent: true }
      : action === 'revoke' ? { expectedVersionNo, reason: '閲覧招待の終了' } : { expectedVersionNo };
    this.invitationBusy.set(true);
    this.invitationFailure.set(false);
    this.api.command('POST', 'feedback-invitations/' + aqSegment(invitation.id) + '/' + action, body)
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: () => this.load(),
        error: () => {
          this.invitationFailure.set(true);
          this.loadInvitations();
        },
      });
  }
}

@Component({
  imports: [RouterLink, AqQuestionSummaryCard],
  styleUrls: ['./aq-page.css', './aq-feedback-detail.css'],
  templateUrl: './aq-feedback-detail.html',
})
export class AqFeedbackDetail {
  private readonly api = inject(AqApi);
  private readonly injector = inject(Injector);
  private readonly reportReason = viewChild<ElementRef<HTMLTextAreaElement>>('reportReason');
  private readonly destroyRef = inject(DestroyRef);
  protected readonly i18n = inject(I18nService);
  protected readonly dateOptions: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'medium' };
  protected get copy() { return AQ_FEEDBACK_DETAIL_COPY[this.i18n.locale()]; }
  protected get followUpCopy() { return FOLLOW_UP_COPY[this.i18n.locale()]; }
  protected get exportCopy() { return AQ_FEEDBACK_EXPORT_COPY[this.i18n.locale()]; }
  protected get moderationCopy() { return AQ_FEEDBACK_MODERATION_COPY[this.i18n.locale()]; }
  protected display(answer: FeedbackAnswer): string {
    return displayFeedbackAnswer(answer, AQ_FEEDBACK_INBOX_COPY[this.i18n.locale()]);
  }
  protected readonly summary = signal<Summary | null>(null);
  protected readonly presentationTitle = signal<string | undefined>(undefined);
  protected readonly selectedQuestion = signal('');
  protected readonly questionFilters = computed(() => this.summary()?.questions.filter(question => question.labels?.length) ?? []);
  protected readonly shared = signal<Note[]>([]);
  protected readonly rows = signal<FeedbackRow[]>([]);
  protected readonly more = signal('');
  protected readonly loading = signal(false);
  protected readonly failed = signal(false);
  protected readonly capabilities = signal<ActionCapabilities | undefined>(undefined);
  protected readonly recipients = signal<Recipient[]>([]);
  protected readonly recipient = signal('');
  protected readonly privateNotes = signal<Note[]>([]);
  protected readonly reportAnswer = signal('');
  protected readonly moderating = signal<FeedbackAnswer | null>(null);
  protected readonly moderationReason = signal('');
  protected readonly hiddenAnswer = signal<{ answerId: string; body: string } | null>(null);
  protected readonly reportQueue = signal<ReportQueueEntry[]>([]);
  protected readonly reportQueueAvailable = signal(false);
  protected readonly reportQueueMore = signal('');
  protected readonly reportQueueLoading = signal(false);
  protected readonly reportQueueFailed = signal(false);
  private reportQueueGeneration = 0;
  protected readonly reportUnderReview = signal<ReportQueueEntry | null>(null);
  protected readonly reportOriginalReason = signal('');
  protected readonly canCreateFollowUpTask = signal(false);
  protected readonly followUpTask = signal<FollowUpTaskReference | null>(null);
  protected readonly resolutionReason = signal('');
  protected readonly resolution = signal<'resolve' | 'dismiss'>('resolve');
  protected readonly reason = signal('');
  protected readonly noteBody = signal('');
  protected readonly noteKind = signal('private-notes');
  protected readonly actionBusy = signal(false);
  protected readonly actionFailed = signal(false);
  private readonly actionResult = signal<ActionMessage | null>(null);
  protected readonly actionMessage = computed(() => {
    const result = this.actionResult();
    if (!result) return null;
    const language = this.i18n.localeTag();
    if ('detailStatus' in result) return { text: this.copy.status[result.detailStatus], language, exportAction: false };
    if ('moderationStatus' in result) return { text: this.moderationCopy.status[result.moderationStatus], language, exportAction: false };
    if ('exportStatus' in result) return { text: this.exportCopy.status[result.exportStatus], language, exportAction: true };
    return { text: this.followUpCopy.created, language, exportAction: false };
  });
  protected readonly mayExport = computed(() => {
    const capabilities = this.capabilities();
    return capabilities?.exportAggregate === true || capabilities?.exportDetail === true;
  });
  protected readonly hasReviewSection = computed(() => {
    const capabilities = this.capabilities();
    return capabilities?.invite === true || capabilities?.privateNote === true || capabilities?.share === true ||
      this.reportQueueAvailable() || this.reportQueueFailed() || this.shared().length > 0;
  });
  private readonly preparedExport = signal<PreparedExport | null>(null);
  protected readonly activeExportMode = computed(() => {
    const prepared = this.preparedExport();
    return prepared && this.canExport(prepared.mode) ? prepared.mode : null;
  });
  private readonly pendingExportCreation = signal<PendingExportCreation | null>(null);
  protected readonly exportCreationPending = computed(() => {
    const pending = this.pendingExportCreation();
    return pending !== null && pending.presentationId === this.id && this.canExport(pending.mode);
  });
  protected readonly durableStatus = signal<ExportStatus | null>(null);
  protected readonly confirmExportCancel = signal(false);
  protected readonly exportPending = computed(() => {
    const status = this.durableStatus();
    return status !== null && isExportPending(status.state);
  });
  private exportPoll?: Subscription;
  private pendingDurableGrantKey?: string;
  private saveInFlight = false;
  protected readonly exportId = computed(() => {
    const prepared = this.preparedExport();
    return prepared && this.canExport(prepared.mode) ? prepared.id : '';
  });
  private generation = 0;
  private id = '';
  private actionsCursor?: string;
  private readonly focusExport = signal(false);
  protected readonly publicationVersionRef = signal<string | null>(null);
  private readonly focusIndividual = signal(false);
  private readonly individualHeading = viewChild<ElementRef<HTMLHeadingElement>>('individualHeading');
  private readonly exportHeading = viewChild<ElementRef<HTMLHeadingElement>>('exportHeading');

  constructor() {
    const route = inject(ActivatedRoute);
    const router = inject(Router);
    const location = inject(Location);
    combineLatest([route.paramMap, route.queryParamMap]).pipe(
      map(([params, query]) => ({ id: params.get('presentationId') ?? '', versionRef: query.get('versionRef') })),
      distinctUntilChanged((a, b) => a.id === b.id && a.versionRef === b.versionRef),
      takeUntilDestroyed(),
    ).subscribe(({ id, versionRef }) => {
      this.id = id;
      this.publicationVersionRef.set(versionRef);
      this.focusExport.set(route.snapshot.fragment === 'aq-feedback-export');
      this.focusIndividual.set(route.snapshot.fragment === 'aq-feedback-individual');
      const state = (router.currentNavigation()?.extras.state ?? location.getState()) as {
        presentationFeedback?: { presentationId?: unknown; cursor?: unknown };
      } | null;
      const selection = state?.presentationFeedback;
      this.actionsCursor = this.focusExport() && selection?.presentationId === id &&
        typeof selection.cursor === 'string' ? selection.cursor : undefined;
      this.selectedQuestion.set('');
      this.clearExport();
      this.load();
    });
    effect(() => {
      const heading = this.exportHeading()?.nativeElement;
      if (!this.focusExport() || !this.mayExport() || !heading) return;
      this.focusExport.set(false);
      afterNextRender({ write: () => {
        if (this.exportHeading()?.nativeElement === heading) heading.focus();
      } }, { injector: this.injector });
    });
    effect(() => {
      const heading = this.individualHeading()?.nativeElement;
      if (!this.focusIndividual() || !heading || this.loading() || this.failed()) return;
      this.focusIndividual.set(false);
      afterNextRender({ write: () => {
        if (this.individualHeading()?.nativeElement === heading) heading.focus();
      } }, { injector: this.injector });
    });
    bindFeedbackRefresh(
      () => this.load(undefined, { restoreReport: this.reportUnderReview() }),
      () => this.id,
      () => {
        this.clearExport();
        this.load();
      },
    );
  }

  protected jumpTo(event: MouseEvent): void {
    const link = event.currentTarget;
    if (!(link instanceof HTMLAnchorElement) || event.button !== 0 ||
        event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const heading = link.ownerDocument.getElementById(link.hash.slice(1));
    if (!heading) return;
    event.preventDefault();
    heading.focus();
  }

  protected filterQuestion(fieldKey: string): void {
    if (fieldKey === this.selectedQuestion() ||
        fieldKey && !this.questionFilters().some(question => question.fieldKey === fieldKey)) return;
    this.selectedQuestion.set(fieldKey);
    this.load(undefined, { keepSummary: true });
  }

  protected load(cursor?: string, { keepSummary = false, revalidatingModeration = false, restoreReport }: {
    keepSummary?: boolean;
    revalidatingModeration?: boolean;
    restoreReport?: ReportQueueEntry | null;
  } = {}): void {
    if (!this.id || (cursor && this.actionBusy())) return;
    const generation = ++this.generation;
    const path = 'presentations/' + aqSegment(this.id);
    const fieldKey = this.selectedQuestion();
    const versionRef = this.publicationVersionRef();
    const rows = this.api.read<Page<FeedbackRow>>(path + '/feedback', {
      ...(versionRef !== null ? { versionRef } : {}),
      ...(fieldKey ? { fieldKey } : {}),
      ...(cursor ? { cursor } : {}),
    });
    this.loading.set(true);
    this.failed.set(false);
    if (!cursor) {
      this.clear(keepSummary);
      this.api.read<Page<Note>>(path + '/shared-feedback').pipe(
        catchError(() => EMPTY), takeUntilDestroyed(this.destroyRef),
      ).subscribe(page => {
        if (generation === this.generation && !this.failed()) this.shared.set(page.items);
      });
    }
    forkJoin({ rows, summary: this.api.read<Summary>(path + '/feedback-summary', versionRef === null ? undefined : { versionRef }) })
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: data => {
          if (generation !== this.generation) return;
          if (fieldKey && !data.summary.questions.some(question => question.fieldKey === fieldKey && question.labels?.length)) {
            this.selectedQuestion.set('');
            this.load();
            return;
          }
          this.rows.set(cursor ? [...this.rows(), ...data.rows.items] : data.rows.items);
          this.summary.set(data.summary);
          this.more.set(data.rows.nextCursor ?? '');
          this.loading.set(false);
          if (!cursor) {
            this.loadActions(generation);
            if (!revalidatingModeration) {
              this.loadReportQueue();
              if (restoreReport && this.generation === generation) this.reviewReport(restoreReport);
            }
          }
        },
        error: () => {
          if (generation !== this.generation) return;
          this.clear();
          this.clearExport();
          this.selectedQuestion.set('');
          this.loading.set(false);
          this.failed.set(true);
        },
      });
  }

  protected loadReportQueue(cursor?: string): void {
    if (!this.id || this.reportQueueLoading() || (cursor && !this.reportQueueAvailable())) return;
    const generation = this.reportQueueGeneration;
    this.reportQueueLoading.set(true);
    this.reportQueueFailed.set(false);
    this.api.read<Page<ReportQueueEntry>>(this.presentationPath() + '/feedback-reports', {
      state: 'open', ...(cursor ? { cursor } : {}),
    }).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: page => {
        if (generation !== this.reportQueueGeneration) return;
        const entries = new Map((cursor ? this.reportQueue() : []).map(entry => [entry.report.reportId, entry]));
        for (const entry of page.items) entries.set(entry.report.reportId, entry);
        this.reportQueue.set([...entries.values()]);
        this.reportQueueMore.set(page.nextCursor ?? '');
        this.reportQueueAvailable.set(true);
        this.reportQueueLoading.set(false);
      },
      error: error => {
        if (generation !== this.reportQueueGeneration) return;
        const { httpStatus } = normalizeApiError(error);
        if (httpStatus === 401 || httpStatus === 403 || httpStatus === 404) {
          this.revalidateAfterModerationDenial();
          return;
        }
        this.reportQueueFailed.set(true);
        this.reportQueueLoading.set(false);
      },
    });
  }

  protected mayReport(): boolean {
    return this.capabilities()?.report === true;
  }

  protected beginReport(answerId: string): void {
    if (this.reportAnswer() !== answerId) this.reason.set('');
    this.reportAnswer.set(answerId);
    afterNextRender({ write: () => {
      if (this.reportAnswer() === answerId) this.reportReason()?.nativeElement.focus();
    } }, { injector: this.injector });
  }

  protected closeReport(trigger: HTMLButtonElement): void {
    this.reportAnswer.set('');
    this.reason.set('');
    trigger.focus();
  }

  protected sendReport(event: Event): void {
    event.preventDefault();
    const reason = this.reason().trim();
    if (!reason || !this.reportAnswer()) return;
    this.perform(this.api.command('POST', 'feedback/answers/' + aqSegment(this.reportAnswer()) + '/reports', { reason }),
      { detailStatus: 'reportSubmitted' }, () => {
        this.reportAnswer.set('');
        this.reason.set('');
      });
  }

  protected beginModeration(answer: FeedbackAnswer): void {
    if (this.moderating()?.id !== answer.id) this.moderationReason.set('');
    if (this.hiddenAnswer()?.answerId !== answer.id) this.hiddenAnswer.set(null);
    this.moderating.set(answer);
  }

  protected moderate(event: Event, answer: FeedbackAnswer): void {
    event.preventDefault();
    const reason = this.moderationReason().trim();
    if (!answer.visibilityVersionNo || !reason) return;
    this.perform(this.api.command('PATCH', 'feedback/answers/' + aqSegment(answer.id) + '/visibility', {
      expectedVersionNo: answer.visibilityVersionNo,
      action: answer.visibility === 'visible' ? 'hide' : 'restore',
      reason,
    }), { moderationStatus: 'updated' }, () => this.load(),
    error => this.handleModerationError(error, () => this.load()));
  }

  protected readHidden(answer: FeedbackAnswer): void {
    const generation = this.reportQueueGeneration;
    this.perform(this.api.read<{ body: string }>('feedback/answers/' + aqSegment(answer.id) + '/moderation-detail'),
      { moderationStatus: 'originalShown' }, value => {
        if (generation !== this.reportQueueGeneration) return;
        const current = this.moderating();
        if (current && current.id !== answer.id) {
          this.moderating.set(null);
          this.moderationReason.set('');
        }
        this.hiddenAnswer.set({ answerId: answer.id, body: value.body });
      }, this.handleModerationError);
  }

  protected reviewReport(entry: ReportQueueEntry): void {
    const generation = this.reportQueueGeneration;
    this.perform(this.api.read<ReportDetail>(
      'feedback/reports/' + aqSegment(entry.report.reportId)),
      { detailStatus: 'reportShown' }, detail => {
        if (generation !== this.reportQueueGeneration) return;
        if (detail.report.state !== 'open') {
          this.refreshReportQueue();
          return;
        }
        if (this.reportUnderReview()?.report.reportId !== detail.report.reportId) {
          this.resolutionReason.set('');
          this.resolution.set('resolve');
        }
        this.reportOriginalReason.set(detail.reason);
        this.canCreateFollowUpTask.set(detail.canCreateFollowUpTask === true);
        this.followUpTask.set(detail.followUpTask ?? null);
        this.reportUnderReview.set({ ...entry, report: detail.report });
      }, this.handleModerationError);
  }

  protected createFollowUpTask(entry: ReportQueueEntry): void {
    if (!this.canCreateFollowUpTask() || entry.report.state !== 'open') return;
    const generation = this.reportQueueGeneration;
    this.perform(this.api.command<FollowUpTaskResult>(
      'POST', 'feedback/reports/' + aqSegment(entry.report.reportId) + '/follow-up-task',
      { expectedVersionNo: entry.report.versionNo }), { followUpTaskCreated: true }, result => {
        if (generation !== this.reportQueueGeneration) return;
        this.reportUnderReview.set({ ...entry, report: result.report });
        this.canCreateFollowUpTask.set(false);
        this.followUpTask.set(result.followUpTask);
      }, this.handleModerationError);
  }

  protected resolveReport(event: Event, entry: ReportQueueEntry): void {
    event.preventDefault();
    const reason = this.resolutionReason().trim();
    if (!reason || entry.report.state !== 'open') return;
    this.perform(this.api.command('POST', 'feedback/reports/' + aqSegment(entry.report.reportId) + '/resolve', {
      expectedVersionNo: entry.report.versionNo, resolution: this.resolution(), reason,
    }), { detailStatus: 'resolutionSaved' }, () => this.load(), this.handleModerationError);
  }

  protected invite(): void {
    if (!this.recipient()) return;
    this.perform(this.api.command('POST', this.presentationPath() + '/feedback-invitations', { recipientRef: this.recipient() }),
      { detailStatus: 'invitationSent' }, () => this.recipient.set(''));
  }

  protected writeNote(event: Event): void {
    event.preventDefault();
    const body = this.noteBody().trim();
    if (!body) return;
    this.perform(this.api.command('POST', this.presentationPath() + '/' + this.noteKind(), { body }),
      { detailStatus: 'noteSaved' }, () => {
        this.noteBody.set('');
        this.load();
      });
  }

  protected requestExport(mode: ExportMode): void {
    if (this.actionBusy() || !this.canExport(mode) || this.pendingExportCreation()) return;
    this.clearExport();
    const columns = mode === 'aggregate' ? ['questionLabel', 'choiceCount'] : ['questionLabel', 'answerValue'];
    if (mode === 'aggregate' && this.summary()?.questions.some(question => question.statistics)) {
      columns.push('eligibleDenominator', 'numericMean', 'numericMedian', 'numericModes',
        'numericLowerQuartile', 'numericUpperQuartile', 'populationStdDev', 'numericFrequencies');
    }
    const pending: PendingExportCreation = {
      presentationId: this.id, mode, columns, key: createCryptographicUuid(), versionRef: this.publicationVersionRef(),
    };
    this.pendingExportCreation.set(pending);
    this.sendExportCreation(pending);
  }

  protected retryExportCreation(): void {
    const pending = this.pendingExportCreation();
    if (!pending || this.actionBusy() || pending.presentationId !== this.id || !this.canExport(pending.mode)) return;
    this.sendExportCreation(pending);
  }

  protected stopCheckingExportCreation(): void {
    if (!this.actionBusy() && this.exportCreationPending()) this.clearExport();
  }

  private sendExportCreation(pending: PendingExportCreation): void {
    // Preserve the exact original columns, mode and key even if the
    // authorized summary changes while an earlier response is unconfirmed.
    const create = this.api.command<ExportRequest>('POST',
      'presentations/' + aqSegment(pending.presentationId) + '/feedback-export',
      { mode: pending.mode, columns: pending.columns, ...(pending.versionRef !== null ? { versionRef: pending.versionRef } : {}) },
      pending.key).pipe(
      throwIfEmpty(() => new Error('Missing AQ export creation receipt')),
      map(result => {
        if (typeof result?.exportRequestId !== 'string' || !result.exportRequestId.trim() ||
            (result.execution !== undefined && result.execution !== 'durable')) {
          throw new Error('Invalid AQ export creation receipt');
        }
        return result;
      }),
    );
    this.perform(create, { exportStatus: 'requested' }, result => {
      if (this.pendingExportCreation() !== pending || !this.canExport(pending.mode)) return;
      this.pendingExportCreation.set(null);
      this.preparedExport.set({ id: result.exportRequestId, mode: pending.mode, execution: result.execution });
      if (result.execution === 'durable') {
        this.durableStatus.set({ state: 'queued', attemptCount: 0 });
        this.checkDurableExport();
      }
    }, error => {
      if (this.pendingExportCreation() !== pending) return;
      const { httpStatus, code } = normalizeApiError(error);
      // Transport, timeout, invalid success response, throttling and server
      // failures may leave an accepted request with an unconfirmed receipt.
      // Reuse the key only on explicit retry; never submit automatically.
      if (httpStatus === 0 || httpStatus === 408 || httpStatus === 429 ||
          (httpStatus >= 200 && httpStatus < 300) || httpStatus >= 500 ||
          (httpStatus === 409 && code === 'ConcurrentModification')) return;
      this.clearExport();
    });
  }

  protected checkDurableExport(): void {
    const prepared = this.preparedExport();
    if (prepared?.execution !== 'durable' || !this.exportId()) return;
    this.exportPoll?.unsubscribe();
    this.actionFailed.set(false);
    this.exportPoll = this.readExportStatus(prepared.id).pipe(
      expand(status => isExportPending(status.state)
        ? timer(2000).pipe(switchMap(() => this.readExportStatus(prepared.id)))
        : EMPTY),
      take(12),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe({
      next: status => {
        if (this.preparedExport() !== prepared) return;
        this.durableStatus.set(status);
        if (!isExportPending(status.state)) this.confirmExportCancel.set(false);
      },
      error: error => {
        if (this.preparedExport() !== prepared) return;
        this.actionFailed.set(true);
        this.handleExportError(error);
      },
    });
  }

  protected cancelDurableExport(): void {
    const id = this.exportId();
    if (!id || !this.exportPending() || !this.confirmExportCancel() || this.actionBusy()) return;
    const cancel = this.api.command<ExportStatusReceipt>('POST', this.exportPath(id) + '/cancel', {}).pipe(
      throwIfEmpty(() => new Error('Missing AQ export cancellation receipt')),
      map(receipt => {
        const status = this.validateExportStatusReceipt(receipt, id);
        if (status.state !== 'cancelled') throw new Error('Invalid AQ export cancellation receipt');
        return status;
      }),
    );
    this.perform(cancel, { exportStatus: 'cancelled' }, status => {
      this.exportPoll?.unsubscribe();
      this.confirmExportCancel.set(false);
      this.durableStatus.set(status);
    }, this.handleExportError);
  }

  private exportPath(id: string): string {
    return 'presentation-feedback-exports/' + aqSegment(id);
  }

  private validateExportStatusReceipt(status: ExportStatusReceipt, id: string): ExportStatus {
    if (!status || status.exportRequestId !== id ||
        !['queued', 'building', 'ready', 'failed', 'cancelled', 'expired', 'revoked'].includes(status.state) ||
        (status.attemptCount !== undefined &&
          (!Number.isSafeInteger(status.attemptCount) || status.attemptCount < 0))) {
      throw new Error('Invalid AQ export status receipt');
    }
    return status;
  }

  private readExportStatus(id: string): Observable<ExportStatus> {
    return this.api.read<ExportStatusReceipt>(this.exportPath(id)).pipe(
      throwIfEmpty(() => new Error('Missing AQ export status receipt')),
      map(status => this.validateExportStatusReceipt(status, id)),
    );
  }

  protected receiveExport(format: ExportFormat): void {
    const exportId = this.exportId();
    if (!exportId || this.actionBusy()) return;
    this.actionResult.set(null);
    const path = this.exportPath(exportId);
    this.perform(this.readExportStatus(exportId), { exportStatus: 'checked' }, result => {
      if (result.state !== 'ready') {
        const preparing = isExportPending(result.state);
        if (this.durableStatus()) this.durableStatus.set(result);
        else if (!preparing) this.clearExport();
        this.actionResult.set({ exportStatus: preparing ? 'preparing' : 'unavailable' });
        return;
      }
      const durable = this.durableStatus() !== null;
      const grantKey = durable ? this.pendingDurableGrantKey ??= createCryptographicUuid() : createCryptographicUuid();
      this.perform(this.api.command<{ grantId: string; expiresAt?: string }>(
        'POST', path + '/download-grants', {}, grantKey).pipe(
        throwIfEmpty(() => new Error('Missing AQ export download grant receipt')),
        map(grant => {
          if (typeof grant?.grantId !== 'string' || !grant.grantId.trim() ||
              (grant.expiresAt !== undefined &&
                (typeof grant.expiresAt !== 'string' || !Number.isFinite(Date.parse(grant.expiresAt))))) {
            throw new Error('Invalid AQ export download grant receipt');
          }
          return grant;
        }),
      ),
        { exportStatus: 'saveReady' }, grant => {
          this.pendingDurableGrantKey = undefined;
          if (grant.expiresAt && Date.parse(grant.expiresAt) <= Date.now()) {
            this.actionResult.set({ exportStatus: 'grantExpired' });
            return;
          }
          const content = this.api.download(path + '/download-grants/' + aqSegment(grant.grantId) + '/content', { format }).pipe(
            filter(blob => blob != null && blob.size > 0),
            throwIfEmpty(() => new Error('The export did not return any file content.')),
          );
          this.perform(content, { exportStatus: 'saved' }, blob => {
            let url: string | undefined;
            try {
              url = URL.createObjectURL(blob);
              const link = document.createElement('a');
              link.href = url;
              link.download = 'presentation-feedback.' + format;
              link.click();
            } catch {
              // The HTTP response alone does not mean browser handoff succeeded.
              this.actionResult.set(null);
              this.actionFailed.set(true);
              if (url !== undefined) URL.revokeObjectURL(url);
              return;
            }
            const downloadUrl = url;
            setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
          }, this.handleExportError);
        }, this.handleExportError);
    }, this.handleExportError);
  }

  private canExport(mode: ExportMode): boolean {
    const capabilities = this.capabilities();
    return mode === 'aggregate' ? capabilities?.exportAggregate === true : capabilities?.exportDetail === true;
  }

  private clearExport(): void {
    this.saveInFlight = false;
    this.exportPoll?.unsubscribe();
    this.exportPoll = undefined;
    this.durableStatus.set(null);
    this.confirmExportCancel.set(false);
    this.pendingDurableGrantKey = undefined;
    this.pendingExportCreation.set(null);
    this.preparedExport.set(null);
    const result = this.actionResult();
    if (result && 'exportStatus' in result) this.actionResult.set(null);
  }

  private readonly handleExportError = (error: unknown): void => {
    const { httpStatus } = normalizeApiError(error);
    if (httpStatus === 401 || httpStatus === 403 || httpStatus === 404 || httpStatus === 410) this.clearExport();
  };

  private presentationPath(): string {
    return 'presentations/' + aqSegment(this.id);
  }

  private perform<T>(operation: Observable<T>, message: ActionMessage, done: (data: T) => void,
    onError?: (error: unknown) => void): void {
    if (this.actionBusy()) return;
    const generation = this.generation;
    this.saveInFlight = 'exportStatus' in message &&
      (message.exportStatus === 'checked' || message.exportStatus === 'saveReady' || message.exportStatus === 'saved');
    this.actionBusy.set(true);
    this.actionFailed.set(false);
    operation.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: data => {
        if (generation !== this.generation) return;
        this.saveInFlight = false;
        this.actionBusy.set(false);
        this.actionResult.set(message);
        done(data);
      },
      error: error => {
        if (generation !== this.generation) return;
        this.saveInFlight = false;
        this.actionBusy.set(false);
        this.actionFailed.set(true);
        onError?.(error);
      },
    });
  }

  private loadActions(generation: number): void {
    this.api.read<Page<Workspace>>('me/presentation-feedback', {
      pageSize: AQ_FEEDBACK_WORKSPACES_PAGE_SIZE, ...(this.actionsCursor ? { cursor: this.actionsCursor } : {}),
    }).pipe(
      catchError(() => {
        if (this.generation === generation && !this.failed()) this.clearExport();
        return EMPTY;
      }), takeUntilDestroyed(this.destroyRef),
    ).subscribe(page => {
      if (this.generation !== generation || this.failed()) return;
      const workspace = page.items.find(item => item.presentation.id === this.id);
      const capabilities = workspace?.capabilities;
      this.presentationTitle.set(workspace?.presentation.title);
      this.capabilities.set(capabilities);
      const pending = this.pendingExportCreation();
      if ((this.preparedExport() && !this.exportId()) ||
          (pending && (pending.presentationId !== this.id || !this.canExport(pending.mode)))) this.clearExport();
      this.noteKind.set(capabilities?.privateNote ? 'private-notes' : 'shared-feedback');
      if (capabilities?.invite) {
        this.api.read<Page<Recipient>>(this.presentationPath() + '/feedback-invitation-recipients')
          .pipe(catchError(() => EMPTY), takeUntilDestroyed(this.destroyRef)).subscribe(result => {
            if (this.generation === generation && !this.failed()) this.recipients.set(result.items);
          });
      }
      if (capabilities?.privateNote) {
        this.api.read<Page<Note>>(this.presentationPath() + '/private-notes')
          .pipe(catchError(() => EMPTY), takeUntilDestroyed(this.destroyRef)).subscribe(result => {
            if (this.generation === generation && !this.failed()) this.privateNotes.set(result.items);
          });
      }
    });
  }

  private readonly handleModerationError = (error: unknown, onConflict = () => this.refreshReportQueue()): void => {
    const { httpStatus } = normalizeApiError(error);
    if (httpStatus === 401 || httpStatus === 403 || httpStatus === 404) this.revalidateAfterModerationDenial();
    if (httpStatus === 409) onConflict();
  };

  private revalidateAfterModerationDenial(): void {
    const hadModeration = this.reportQueueAvailable() || this.rows().some(row => row.answers.some(answer =>
      answer.visibility === 'hidden' || answer.visibilityVersionNo !== undefined));
    this.clearReportQueue();
    if (hadModeration) this.load(undefined, { revalidatingModeration: true });
  }

  private refreshReportQueue(): void {
    this.clearReportQueue();
    this.loadReportQueue();
  }

  private clearReportQueue(): void {
    ++this.reportQueueGeneration;
    this.reportQueue.set([]);
    this.reportQueueAvailable.set(false);
    this.reportQueueMore.set('');
    this.reportQueueLoading.set(false);
    this.reportQueueFailed.set(false);
    this.moderating.set(null);
    this.moderationReason.set('');
    this.hiddenAnswer.set(null);
    this.reportUnderReview.set(null);
    this.reportOriginalReason.set('');
    this.canCreateFollowUpTask.set(false);
    this.followUpTask.set(null);
    this.resolutionReason.set('');
    this.resolution.set('resolve');
  }

  private clear(keepSummary = false): void {
    // A refresh advances the action generation. Late status, grant and
    // content responses remain discarded; do not silently lose an in-flight
    // save while retaining an otherwise authorized prepared export.
    if (this.saveInFlight && this.preparedExport()) {
      this.actionResult.set({ exportStatus: 'saveInterrupted' });
    }
    this.saveInFlight = false;
    this.capabilities.set(undefined);
    this.presentationTitle.set(undefined);
    this.recipients.set([]);
    this.privateNotes.set([]);
    this.recipient.set('');
    this.reportAnswer.set('');
    this.reason.set('');
    this.clearReportQueue();
    this.noteBody.set('');
    this.actionBusy.set(false);
    this.rows.set([]);
    if (!keepSummary) this.summary.set(null);
    this.shared.set([]);
    this.more.set('');
  }
}

export function bindFeedbackRefresh(refresh: () => void, presentationId?: () => string | undefined, clear = refresh): void {
  const realtime = inject(RealtimeFacade);
  const destroy = inject(DestroyRef);
  const key = createLocalOpaqueId('aq');
  destroy.onDestroy(realtime.registerProtectedStateClearer(key, clear));
  destroy.onDestroy(realtime.registerCatchUp(key, refresh));
  merge(fromEvent(document, 'visibilitychange'), interval(30_000)).pipe(
    filter(() => document.visibilityState === 'visible'),
    takeUntilDestroyed(destroy),
  ).subscribe(refresh);
  realtime.durableEvents$.pipe(
    filter(event => {
      const id = presentationId?.();
      return event.eventType === 'Feedback.PresentationInvalidated.v1' && (!id || id === event.aggregateId);
    }),
    takeUntilDestroyed(destroy),
  ).subscribe(refresh);
  effect(() => {
    if (realtime.initialSynchronizationSettled()) {
      presentationId?.();
      untracked(refresh);
    }
  });
}

interface InboxEntry {
  submission: FeedbackRow;
  readerState: { isRead: boolean; observedRevision: number };
  reportStatus?: 'none' | 'open' | 'resolved';
}
interface InboxPage extends Page<InboxEntry> { unreadCount: number; unresolvedReportCount?: number }

@Component({
  selector: 'app-aq-feedback-inbox',
  imports: [RouterLink],
  styleUrl: './aq-page.css',
  styles: `
    .aq-page.aq-feedback-inbox-embedded { padding: 0; margin-block-start: 1rem; }
    .aq-feedback-inbox-embedded > .aq-meta { overflow-wrap: anywhere; }
    .aq-feedback-inbox-embedded .aq-feedback-inbox-filters { align-items: end; }
  `,
  template: `
    <section [attr.lang]="i18n.localeTag()" class="aq-page" [class.aq-feedback-inbox-embedded]="presentationId()" aria-labelledby="aq-feedback-inbox-heading">
      @if (presentationId()) {
        <h2 id="aq-feedback-inbox-heading">{{ copy.title }}</h2>
        @if (presentationTitle(); as title) { <p class="aq-meta">{{ title }}</p> }
      } @else {
        <a routerLink="/aq/feedback">{{ copy.presentations }}</a>
        <h1 id="aq-feedback-inbox-heading">{{ copy.title }}</h1>
      }
      <div class="aq-actions aq-feedback-inbox-filters">
        <label>{{ copy.readStatus }}
          <select [value]="readFilter()" [disabled]="!!presentationId() && denied()"
            (change)="readFilter.set($any($event.target).value); load()">
            <option value="">{{ copy.all }}</option>
            <option value="unread">{{ copy.unread }}</option>
            <option value="read">{{ copy.read }}</option>
          </select>
        </label>
        @if (!presentationId() || canFilterReports()) {
          <label>{{ copy.reports }}
            <select [value]="reportFilter()" (change)="reportFilter.set($any($event.target).value); load()">
              <option value="">{{ copy.all }}</option>
              <option value="open">{{ copy.open }}</option>
              <option value="resolved">{{ copy.resolved }}</option>
            </select>
          </label>
        }
        <button type="button" [disabled]="loading()" (click)="load()">{{ copy.refresh }}</button>
      </div>
      @if (loading()) { <p role="status">{{ copy.loading }}</p> }
      @if (failed()) { <p role="alert">{{ copy.failed }}</p> }
      @if (denied()) { <p role="alert">{{ copy.individualUnavailable }}</p> }
      @if (inbox(); as data) {
        <p>
          {{ copy.unreadCount(i18n.formatNumber(data.unreadCount)) }}
          @if (data.unresolvedReportCount !== undefined) {
            · {{ copy.unresolvedReportCount(i18n.formatNumber(data.unresolvedReportCount)) }}
          }
        </p>
        <ul class="aq-list">
          @for (entry of data.items; track entry.submission.id) {
            <li>
              <a [routerLink]="['/aq/feedback', entry.submission.presentationId]"
                [fragment]="presentationId() ? 'aq-feedback-individual' : undefined">{{ copy.feedback }}</a>
              <p>
                <time [attr.datetime]="entry.submission.submittedAt">{{ i18n.formatDateTime(entry.submission.submittedAt, dateOptions) }}</time>
                · {{ entry.readerState.isRead ? copy.read : copy.unread }}
              </p>
              @for (answer of entry.submission.answers; track answer.id) {
                @if (answer.visibility === 'visible') { <p>{{ display(answer) }}</p> }
              }
              <button type="button" [disabled]="busy()" (click)="toggle(entry)">{{ entry.readerState.isRead ? copy.markUnread : copy.markRead }}</button>
            </li>
          } @empty { <li>{{ copy.empty }}</li> }
        </ul>
        @if (data.nextCursor) {
          <button type="button" [disabled]="loading()" (click)="load(data.nextCursor)">{{ copy.more }}</button>
        }
      }
    </section>
  `,
})
export class AqFeedbackInbox {
  readonly presentationId = input<string>();
  readonly presentationTitle = input<string>();
  private readonly api = inject(AqApi);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly i18n = inject(I18nService);
  protected readonly dateOptions = { dateStyle: 'medium', timeStyle: 'medium' } as const;
  protected get copy() { return AQ_FEEDBACK_INBOX_COPY[this.i18n.locale()]; }

  protected display(answer: FeedbackAnswer): string {
    return displayFeedbackAnswer(answer, this.copy);
  }

  protected readonly inbox = signal<InboxPage | null>(null);
  protected readonly readFilter = signal('');
  protected readonly reportFilter = signal('');
  protected readonly loading = signal(false);
  protected readonly failed = signal(false);
  protected readonly busy = signal(false);
  protected readonly denied = signal(false);
  protected readonly canFilterReports = signal(false);
  private generation = 0;
  private readRequest?: Subscription;
  private mutationRequest?: Subscription;

  constructor() {
    bindFeedbackRefresh(() => this.load(), () => this.presentationId(), () => {
      if (this.presentationId()) {
        this.readRequest?.unsubscribe();
        this.mutationRequest?.unsubscribe();
        ++this.generation;
        this.inbox.set(null);
        this.loading.set(false);
        this.busy.set(false);
        this.failed.set(false);
        this.denied.set(true);
        this.canFilterReports.set(false);
        this.readFilter.set('');
        this.reportFilter.set('');
      } else {
        this.load();
      }
    });
  }

  protected load(cursor?: string): void {
    const generation = ++this.generation;
    const presentation = this.presentationId();
    this.readRequest?.unsubscribe();
    this.loading.set(true);
    this.failed.set(false);
    this.denied.set(false);
    if (!cursor) this.inbox.set(null);
    const params: Record<string, string> = {};
    if (presentation) params['presentationId'] = presentation;
    if (cursor) params['cursor'] = cursor;
    if (this.readFilter()) params['isRead'] = this.readFilter() === 'read' ? 'true' : 'false';
    if (this.reportFilter()) params['reportStatus'] = this.reportFilter();
    this.readRequest = this.api.read<InboxPage>('feedback/inbox', params).pipe(
      map(data => {
        if (presentation && data.items.some(row => row.submission.presentationId !== presentation)) {
          throw new Error('Unexpected presentation feedback response.');
        }
        return data;
      }),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe({
      next: data => {
        if (generation !== this.generation || presentation !== this.presentationId()) return;
        this.inbox.set(cursor ? { ...data, items: [...this.inbox()?.items ?? [], ...data.items] } : data);
        this.canFilterReports.set(data.unresolvedReportCount !== undefined);
        this.loading.set(false);
      },
      error: error => {
        if (generation !== this.generation || presentation !== this.presentationId()) return;
        this.inbox.set(null);
        this.loading.set(false);
        this.handleFailure(error);
      },
    });
  }

  protected toggle(entry: InboxEntry): void {
    if (this.busy() || !this.inbox()?.items.includes(entry)) return;
    this.busy.set(true);
    this.mutationRequest = this.api.command('PATCH', 'feedback/submissions/' + aqSegment(entry.submission.id) + '/read-state', {
      isRead: !entry.readerState.isRead,
      observedRevision: entry.readerState.observedRevision,
    }).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        this.busy.set(false);
        this.load();
      },
      error: error => {
        this.busy.set(false);
        this.inbox.set(null);
        this.handleFailure(error);
      },
    });
  }

  private handleFailure(error: unknown): void {
    const { httpStatus } = normalizeApiError(error);
    const denied = !!this.presentationId() && (httpStatus === 401 || httpStatus === 403 || httpStatus === 404);
    this.denied.set(denied);
    this.failed.set(!denied);
    if (denied) {
      this.canFilterReports.set(false);
      this.reportFilter.set('');
    }
  }
}
