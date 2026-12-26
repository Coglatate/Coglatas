import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { distinctUntilChanged, forkJoin, map, Subscription } from 'rxjs';
import { normalizeApiError } from '../../core/api/api-error.adapter';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { createLocalOpaqueId } from '../../core/security/client-id';
import { AQ_FEEDBACK_WORKSPACES_PAGE_SIZE, AqApi, AqEventScope, AqFeedbackWorkspaceRef, Page, aqSegment } from './aq-api';
import { AqQuestionSummaryCard, QuestionSummary } from './aq-summary-card';

type Presentation = AqFeedbackWorkspaceRef['presentation'];
interface PublicationVersion { versionRef: string; publishedAtUtc: string }
interface PublicationVersions { items: PublicationVersion[]; hasMore: boolean }
interface Summary { responses: number; questions: QuestionSummary[]; publicationVersions?: PublicationVersions }
interface CapacityScope { unreconciledCount: number; exhaustedCount: number }
type ReceptionState = 'open' | 'deactivated' | 'manualStop' | 'windowExpired' | 'notStarted' | 'unconfigured';
interface EventReception {
  state: ReceptionState;
  startsAtUtc: string | null;
  endsAtUtc: string | null;
  remainingSeconds: number | null;
  timeZoneId: string | null;
}
interface EventCapacity {
  reception?: EventReception;
  cumulativeAcceptedCount: string | null;
  capacityTotalsAgree: boolean | null;
  campaigns: CapacityScope;
  targets: CapacityScope;
  openModerationReports?: string;
  assignments?: { presentations: number; withoutPresenter: number; withoutReviewer: number; pendingRoster: number };
  feedback?: { responses: string; respondingPresentations: string; partial: boolean };
}

function isTransientReadFailure(error: unknown): boolean {
  const status = normalizeApiError(error).httpStatus ?? 0;
  return status === 0 || status === 408 || status === 429 || status >= 500;
}

const copy = {
  en: {
    title: 'Event analytics', navigation: 'Event navigation', back: 'Event management', exports: 'Event exports', eventFeedback: 'Event feedback',
    operations: 'Event response capacity', loadingCapacity: 'Loading event response capacity…',
    capacityUnavailable: 'Event response capacity is unavailable.', capacityPending: 'The lifetime acceptance count is pending reconciliation.',
    capacityMismatch: 'Campaign and target acceptance counts disagree.',
    campaignHistoryPending: 'Campaigns with unreconciled history', targetHistoryPending: 'Targets with unreconciled history',
    accepted: 'Lifetime acceptances', exhaustedCampaigns: 'Campaigns at capacity', exhaustedTargets: 'Targets at capacity',
    selector: 'Presentation', choose: 'Select a presentation', more: 'Show more presentations',
    loading: 'Loading event analytics…', unavailable: 'Event analytics are unavailable.',
    moreUnavailable: 'More presentations could not be loaded. Use Show more presentations to try again.',
    reload: 'Reload analytics', empty: 'No feedback presentations were found for this event.',
    loadingSummary: 'Loading the presentation summary…', summaryUnavailable: 'The presentation summary is unavailable.', retrySummary: 'Retry presentation summary',
    eventResponses: 'Current Event responses', respondingPresentations: 'Presentations with responses',
    reception: 'Event reception window', opensAt: 'Opens', closesAt: 'Closes',
    remaining: 'Time remaining at last check', underMinute: 'Less than one minute', refreshReception: 'Refresh reception status',
    receptionStates: { open: 'Event window open', deactivated: 'Event reception inactive', manualStop: 'Event reception stopped',
      windowExpired: 'Event window ended', notStarted: 'Event window scheduled', unconfigured: 'Event reception is unconfigured' },
    openReports: 'Open reports in accessible results',
    assignments: 'Presentation assignments', presentationTotal: 'Event presentations',
    withoutPresenter: 'Without an active presenter', withoutReviewer: 'Without an active reviewer',
    pendingRoster: 'With a pending roster assignment',
    partialFeedback: 'Results access is stopped for part or all of this Event. These totals cover available results.',
    publicationVersion: 'Publication version', allVersions: 'All publication versions',
    olderVersions: 'Load older publications', olderVersionsError: 'Older publications could not be loaded.',
    responses: 'Responses', noQuestions: 'No question summaries are available.', feedback: 'Open presentation feedback',
  },
  ja: {
    title: 'イベント分析', navigation: 'イベントナビゲーション', back: 'イベント管理', exports: 'イベントのエクスポート', eventFeedback: 'イベントのフィードバック',
    operations: 'イベントの回答受付枠', loadingCapacity: 'イベントの回答受付枠を読み込んでいます…',
    capacityUnavailable: 'イベントの回答受付枠を取得できません。', capacityPending: '累計受付件数は照合が完了していません。',
    capacityMismatch: 'キャンペーンと受付対象の件数が一致しません。',
    campaignHistoryPending: '受付履歴が未照合のキャンペーン', targetHistoryPending: '受付履歴が未照合の受付対象',
    accepted: '累計受付件数', exhaustedCampaigns: '上限に達したキャンペーン', exhaustedTargets: '上限に達した受付対象',
    selector: '発表', choose: '発表を選択', more: '他の発表を表示',
    loading: 'イベント分析を読み込んでいます…', unavailable: 'イベント分析を取得できません。',
    moreUnavailable: '追加の発表を取得できませんでした。「他の発表を表示」で再試行してください。',
    reload: '分析を再読み込み', empty: 'このイベントに閲覧できるフィードバックはありません。',
    loadingSummary: '発表の集計を読み込んでいます…', summaryUnavailable: '発表の集計を取得できません。', retrySummary: '発表の集計を再読み込み',
    eventResponses: '現在のイベント回答数', respondingPresentations: '回答がある発表数',
    reception: 'イベントの回答受付期間', opensAt: '受付開始', closesAt: '受付終了',
    remaining: '確認時点の残り時間', underMinute: '1分未満', refreshReception: '受付状態を更新',
    receptionStates: { open: 'イベントの受付期間中', deactivated: 'イベントの受付が無効です', manualStop: 'イベントの受付停止中',
      windowExpired: 'イベントの受付期間終了', notStarted: 'イベントの受付開始前', unconfigured: 'イベントの受付期間は未設定です' },
    openReports: '閲覧可能な結果の未解決の通報',
    assignments: '発表の担当者割り当て', presentationTotal: 'イベントの発表数',
    withoutPresenter: '有効な発表者が未割り当て', withoutReviewer: '有効なレビュアーが未割り当て',
    pendingRoster: '名簿からの割り当てが保留中',
    partialFeedback: '一部またはすべての結果の閲覧が停止されています。表示中の件数は閲覧可能な結果を集計しています。',
    publicationVersion: '公開版', allVersions: 'すべての公開版',
    olderVersions: '以前の公開版を読み込む', olderVersionsError: '以前の公開版を読み込めませんでした。',
    responses: '回答数', noQuestions: '設問ごとの集計はありません。', feedback: '発表のフィードバックを開く',
  },
} as const;

@Component({
  selector: 'app-aq-event-analytics',
  imports: [RouterLink, AqQuestionSummaryCard],
  templateUrl: './aq-event-analytics.html',
  styleUrls: ['./aq-page.css', './aq-feedback-detail.css', './aq-event-analytics.css'],
})
export class AqEventAnalytics {
  private readonly api = inject(AqApi);
  private readonly destroy = inject(DestroyRef);
  private readonly i18n = inject(I18nService);
  private catalogueRequest?: Subscription;
  private summaryRequest?: Subscription;
  private olderVersionsRequest?: Subscription;
  private capacityRequest?: Subscription;
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  protected readonly localeTag = this.i18n.localeTag;
  protected readonly eventId = signal('');
  protected readonly event = signal<AqEventScope | null>(null);
  protected readonly presentations = signal<Presentation[]>([]);
  protected readonly cursor = signal<string | undefined>(undefined);
  protected readonly selected = signal<Presentation | null>(null);
  protected readonly summary = signal<Summary | null>(null);
  protected readonly publicationVersions = signal<PublicationVersions | null>(null);
  protected readonly olderVersionsState = signal<'idle' | 'loading' | 'error'>('idle');
  protected readonly versionRef = signal('');
  protected readonly selectedVersionIsListed = computed(() =>
    this.publicationVersions()?.items.some(version => version.versionRef === this.versionRef()) === true);
  protected readonly capacity = signal<EventCapacity | null>(null);
  protected readonly capacityState = signal<'idle' | 'loading' | 'ready' | 'unavailable'>('idle');
  protected readonly acceptedCount = computed(() => {
    const capacity = this.capacity();
    return capacity?.capacityTotalsAgree === true ? this.formatCount(capacity.cumulativeAcceptedCount) : null;
  });
  protected readonly catalogState = signal<'loading' | 'ready' | 'page-unavailable' | 'unavailable'>('loading');
  protected readonly summaryState = signal<'idle' | 'loading' | 'ready' | 'unavailable'>('idle');

  constructor() {
    const realtime = inject(RealtimeFacade);
    this.destroy.onDestroy(realtime.registerProtectedStateClearer(createLocalOpaqueId('event-analytics'), () => {
      this.clear();
      this.catalogState.set('unavailable');
    }));
    this.destroy.onDestroy(realtime.registerCatchUp(createLocalOpaqueId('event-analytics-refresh'), () => this.load()));
    inject(ActivatedRoute).paramMap.pipe(
      map(params => params.get('eventId') ?? ''), distinctUntilChanged(), takeUntilDestroyed(this.destroy),
    ).subscribe(id => {
      this.eventId.set(id);
      this.load();
    });
  }

  protected formatReceptionDate(timestamp: string, timeZone: string): string {
    return new Intl.DateTimeFormat(this.localeTag(), {
      year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
      timeZone, timeZoneName: 'short',
    }).format(Date.parse(timestamp));
  }

  protected formatRemaining(seconds: number): string {
    const minutes = Math.floor(seconds / 60);
    if (minutes < 1) return this.labels().underMinute;
    const parts = [];
    for (const [unit, value] of [
      ['day', Math.floor(minutes / 1440)], ['hour', Math.floor(minutes / 60) % 24], ['minute', minutes % 60],
    ] as const) {
      if (value) parts.push(new Intl.NumberFormat(this.localeTag(), { style: 'unit', unit }).format(value));
    }
    return new Intl.ListFormat(this.localeTag(), { type: 'unit' }).format(parts);
  }

  protected refreshReception(): void {
    if (this.event()) this.loadCapacity(this.eventId());
  }

  protected formatCount(count: string | null): string | null {
    return count && /^\d+$/.test(count) ? new Intl.NumberFormat(this.localeTag()).format(BigInt(count)) : null;
  }

  protected load(cursor?: string): void {
    if (cursor && this.catalogState() === 'loading') return;
    if (!cursor) this.clear();
    const id = this.eventId();
    if (!id) return;
    this.catalogState.set('loading');
    this.catalogueRequest = forkJoin({
      event: this.api.eventScope(id),
      page: this.api.read<Page<AqFeedbackWorkspaceRef>>('me/presentation-feedback',
        { pageSize: AQ_FEEDBACK_WORKSPACES_PAGE_SIZE, ...(cursor ? { cursor } : {}) }),
    }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: ({ event, page }) => {
        if (event.id !== id || !event.projectId) {
          this.fail();
          return;
        }
        const byId = new Map(this.presentations().map(row => [row.id, row]));
        for (const { presentation } of page.items) {
          if (presentation.eventId === id) byId.set(presentation.id, presentation);
        }

        this.event.set(event);
        this.presentations.set([...byId.values()]);
        this.cursor.set(page.nextCursor === cursor ? undefined : page.nextCursor);
        this.catalogState.set('ready');
        if (!cursor) this.loadCapacity(id);
      },
      error: error => {
        if (cursor && isTransientReadFailure(error)) {
          this.catalogState.set('page-unavailable');
          return;
        }
        this.fail();
      },
    });
  }

  protected select(id: string): void {
    const presentation = this.presentations().find(row => row.id === id);
    this.selected.set(presentation ?? null);
    this.publicationVersions.set(null);
    this.versionRef.set('');
    this.loadSummary();
  }

  protected selectVersion(versionRef: string): void {
    if (versionRef && !this.publicationVersions()?.items.some(version => version.versionRef === versionRef)) return;
    this.versionRef.set(versionRef);
    this.loadSummary();
  }

  protected publicationLabel(version: PublicationVersion): string {
    const published = new Intl.DateTimeFormat(this.localeTag(), { dateStyle: 'medium', timeStyle: 'short' })
      .format(Date.parse(version.publishedAtUtc));
    return published + ' · ' + version.versionRef;
  }

  protected loadOlderVersions(): void {
    const presentation = this.selected();
    const current = this.publicationVersions();
    const after = current?.items.at(-1)?.versionRef;
    if (!presentation || !current?.hasMore || !after || this.olderVersionsState() === 'loading') return;

    this.olderVersionsState.set('loading');
    this.olderVersionsRequest = this.api.read<Summary>('presentations/' + aqSegment(presentation.id) + '/feedback-summary', {
      includeVersions: 'true', versionsAfter: after, ...(this.versionRef() ? { versionRef: this.versionRef() } : {}),
    }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: summary => {
        const page = summary.publicationVersions;
        const seen = new Set(current.items.map(version => version.versionRef));
        const added = page?.items.filter(version => !seen.has(version.versionRef)) ?? [];
        this.publicationVersions.set({
          items: [...current.items, ...added],
          hasMore: added.length > 0 && page?.hasMore === true,
        });
        this.olderVersionsState.set('idle');
      },
      error: error => {
        if ([401, 403, 404].includes(normalizeApiError(error).httpStatus ?? 0)) {
          this.publicationVersions.set(null);
          this.summary.set(null);
          this.summaryState.set('unavailable');
          this.olderVersionsState.set('idle');
        } else {
          this.olderVersionsState.set('error');
        }
      },
    });
  }

  protected loadSummary(): void {
    this.olderVersionsRequest?.unsubscribe();
    this.olderVersionsState.set('idle');
    this.summaryRequest?.unsubscribe();
    this.summary.set(null);
    const presentation = this.selected();
    this.summaryState.set(presentation ? 'loading' : 'idle');
    if (!presentation) return;
    const versionRef = this.versionRef();
    this.summaryRequest = this.api.read<Summary>('presentations/' + aqSegment(presentation.id) + '/feedback-summary', {
      includeVersions: 'true', ...(versionRef ? { versionRef } : {}),
    })
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: summary => {
          if (!this.publicationVersions()) this.publicationVersions.set(summary.publicationVersions ?? null);
          this.summary.set(summary);
          this.summaryState.set('ready');
        },
        error: error => {
          if (!isTransientReadFailure(error)) this.publicationVersions.set(null);
          this.summaryState.set('unavailable');
        },
      });
  }

  private loadCapacity(eventId: string): void {
    this.capacityRequest?.unsubscribe();
    this.capacity.set(null);
    this.capacityState.set('loading');
    this.capacityRequest = this.api.read<EventCapacity>('events/' + aqSegment(eventId) + '/survey-capacity-health')
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: capacity => {
          this.capacity.set(capacity);
          this.capacityState.set('ready');
        },
        error: () => this.capacityState.set('unavailable'),
      });
  }

  private clear(): void {
    this.capacityRequest?.unsubscribe();
    this.capacity.set(null);
    this.capacityState.set('idle');
    this.catalogueRequest?.unsubscribe();
    this.event.set(null);
    this.presentations.set([]);
    this.cursor.set(undefined);
    this.select('');
  }

  private fail(): void {
    this.clear();
    this.catalogState.set('unavailable');
  }
}
