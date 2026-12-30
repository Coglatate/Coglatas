import { Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { normalizeApiError } from '../../core/api/api-error.adapter';
import { I18nService } from '../../core/i18n/i18n.service';
import { createLocalOpaqueId } from '../../core/security/client-id';
import { AnswerValue, AqApi, Page, aqSegment } from './aq-api';
import { AQ_FEEDBACK_DETAIL_COPY } from './aq-feedback-detail-copy';
import { AQ_FEEDBACK_INBOX_COPY } from './aq-feedback-inbox-copy';
import { AqQuestionSummaryCard, QuestionSummary } from './aq-summary-card';
import { AqWorkspaceSurveyExport } from './aq-workspace-survey-export';

interface Version { id: string; versionNo: number }
interface VersionQuestion { fieldKey: string; label: string; type: string }
interface Entry { id: string; submittedAt: string; versionId: string; versionNo: number; status: 'submitted' }
interface Answer { id: string; fieldKey: string; label?: string; visibility: string; value?: AnswerValue; choiceLabels?: (string | null)[] }
interface Detail extends Entry { answers: Answer[] }
interface Catalogue extends Page<Entry> { total: number; matchingTotal: number }
interface Summary {
  responses: number;
  questions: QuestionSummary[];
  canExportAggregate: boolean;
  trend: { dateUtc: string; responses: number }[];
}

const copy = {
  en: {
    responses: 'Responses', analytics: 'Analytics', version: 'Question version', all: 'All versions', select: 'Select a version',
    more: 'Load more versions', search: 'Search by response ID or visible text', from: 'Submitted from', through: 'Submitted through',
    order: 'Submission order', newest: 'Newest first', oldest: 'Oldest first', apply: 'Apply filters', clear: 'Clear filters',
    question: 'Answered question', allQuestions: 'Any question',
    exploreText: 'Explore written answers', summaryView: 'Show summary',
    identity: 'Response ID', time: 'Submitted at', status: 'Status', submitted: 'Submitted', detail: 'Response details', open: 'View response',
    close: 'Close details', previous: 'Previous', next: 'Next', loading: 'Loading…', retry: 'Try again',
    error: 'Results could not be loaded.', unavailable: 'Results are unavailable.', empty: 'No responses match these filters.',
    noData: 'No responses for this version.', noAnswers: 'This response has no visible answers.', missing: AQ_FEEDBACK_DETAIL_COPY.en.unavailableQuestionLabel,
    totals: (matching: string, total: string) => `${matching} of ${total} responses`,
    count: (total: string) => `${total} responses`, number: (n: number) => `Version ${n}`,
    trend: 'Daily responses (UTC)', trendScope: 'Showing up to the 90 most recent days with submissions.',
    export: 'CSV export', exportScope: 'The CSV includes all responses for the selected version.',
    exportDateScope: 'The CSV includes all responses for the selected version. The date filter applies only to the summary.',
    dateError: 'The end date must be on or after the start date.',
  },
  ja: {
    responses: '回答', analytics: '集計', version: '設問の版', all: 'すべての版', select: '版を選択',
    more: 'さらに版を表示', search: '回答 ID または表示可能なテキストで検索', from: '回答日（開始）', through: '回答日（終了）',
    order: '回答順', newest: '新しい順', oldest: '古い順', apply: '絞り込む', clear: '絞り込みを解除',
    question: '回答済みの設問', allQuestions: 'すべての設問',
    exploreText: '自由記述の回答を確認', summaryView: '集計を表示',
    identity: '回答 ID', time: '回答日時', status: '状態', submitted: '回答済み', detail: '回答の詳細', open: '回答を見る',
    close: '詳細を閉じる', previous: '前へ', next: '次へ', loading: '読み込み中…', retry: '再試行',
    error: '結果を読み込めませんでした。', unavailable: '結果を表示できません。', empty: '条件に一致する回答がありません。',
    noData: 'この版への回答はありません。', noAnswers: '表示できる回答項目がありません。', missing: AQ_FEEDBACK_DETAIL_COPY.ja.unavailableQuestionLabel,
    totals: (matching: string, total: string) => `全 ${total} 件中 ${matching} 件の回答`,
    count: (total: string) => `${total} 件の回答`, number: (n: number) => `第${n}版`,
    trend: '日別の回答数（UTC）', trendScope: '回答があった直近最大 90 日を表示しています。',
    export: 'CSV エクスポート', exportScope: 'CSV には選択した版のすべての回答が含まれます。',
    exportDateScope: 'CSV には選択した版のすべての回答が含まれます。日付の絞り込みは集計にのみ適用されます。',
    dateError: '終了日は開始日以降にしてください。',
  },
} as const;

@Component({
  selector: 'app-aq-workspace-results',
  imports: [AqQuestionSummaryCard, AqWorkspaceSurveyExport],
  templateUrl: './aq-workspace-results.html',
  styleUrls: ['./aq-page.css', './aq-workspace-results.css'],
})
export class AqWorkspaceResults {
  readonly formId = input.required<string>();
  readonly mode = input.required<'responses' | 'analytics'>();
  private readonly api = inject(AqApi);
  private readonly destroy = inject(DestroyRef);
  protected readonly i18n = inject(I18nService);
  protected readonly text = computed(() => copy[this.i18n.locale()]);
  protected readonly versions = signal<Version[]>([]);
  protected readonly versionCursor = signal<string | undefined>(undefined);
  protected readonly versionsBusy = signal(false);
  protected readonly versionError = signal(false);
  protected readonly selected = signal('');
  protected readonly questions = signal<VersionQuestion[]>([]);
  protected readonly questionKey = signal('');
  protected readonly textQuestions = computed(() => this.questions().filter(question => question.type === 'text'));
  protected readonly exploredQuestion = signal<VersionQuestion | null>(null);
  protected readonly browsing = computed(() => this.mode() === 'responses' || this.exploredQuestion() !== null);
  protected readonly questionsFailed = signal(false);
  protected readonly catalogue = signal<Catalogue | null>(null);
  protected readonly summary = signal<Summary | null>(null);
  protected readonly trendPeak = computed(() => Math.max(1, ...(this.summary()?.trend ?? []).map(day => day.responses)));
  protected readonly detail = signal<Detail | null>(null);
  protected readonly detailId = signal('');
  protected readonly busy = signal(false);
  protected readonly detailBusy = signal(false);
  protected readonly error = signal<'error' | 'unavailable' | null>(null);
  protected readonly detailError = signal(false);
  protected readonly dateError = signal(false);
  protected readonly dateErrorId = createLocalOpaqueId('aq-results-date-error');
  protected readonly dateOptions = { dateStyle: 'medium', timeStyle: 'short' } as const;
  protected readonly detailIndex = computed(() => this.catalogue()?.items.findIndex(row => row.id === this.detailId()) ?? -1);
  protected readonly visibleAnswers = computed(() => {
    const question = this.exploredQuestion();
    return this.detail()?.answers.filter(answer => answer.visibility === 'visible' &&
      (!question || answer.fieldKey === question.fieldKey)) ?? [];
  });
  protected readonly pageIndex = signal(0);
  private cursors: (string | undefined)[] = [undefined];
  private readonly filters = signal<Record<string, string>>({});
  protected readonly hasDateFilter = computed(() => {
    const filters = this.filters();
    return !!(filters['submittedFrom'] || filters['submittedBefore']);
  });
  private pageGeneration = 0;
  private readonly injector = inject(Injector);
  private readonly detailHeading = viewChild<ElementRef<HTMLElement>>('detailHeading');
  private detailTrigger?: HTMLButtonElement;
  private detailGeneration = 0;
  private versionsGeneration = 0;
  private questionsGeneration = 0;

  constructor() {
    effect(() => {
      this.formId();
      this.mode();
      untracked(() => {
        this.selected.set('');
        this.questions.set([]);
        this.questionKey.set('');
        this.exploredQuestion.set(null);
        this.questionsFailed.set(false);
        this.questionsGeneration++;
        this.filters.set({});
        this.loadFirstPage();
        this.loadVersions();
      });
    });
  }

  private root(): string {
    return 'forms/' + aqSegment(this.formId());
  }

  protected loadVersions(cursor?: string): void {
    if (cursor && this.versionsBusy()) return;
    const formId = this.formId();
    const generation = ++this.versionsGeneration;
    const recoveringVersions = this.versionError() && this.error() === 'unavailable';
    if (!cursor) {
      this.versions.set([]);
      this.versionCursor.set(undefined);
    }
    this.versionsBusy.set(true);
    this.versionError.set(false);
    this.api.read<Page<Version>>(this.root() + '/versions', cursor ? { cursor } : {})
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: page => {
          if (generation !== this.versionsGeneration || formId !== this.formId()) return;
          this.versions.update(items => {
            const byId = new Map(cursor ? items.map(item => [item.id, item]) : []);
            for (const version of page.items) byId.set(version.id, version);
            return [...byId.values()];
          });
          this.versionCursor.set(page.nextCursor === cursor ? undefined : page.nextCursor);
          this.versionsBusy.set(false);
          if (!cursor && this.mode() === 'analytics' && page.items[0]) {
            this.chooseVersion(page.items[0].id);
          } else if (recoveringVersions) {
            this.loadFirstPage();
          }
        },
        error: error => {
          if (generation !== this.versionsGeneration || formId !== this.formId()) return;
          this.versionsBusy.set(false);
          const { httpStatus } = normalizeApiError(error);
          if (httpStatus === 401 || httpStatus === 403 || httpStatus === 404) {
            this.pageGeneration++;
            this.questionsGeneration++;
            this.versions.set([]);
            this.versionCursor.set(undefined);
            this.selected.set('');
            this.questions.set([]);
            this.questionKey.set('');
            this.exploredQuestion.set(null);
            this.catalogue.set(null);
            this.summary.set(null);
            this.closeDetail();
            this.busy.set(false);
            this.error.set('unavailable');
          }
          this.versionError.set(true);
        },
      });
  }

  protected chooseVersion(versionId: string): void {
    this.selected.set(versionId);
    this.questionKey.set('');
    this.exploredQuestion.set(null);
    this.filters.update(({ questionKey: _questionKey, ...filters }) => filters);
    this.loadQuestions();
    this.loadFirstPage();
  }

  protected explore(fieldKey: string): void {
    this.exploredQuestion.set(this.textQuestions().find(question => question.fieldKey === fieldKey) ?? null);
    this.loadFirstPage();
  }

  protected loadQuestions(): void {
    const generation = ++this.questionsGeneration;
    const formId = this.formId();
    const versionId = this.selected();
    const current = () => generation === this.questionsGeneration && formId === this.formId() && versionId === this.selected();
    this.questions.set([]);
    this.questionsFailed.set(false);
    if (!versionId) return;
    this.api.read<{ fields: VersionQuestion[] }>(this.root() + '/versions/' + aqSegment(versionId))
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: result => { if (current()) this.questions.set(result.fields ?? []); },
        error: () => { if (current()) this.questionsFailed.set(true); },
      });
  }

  protected apply(event: Event, search: string, from: string, through: string, order: string): void {
    event.preventDefault();
    this.dateError.set(!!from && !!through && through < from);
    if (this.dateError()) return;
    const start = from ? new Date(from + 'T00:00:00') : null;
    const end = through ? new Date(through + 'T00:00:00') : null;
    if ((start && !Number.isFinite(start.getTime())) || (end && !Number.isFinite(end.getTime()))) {
      this.dateError.set(true);
      return;
    }
    if (end) end.setDate(end.getDate() + 1);
    this.filters.set({
      ...(this.mode() === 'responses' ? { order } : {}),
      ...(search.trim() ? { search: search.trim() } : {}),
      ...(this.questionKey() ? { questionKey: this.questionKey() } : {}),
      ...(start ? { submittedFrom: start.toISOString() } : {}),
      ...(end ? { submittedBefore: end.toISOString() } : {}),
    });
    this.loadFirstPage();
  }

  protected clear(): void {
    this.filters.set({});
    this.dateError.set(false);
    this.exploredQuestion.set(null);
    if (this.mode() === 'responses') {
      this.selected.set('');
      this.questionKey.set('');
      this.loadQuestions();
    }
    this.loadFirstPage();
  }

  private loadFirstPage(): void {
    this.cursors = [undefined];
    this.loadPage(0);
  }

  protected nextPage(cursor: string): void {
    const index = this.pageIndex() + 1;
    this.cursors[index] = cursor;
    this.loadPage(index);
  }

  protected loadPage(index: number): void {
    const formId = this.formId();
    const mode = this.mode();
    const generation = ++this.pageGeneration;
    const cursor = this.cursors[index];
    const versionId = this.selected();
    const question = this.exploredQuestion();
    const path = this.root() + '/workspace-publication/';
    const current = () => generation === this.pageGeneration && formId === this.formId() && mode === this.mode();
    this.pageIndex.set(index);
    this.error.set(null);
    this.catalogue.set(null);
    this.summary.set(null);
    this.closeDetail();
    this.busy.set(mode === 'responses' || !!versionId);
    const fail = (error: unknown) => {
      if (!current()) return;
      const { httpStatus } = normalizeApiError(error);
      this.error.set(httpStatus === 401 || httpStatus === 403 || httpStatus === 404 ? 'unavailable' : 'error');
      this.busy.set(false);
    };
    if (this.browsing()) {
      this.api.read<Catalogue>(path + 'response-catalogue', {
        ...this.filters(), pageSize: '25', ...(versionId ? { versionId } : {}), ...(cursor ? { cursor } : {}),
        ...(question ? { questionKey: question.fieldKey } : {}),
      }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: result => {
          if (!current()) return;
          this.catalogue.set(result);
          this.busy.set(false);
        },
        error: fail,
      });
    } else if (versionId) {
      this.api.read<Summary>(path + 'summary', { versionId, ...this.filters() }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: result => {
          if (!current()) return;
          this.summary.set(result);
          this.busy.set(false);
        },
        error: fail,
      });
    }
  }

  protected closeDetail(restoreFocus = false): void {
    this.detailGeneration++;
    const trigger = this.detailTrigger;
    this.detailTrigger = undefined;
    if (restoreFocus && trigger?.isConnected) trigger.focus();
    this.detail.set(null);
    this.detailId.set('');
    this.detailBusy.set(false);
    this.detailError.set(false);
  }

  protected retryDetail(): void {
    const entry = this.catalogue()?.items[this.detailIndex()];
    if (!entry || this.detailBusy() || !this.detailError()) return;
    this.detailHeading()?.nativeElement.focus();
    this.openDetail(entry);
  }

  protected openDetail(entry: Entry, trigger?: HTMLButtonElement): void {
    const formId = this.formId();
    const generation = ++this.detailGeneration;
    const current = () => generation === this.detailGeneration && formId === this.formId() && this.browsing();
    this.detailId.set(entry.id);
    if (trigger) {
      this.detailTrigger = trigger;
      afterNextRender({ write: () => {
        if (current() && trigger.ownerDocument.activeElement === trigger) {
          this.detailHeading()?.nativeElement.focus();
        }
      } }, { injector: this.injector });
    }
    this.detail.set(null);
    this.detailError.set(false);
    this.detailBusy.set(true);
    this.api.read<Detail>(this.root() + '/workspace-publication/responses/' + aqSegment(entry.id))
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: detail => {
          if (!current()) return;
          this.detail.set(detail);
          this.detailBusy.set(false);
        },
        error: error => {
          if (!current()) return;
          const { httpStatus } = normalizeApiError(error);
          if (httpStatus === 401 || httpStatus === 403) {
            this.catalogue.set(null);
            this.closeDetail();
            this.error.set('unavailable');
            return;
          }
          this.detailBusy.set(false);
          this.detailError.set(true);
        },
      });
  }

  protected display(answer: Answer): string {
    const labels = AQ_FEEDBACK_INBOX_COPY[this.i18n.locale()];
    if (answer.choiceLabels) return answer.choiceLabels.map(label => label || labels.unavailableChoiceLabel).join(labels.choiceSeparator);
    if (Array.isArray(answer.value)) return labels.unavailableChoiceLabel;
    if (typeof answer.value === 'boolean') return answer.value ? labels.yes : labels.no;
    return String(answer.value ?? '');
  }
}
