import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { distinctUntilChanged, forkJoin, map, Subscription } from 'rxjs';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { createLocalOpaqueId } from '../../core/security/client-id';
import { AQ_FEEDBACK_WORKSPACES_PAGE_SIZE, AqApi, AqEventScope, AqFeedbackWorkspaceRef, Page, aqSegment } from './aq-api';
import { AqQuestionSummaryCard, QuestionSummary } from './aq-summary-card';

type Presentation = AqFeedbackWorkspaceRef['presentation'];
interface Summary { responses: number; questions: QuestionSummary[] }

const copy = {
  en: {
    title: 'Event analytics', back: 'Event management', exports: 'Event exports', eventFeedback: 'Event feedback',
    selector: 'Presentation', choose: 'Select a presentation', more: 'Show more presentations',
    loading: 'Loading event analytics…', unavailable: 'Event analytics are unavailable.',
    reload: 'Reload analytics', empty: 'No feedback presentations were found for this event.',
    loadingSummary: 'Loading the presentation summary…', summaryUnavailable: 'The presentation summary is unavailable.', retrySummary: 'Retry presentation summary',
    responses: 'Responses', noQuestions: 'No question summaries are available.', feedback: 'Open presentation feedback',
  },
  ja: {
    title: 'イベント分析', back: 'イベント管理', exports: 'イベントのエクスポート', eventFeedback: 'イベントのフィードバック',
    selector: '発表', choose: '発表を選択', more: '他の発表を表示',
    loading: 'イベント分析を読み込んでいます…', unavailable: 'イベント分析を取得できません。',
    reload: '分析を再読み込み', empty: 'このイベントに閲覧できるフィードバックはありません。',
    loadingSummary: '発表の集計を読み込んでいます…', summaryUnavailable: '発表の集計を取得できません。', retrySummary: '発表の集計を再読み込み',
    responses: '回答数', noQuestions: '設問ごとの集計はありません。', feedback: '発表のフィードバックを開く',
  },
} as const;

@Component({
  selector: 'app-aq-event-analytics',
  imports: [RouterLink, AqQuestionSummaryCard],
  templateUrl: './aq-event-analytics.html',
  styleUrls: ['./aq-page.css', './aq-feedback-detail.css'],
  styles: `
    .aq-analytics-results { margin-block-start: 1rem; }
    .aq-analytics-results > h2 { margin-block-start: 0; overflow-wrap: anywhere; }
  `,
})
export class AqEventAnalytics {
  private readonly api = inject(AqApi);
  private readonly destroy = inject(DestroyRef);
  private readonly i18n = inject(I18nService);
  private catalogueRequest?: Subscription;
  private summaryRequest?: Subscription;
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  protected readonly localeTag = this.i18n.localeTag;
  protected readonly eventId = signal('');
  protected readonly event = signal<AqEventScope | null>(null);
  protected readonly presentations = signal<Presentation[]>([]);
  protected readonly cursor = signal<string | undefined>(undefined);
  protected readonly selected = signal<Presentation | null>(null);
  protected readonly summary = signal<Summary | null>(null);
  protected readonly catalogState = signal<'loading' | 'ready' | 'unavailable'>('loading');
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
      },
      error: () => this.fail(),
    });
  }

  protected select(id: string): void {
    this.summaryRequest?.unsubscribe();
    this.summary.set(null);
    const presentation = this.presentations().find(row => row.id === id);
    this.selected.set(presentation ?? null);
    this.summaryState.set(presentation ? 'loading' : 'idle');
    if (!presentation) return;
    this.summaryRequest = this.api.read<Summary>('presentations/' + aqSegment(presentation.id) + '/feedback-summary')
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: summary => {
          this.summary.set(summary);
          this.summaryState.set('ready');
        },
        error: () => this.summaryState.set('unavailable'),
      });
  }

  private clear(): void {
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
