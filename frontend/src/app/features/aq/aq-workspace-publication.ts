import { Component, DestroyRef, computed, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { forkJoin, Observable, of, throwIfEmpty } from 'rxjs';
import { normalizeApiError } from '../../core/api/api-error.adapter';
import { I18nService } from '../../core/i18n/i18n.service';
import { AnswerValue, AqApi, Page, aqSegment } from './aq-api';
import { AqQrShare } from './aq-qr-share';
import { AQ_FEEDBACK_DETAIL_COPY } from './aq-feedback-detail-copy';
import { AQ_FEEDBACK_INBOX_COPY } from './aq-feedback-inbox-copy';
import { AqQuestionSummaryCard, QuestionSummary } from './aq-summary-card';
import { AqWorkspacePublicationHistory } from './aq-workspace-publication-history';
import { AqWorkspaceSurveyExport } from './aq-workspace-survey-export';

interface Publication {
  formVersionId?: string | null;
  versionNo: number;
  receptionOpen: boolean;
  hasActivePublicCode: boolean;
}
interface QuestionVersion { id: string; versionNo: number }
interface QuestionVersionDetail extends QuestionVersion {
  fields: { fieldKey: string; label: string; required: boolean; options?: { optionKey: string; label: string }[] | null }[];
}
interface RotatedCode { versionNo: number; state: string }
interface ResponseAnswer { id: string; label?: string; visibility: 'visible' | 'hidden'; value?: AnswerValue; choiceLabels?: (string | null)[] }
interface SurveyResponse { id: string; submittedAt: string; answers: ResponseAnswer[] }
interface SurveySummary { responses: number; questions: QuestionSummary[]; canExportAggregate: boolean }

const copy = {
  en: {
    heading: 'Public Survey', draft: 'No question version is active.',
    awaitingLink: 'Issue a response link to make the active version reachable.',
    open: 'The response link is active and reception is open.',
    closed: 'The response link is active and reception is closed.',
    version: 'Saved question versions', number: (n: number) => `Version ${n}`,
    activeNumber: (n: number) => `Version ${n} (active)`, required: 'Required',
    select: 'Select a version', more: 'Load more versions', publish: 'Review selected version',
    noVersions: 'Publish an immutable question version from the editor before activating a survey.',
    review: 'Activate this question version, then issue a response link to share the survey.',
    reviewReplacement: 'The current response link will lead to this version. Existing responses retain their original question versions.',
    confirm: 'Confirm publication', cancel: 'Cancel',
    issue: 'Issue response link', rotate: 'Replace response link',
    reviewIssue: 'Create a public URL and QR code for this survey.',
    reviewRotation: 'Replacing the link invalidates the existing URL and any QR codes already distributed.',
    confirmIssue: 'Confirm link issuance', confirmRotate: 'Confirm link replacement', view: 'Show response link and QR code',
    close: 'Close reception', reopen: 'Reopen reception', confirmReception: 'Confirm reception change',
    reviewClose: 'Respondents will no longer be able to submit answers through the current link.',
    reviewReopen: 'The current link will accept new responses.',
    results: 'Show responses and summary', responseCount: (n: number) => `Responses ${n}`, moreResponses: 'Load more responses',
    analytics: 'Question analytics', individual: 'Individual responses', exports: 'Export responses',
    emptyResponses: 'No responses for this version.', resultsFailed: 'The responses could not be loaded.',
    loading: 'Loading public Survey…', retry: 'Reload publication',
    failed: 'The publication could not be confirmed. Reload its current state before trying again.',
  },
  ja: {
    heading: '公開アンケート', draft: '公開に使用する設問の版がありません。',
    awaitingLink: '回答者がアクセスできるように、回答リンクを発行してください。',
    open: '回答リンクは有効で、回答を受け付けています。',
    closed: '回答リンクは有効です。回答の受付を終了しました。',
    version: '保存済みの設問の版', number: (n: number) => `第${n}版`,
    activeNumber: (n: number) => `第${n}版（公開中）`, required: '必須',
    select: '版を選択', more: 'さらに版を表示', publish: '選択した版を確認',
    noVersions: '公開する前に、編集画面で設問の版を確定してください。',
    review: 'この設問の版を公開し、共有するための回答リンクを発行してください。',
    reviewReplacement: '現在の回答リンクでこの版が表示されます。既存の回答には回答時の設問の版が保持されます。',
    confirm: '公開を確定', cancel: 'キャンセル',
    issue: '回答リンクを発行', rotate: '回答リンクを更新',
    reviewIssue: 'このアンケートの公開URLとQRコードを発行します。',
    reviewRotation: 'リンクを更新すると、配布済みのURLとQRコードは無効になります。',
    confirmIssue: 'リンクの発行を確定', confirmRotate: 'リンクの更新を確定', view: '回答リンクとQRコードを表示',
    close: '回答受付を終了', reopen: '回答受付を再開', confirmReception: '受付状態の変更を確定',
    reviewClose: '現在のリンクから新しい回答を送信できなくなります。',
    reviewReopen: '現在のリンクから新しい回答を送信できるようになります。',
    results: '回答・集計を表示', responseCount: (n: number) => `回答数 ${n}`, moreResponses: 'さらに回答を表示',
    analytics: '設問ごとの集計', individual: '個別の回答', exports: '回答のエクスポート',
    emptyResponses: 'この版への回答はありません。', resultsFailed: '回答を読み込めませんでした。',
    loading: '公開状態を読み込み中…', retry: '公開状態を再読み込み',
    failed: '公開状態を確認できませんでした。最新の状態を取得してから操作してください。',
  },
} as const;

@Component({
  selector: 'app-aq-workspace-publication',
  imports: [AqQrShare, AqQuestionSummaryCard, AqWorkspaceSurveyExport, AqWorkspacePublicationHistory],
  styleUrls: ['./aq-page.css', './aq-workspace-publication.css'],
  template: `
    <section class="aq-page aq-panel aq-workspace-publication" [attr.aria-label]="labels().heading">
      <h3>{{ labels().heading }}</h3>
      @if (busy()) { <p role="status">{{ labels().loading }}</p> }
      @if (failed()) {
        <p role="alert">{{ labels().failed }}</p>
        <button type="button" [disabled]="busy()" (click)="load()">{{ labels().retry }}</button>
      }
      @if (publication(); as current) {
        <p class="aq-reception-state" role="status">
          {{ !current.formVersionId ? labels().draft : !current.hasActivePublicCode ? labels().awaitingLink
            : current.receptionOpen ? labels().open : labels().closed }}
        </p>
        @if (!versions().length) { <p>{{ labels().noVersions }}</p> }
        <label>{{ labels().version }}
          <select [value]="selected()" [disabled]="busy() || failed()"
            (change)="chooseVersion($any($event.target).value)">
            <option value="">{{ labels().select }}</option>
            @for (version of versions(); track version.id) {
              <option [value]="version.id" [selected]="version.id === selected()">
                {{ version.id === current.formVersionId ? labels().activeNumber(version.versionNo) : labels().number(version.versionNo) }}
              </option>
            }
          </select>
        </label>
        <div class="aq-publication-actions">
          @if (nextCursor()) {
            <button type="button" [disabled]="busy() || failed()" (click)="loadMore()">{{ labels().more }}</button>
          }
          <button type="button" [disabled]="busy() || failed() || !selected()"
            (click)="reviewVersion()">{{ labels().publish }}</button>
          @if (current.formVersionId) {
            <button type="button" [disabled]="busy() || failed()" (click)="beginReview('entry')">
              {{ current.hasActivePublicCode ? labels().rotate : labels().issue }}
            </button>
            <button type="button" [disabled]="resultsBusy() || !selected()" (click)="loadResults()">{{ labels().results }}</button>
            @if (current.hasActivePublicCode) {
              <button type="button" [disabled]="busy() || failed()" (click)="showShare.set(!showShare())"
                [attr.aria-expanded]="showShare()">{{ labels().view }}</button>
              <button type="button" [disabled]="busy() || failed()" (click)="beginReview('reception')">
                {{ current.receptionOpen ? labels().close : labels().reopen }}
              </button>
            }
          }
        </div>
        @if (review(); as action) {
          <div class="aq-publication-review">
            @if (action === 'publish' && reviewedVersion(); as version) {
              <h4>{{ version.id === current.formVersionId ? labels().activeNumber(version.versionNo) : labels().number(version.versionNo) }}</h4>
              <ol>
                @for (field of version.fields; track field.fieldKey) {
                  <li>
                    {{ field.label }} @if (field.required) { <small>({{ labels().required }})</small> }
                    @if (field.options?.length) {
                      <ul>@for (option of field.options; track option.optionKey) { <li>{{ option.label }}</li> }</ul>
                    }
                  </li>
                }
              </ol>
              @if (version.id !== current.formVersionId) {
                <p>{{ current.hasActivePublicCode ? labels().reviewReplacement : labels().review }}</p>
                <button type="button" [disabled]="busy() || failed()" (click)="confirm(action, current)">{{ labels().confirm }}</button>
              }
            } @else if (action === 'entry') {
              <p>{{ current.hasActivePublicCode ? labels().reviewRotation : labels().reviewIssue }}</p>
              <button type="button" [disabled]="busy() || failed()" (click)="confirm(action, current)">
                {{ current.hasActivePublicCode ? labels().confirmRotate : labels().confirmIssue }}
              </button>
            } @else if (action === 'reception') {
              <p>{{ current.receptionOpen ? labels().reviewClose : labels().reviewReopen }}</p>
              <button type="button" [disabled]="busy() || failed()" (click)="confirm(action, current)">{{ labels().confirmReception }}</button>
            }
            <button type="button" [disabled]="busy()" (click)="review.set(null)">{{ labels().cancel }}</button>
          </div>
        }
        @if (showShare() && current.hasActivePublicCode && !failed()) {
          <app-aq-qr-share [workspaceSurveyId]="formId()" [programRevision]="current.versionNo" [suspended]="busy()" />
        }
        @if (!failed()) {
          <app-aq-workspace-publication-history [formId]="formId()" [revision]="current.versionNo" [versions]="versions()" />
        }
        @if (resultsBusy()) { <p role="status">{{ labels().loading }}</p> }
        @if (resultsFailed()) { <p role="alert">{{ labels().resultsFailed }}</p> }
        @if (summary(); as aggregate) {
          <section class="aq-workspace-results" aria-labelledby="aq-workspace-analytics">
            <h4 id="aq-workspace-analytics">{{ labels().analytics }}</h4>
            <p class="aq-response-total" role="status">{{ labels().responseCount(aggregate.responses) }}</p>
            <div class="aq-workspace-charts">
              @for (question of aggregate.questions; track question.fieldKey) {
                <app-aq-question-summary-card [question]="question" />
              }
            </div>
          </section>
          <section class="aq-workspace-results" aria-labelledby="aq-workspace-responses">
            <h4 id="aq-workspace-responses">{{ labels().individual }}</h4>
            <ul class="aq-list aq-workspace-response-list">
              @for (response of responses(); track response.id) {
                <li>
                  <time [attr.datetime]="response.submittedAt">{{ i18n.formatDateTime(response.submittedAt, dateOptions) }}</time>
                  <dl>
                    @for (answer of response.answers; track answer.id) {
                      @if (answer.visibility === 'visible') {
                        <dt>{{ answer.label || questionLabelUnavailable() }}</dt>
                        <dd>{{ answerText(answer) }}</dd>
                      }
                    }
                  </dl>
                </li>
              } @empty { <li>{{ labels().emptyResponses }}</li> }
            </ul>
            @if (resultsCursor()) {
              <button type="button" [disabled]="resultsBusy()" (click)="loadResults(resultsCursor())">{{ labels().moreResponses }}</button>
            }
          </section>
          @if (aggregate.canExportAggregate) {
            <section class="aq-workspace-results" aria-labelledby="aq-workspace-export">
              <h4 id="aq-workspace-export">{{ labels().exports }}</h4>
              <app-aq-workspace-survey-export [formId]="formId()" [versionId]="selected()" />
            </section>
          }
        }
      }
    </section>
  `,
})
export class AqWorkspacePublication {
  readonly formId = input.required<string>();
  private readonly api = inject(AqApi);
  private readonly destroy = inject(DestroyRef);
  protected readonly i18n = inject(I18nService);
  protected readonly dateOptions = { dateStyle: 'medium', timeStyle: 'short' } as const;
  protected readonly questionLabelUnavailable = computed(() => AQ_FEEDBACK_DETAIL_COPY[this.i18n.locale()].unavailableQuestionLabel);
  protected readonly feedbackCopy = computed(() => AQ_FEEDBACK_INBOX_COPY[this.i18n.locale()]);
  private readonly formPath = computed(() => 'forms/' + aqSegment(this.formId()));
  private readonly path = computed(() => this.formPath() + '/workspace-publication');
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  protected readonly publication = signal<Publication | null>(null);
  protected readonly versions = signal<QuestionVersion[]>([]);
  protected readonly selected = signal('');
  protected readonly nextCursor = signal<string | null>(null);
  protected readonly review = signal<'publish' | 'entry' | 'reception' | null>(null);
  protected readonly reviewedVersion = signal<QuestionVersionDetail | null>(null);
  protected readonly showShare = signal(false);
  protected readonly busy = signal(false);
  protected readonly failed = signal(false);
  protected readonly summary = signal<SurveySummary | null>(null);
  protected readonly responses = signal<SurveyResponse[]>([]);
  protected readonly resultsCursor = signal<string | null>(null);
  protected readonly resultsBusy = signal(false);
  protected readonly resultsFailed = signal(false);
  private resultsGeneration = 0;

  ngOnInit(): void { this.load(); }

  protected load(): void {
    this.publication.set(null);
    this.showShare.set(false);
    this.review.set(null);
    this.resetResults();
    this.run(forkJoin({
      publication: this.api.read<Publication>(this.path()),
      versions: this.api.read<Page<QuestionVersion>>(this.formPath() + '/versions'),
    }), value => {
      this.publication.set(value.publication);
      this.versions.set(value.versions.items);
      this.nextCursor.set(value.versions.nextCursor ?? null);
      this.selected.set(value.publication.formVersionId ?? '');
    });
  }

  protected chooseVersion(versionId: string): void {
    this.selected.set(versionId);
    this.review.set(null);
    this.resetResults();
  }

  protected reviewVersion(): void {
    const versionId = this.selected();
    if (!versionId || !this.versions().some(version => version.id === versionId)) return;
    this.beginReview(null);
    this.run(this.api.read<QuestionVersionDetail>(this.formPath() + '/versions/' + aqSegment(versionId)), version => {
      if (version.id !== versionId || this.selected() !== versionId) return;
      this.reviewedVersion.set(version);
      this.review.set('publish');
    });
  }

  protected beginReview(action: 'entry' | 'reception' | null): void {
    this.reviewedVersion.set(null);
    this.review.set(action);
  }

  protected loadResults(cursor: string | null = null): void {
    const versionId = this.selected();
    if (!versionId || this.resultsBusy()) return;
    const generation = ++this.resultsGeneration;
    this.resultsBusy.set(true);
    this.resultsFailed.set(false);
    const rows = this.api.read<Page<SurveyResponse>>(this.path() + '/responses', { versionId, ...(cursor ? { cursor } : {}) });
    const summary = this.summary();
    const request = forkJoin({
      rows,
      summary: cursor && summary ? of(summary) : this.api.read<SurveySummary>(this.path() + '/summary', { versionId }),
    });
    request.pipe(throwIfEmpty(), takeUntilDestroyed(this.destroy)).subscribe({
      next: result => {
        if (generation !== this.resultsGeneration) return;
        this.responses.update(items => cursor ? [...items, ...result.rows.items] : result.rows.items);
        this.summary.set(result.summary);
        this.resultsCursor.set(result.rows.nextCursor ?? null);
        this.resultsBusy.set(false);
      },
      error: () => {
        if (generation !== this.resultsGeneration) return;
        this.resetResults();
        this.resultsFailed.set(true);
      },
    });
  }

  protected answerText(answer: ResponseAnswer): string {
    const copy = this.feedbackCopy();
    if (answer.choiceLabels) {
      return answer.choiceLabels.map(label => label || copy.unavailableChoiceLabel).join(copy.choiceSeparator);
    }
    if (Array.isArray(answer.value)) return copy.unavailableChoiceLabel;
    if (typeof answer.value === 'boolean') return answer.value ? copy.yes : copy.no;
    return String(answer.value ?? '');
  }

  private resetResults(): void {
    this.resultsGeneration++;
    this.summary.set(null);
    this.responses.set([]);
    this.resultsCursor.set(null);
    this.resultsBusy.set(false);
    this.resultsFailed.set(false);
  }

  protected loadMore(): void {
    const cursor = this.nextCursor();
    if (!cursor) return;
    this.run(this.api.read<Page<QuestionVersion>>(this.formPath() + '/versions', { cursor }), page => {
      this.versions.update(existing => [...existing, ...page.items]);
      this.nextCursor.set(page.nextCursor ?? null);
    });
  }

  protected confirm(action: 'publish' | 'entry' | 'reception', current: Publication): void {
    if (this.failed() || this.busy() || this.review() !== action || this.publication() !== current) return;
    this.review.set(null);
    const expectedVersionNo = current.versionNo;
    if (action === 'publish') {
      const formVersionId = this.selected();
      if (this.reviewedVersion()?.id !== formVersionId || formVersionId === current.formVersionId) return;
      this.run(this.api.command<Publication>('PUT', this.path(), { formVersionId, expectedVersionNo }), this.setCurrent);
    } else if (action === 'reception') {
      this.run(this.api.command<Publication>('PATCH', this.path() + '/reception', {
        expectedVersionNo, receptionOpen: !current.receptionOpen,
      }), this.setCurrent);
    } else {
      this.run(this.api.command<RotatedCode>('POST', this.path() + '/public-code/rotate', { expectedVersionNo }), value => {
        this.setCurrent({ ...current, versionNo: value.versionNo, hasActivePublicCode: value.state === 'active' });
        this.showShare.set(true);
      });
    }
  }

  private readonly setCurrent = (value: Publication) => {
    this.publication.set(value);
    const selected = value.formVersionId ?? '';
    if (selected !== this.selected()) this.resetResults();
    this.selected.set(selected);
  };

  private run<T>(operation: Observable<T>, accept: (value: T) => void): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.failed.set(false);
    operation.pipe(throwIfEmpty(), takeUntilDestroyed(this.destroy)).subscribe({
      next: value => { this.busy.set(false); accept(value); },
      error: error => {
        this.busy.set(false);
        this.failed.set(true);
        const { httpStatus } = normalizeApiError(error);
        if (httpStatus && [401, 403, 404].includes(httpStatus)) this.publication.set(null);
      },
    });
  }
}
