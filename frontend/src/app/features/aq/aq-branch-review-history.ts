import { Component, DestroyRef, computed, inject, input, output, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { forkJoin, map } from 'rxjs';
import { normalizeApiError } from '../../core/api/api-error.adapter';
import { I18nService } from '../../core/i18n/i18n.service';
import { AnswerValue, AqApi, Page, SurveyField, aqSegment } from './aq-api';
import { readBranchDecimal } from './aq-branch-decimal';
import type { AqPublicBranchSnapshot } from './aq-public-branch-path';
import { AqSurveyQuestion } from './aq-survey-question';
import { hasSurveyAnswer, surveyPages } from './aq-survey-pages';

interface SnapshotSummary {
  id: string;
  sourceDraftRevision: number;
  digest: string;
  createdAtUtc: string;
}

interface SnapshotPage extends Page<SnapshotSummary> { canFreeze: boolean }
interface SnapshotDetail { snapshot: SnapshotSummary; fields: SurveyField[]; commonFieldCount?: number }
interface TargetBinding {
  targetVersionNo: number;
  publicationId: string;
  commonVersionId: string;
  supplementalVersionId: string;
  isPublicBranch?: boolean;
}

type VersionSelection = Pick<TargetBinding, 'commonVersionId' | 'supplementalVersionId'>;
type ComponentKind = keyof VersionSelection;
interface QuestionVersion { id: string; versionNo: number; state: string }

interface GraphVersion {
  id: string;
  commonVersionId: string;
  snapshotId: string;
  snapshotDigest: string;
  createdAtUtc: string;
}

interface CommonGraphBinding {
  id: string;
  number: number;
  formVersionNo: number;
}

interface SnapshotPreview {
  graphVersionId?: string;
  snapshotId: string;
  digest?: string;
  snapshotDigest?: string;
  binding?: TargetBinding;
  candidateSchemaDigest?: string;
  candidateVersions?: VersionSelection;
  branchSnapshot?: AqPublicBranchSnapshot;
  reachedFields: string[];
  error?: 'required' | 'invalid' | 'outsidePath' | 'empty';
  fieldKey?: string | null;
}

interface PublishedBranch {
  id: string;
  targetVersionNo: number;
  branchGraphVersionId: string;
  schemaDigest: string;
}

type BranchQuestion = AqPublicBranchSnapshot['questions'][number];
type BranchTransition = BranchQuestion['transitions'][number];

const copy = {
  en: {
    heading: 'Branch review history', targetHeading: 'Review branches for this presentation',
    targetNote: 'Use sample answers to test a frozen review with the published presentation questions.',
    bindGraph: 'Bind graph to common version', graphBound: 'The graph version was recorded.',
    graphUnavailable: 'Graph versions are unavailable.', graphEmpty: 'No graph versions are bound to this common version.',
    loadGraphs: 'Load bound graph versions', moreGraphs: 'Load more graph versions', chooseGraph: 'Preview graph version',
    graphSelected: 'Bound graph version',
    chooseCommon: 'Choose a common question version', chooseSupplemental: 'Choose a supplemental question version',
    currentVersion: 'Current published version', loadVersions: 'Load versions', moreVersions: 'Load more versions',
    version: 'Version',
    targetPreview: 'Preview this composition', targetValid: 'The frozen review matches this target’s pinned questions.',
    rules: 'Reviewed branch rules', commonQuestion: 'Common question', supplementalQuestion: 'Supplemental question',
    defaultRoute: 'Otherwise', nextQuestion: 'Continue to the next question', nextSupplement: 'Continue to the supplemental questions',
    complete: 'Complete the survey', goToQuestion: 'Go to question', goToSection: 'Go to section',
    all: 'All of', any: 'Any of', trueAnswer: 'Yes', falseAnswer: 'No',
    comparisons: { equal: 'equals', notEqual: 'does not equal', lessThan: 'is less than', atMost: 'is at most',
      greaterThan: 'is greater than', atLeast: 'is at least', isPresent: 'has an answer', isAbsent: 'has no answer',
      containsOption: 'includes the option' },
    publishConfirmation: 'Publish these reviewed rules for respondents to this presentation.',
    publish: 'Publish reviewed branching', published: 'Reviewed branching was published.',
    targetStale: 'The target publication changed. Reload the review history to check the current version.',
    targetConflict: 'This frozen review could not be verified against the target’s pinned questions.',
    load: 'Load review history', retry: 'Reload review history',
    empty: 'No branch review snapshots yet.', more: 'Load more snapshots', open: 'Open snapshot',
    freeze: 'Freeze saved revision', unavailable: 'Branch review history is unavailable.',
    stale: 'Reload the current draft before freezing this revision.', failed: 'The review action could not be completed.',
    close: 'Close snapshot', revision: 'Draft revision', preview: 'Preview frozen questions',
    answers: 'Enter sample answers to preview a path through this snapshot.', clearSkippedAnswer: 'Clear the skipped sample answer',
    loading: 'Working…', valid: 'The frozen branch rules are valid.', reached: 'Questions reached',
    errors: {
      required: 'A reached question needs an answer.', invalid: 'Check the answer for this question.',
      outsidePath: 'Remove the answer to this question because the path skips it.', empty: 'Enter a sample answer.',
    },
  },
  ja: {
    heading: '分岐レビュー履歴', targetHeading: 'この発表の分岐をレビュー',
    targetNote: '回答例を使って、固定したレビューと発表の公開済み設問の組み合わせを確認できます。',
    bindGraph: '共通版に分岐グラフを関連付ける', graphBound: '分岐グラフの版を記録しました。',
    graphUnavailable: '分岐グラフの版を取得できません。', graphEmpty: 'この共通版に関連付けられた分岐グラフはありません。',
    loadGraphs: '関連付け済みの分岐グラフを読み込む', moreGraphs: 'さらに分岐グラフを読み込む', chooseGraph: '分岐グラフをプレビュー',
    graphSelected: '関連付け済みの分岐グラフ',
    chooseCommon: '共通設問の版を選択', chooseSupplemental: '追加設問の版を選択',
    currentVersion: '現在の公開版', loadVersions: '設問の版を読み込む', moreVersions: 'さらに版を読み込む',
    version: '版',
    targetPreview: 'この構成をプレビュー', targetValid: '固定したレビューは、この発表の公開済み設問と一致しています。',
    rules: 'レビュー済みの分岐ルール', commonQuestion: '共通設問', supplementalQuestion: '追加設問',
    defaultRoute: '条件に該当しない場合', nextQuestion: '次の設問へ進む', nextSupplement: '追加設問へ進む',
    complete: 'アンケートを終了する', goToQuestion: '設問へ進む', goToSection: 'セクションへ進む',
    all: 'すべての条件', any: 'いずれかの条件', trueAnswer: 'はい', falseAnswer: 'いいえ',
    comparisons: { equal: 'と等しい', notEqual: 'と異なる', lessThan: '未満', atMost: '以下',
      greaterThan: 'より大きい', atLeast: '以上', isPresent: 'に回答あり', isAbsent: 'に回答なし',
      containsOption: 'の選択肢を含む' },
    publishConfirmation: 'レビューしたルールをこの発表の回答者に公開します。',
    publish: 'レビュー済みの分岐を公開する', published: 'レビュー済みの分岐を公開しました。',
    targetStale: '公開版が変更されました。レビュー履歴を再読み込みして現在の版を確認してください。',
    targetConflict: '固定したレビューと、この発表の公開済み設問の組み合わせを確認できませんでした。',
    load: 'レビュー履歴を読み込む', retry: 'レビュー履歴を再読み込み',
    empty: '分岐レビューのスナップショットはまだありません。', more: 'さらに読み込む', open: 'スナップショットを開く',
    freeze: '保存済みの版を固定する', unavailable: '分岐レビュー履歴を利用できません。',
    stale: 'この版を固定する前に、現在の下書きを読み直してください。', failed: 'レビュー操作を完了できませんでした。',
    close: 'スナップショットを閉じる', revision: '下書きの版', preview: '固定した設問をプレビュー',
    answers: 'このスナップショットの回答経路を確認するには、回答例を入力してください。', clearSkippedAnswer: '経路外の回答例を消去',
    loading: '処理中…', valid: '固定した分岐ルールは有効です。', reached: '回答経路の設問',
    errors: {
      required: '回答経路に必須の設問があります。', invalid: 'この設問の回答を確認してください。',
      outsidePath: '回答経路に含まれないため、この設問の回答を消去してください。', empty: '回答例を入力してください。',
    },
  },
} as const;

@Component({
  selector: 'app-aq-branch-review-history',
  imports: [AqSurveyQuestion],
  template: `
    <details class="aq-panel" [attr.lang]="i18n.localeTag()" (toggle)="loadWhenOpened($event)">
      <summary>{{ targetId() ? labels().targetHeading : labels().heading }}</summary>
      @if (targetId()) { <p>{{ labels().targetNote }}</p> }
      @if (pending()) { <p role="status">{{ labels().loading }}</p> }
      @if (message(); as notice) { <p role="status">{{ labels()[notice] }}</p> }
      @if (page(); as history) {
        <button type="button" [disabled]="pending()" (click)="load()">{{ labels().retry }}</button>
        @if (!targetId() && history.canFreeze && freezeRevision(); as revision) {
          <button type="button" [disabled]="pending()"
            (click)="freeze(revision)">{{ labels().freeze }} · {{ revision }}</button>
        }
        @if (!history.items.length) { <p>{{ labels().empty }}</p> }
        @if (history.items.length) {
          <ul>
            @for (snapshot of history.items; track snapshot.id) {
              <li>
                <button type="button" [disabled]="pending() || !!candidateVersions()"
                  (click)="open(snapshot)">{{ labels().open }} · {{ labels().revision }} {{ snapshot.sourceDraftRevision }} ·
                  <time [attr.datetime]="snapshot.createdAtUtc">{{ displayTime(snapshot.createdAtUtc) }}</time>
                </button>
              </li>
            }
          </ul>
        }
        @if (history.nextCursor) {
          <button type="button" [disabled]="pending()" (click)="load(history.nextCursor)">{{ labels().more }}</button>
        }
      } @else {
        <button type="button" [disabled]="pending()" (click)="load()">{{ attempted() ? labels().retry : labels().load }}</button>
      }
      @if (targetId() && binding(); as currentBinding) {
        @if (currentBinding.isPublicBranch) {
          @for (kind of questionComponentKinds; track kind) {
            @if (componentVersions()[kind]; as versions) {
              <label>
                {{ kind === 'commonVersionId' ? labels().chooseCommon : labels().chooseSupplemental }}
                <select [disabled]="pending()" [value]="candidateVersions()?.[kind] ?? binding()?.[kind]"
                  (change)="chooseComponent(kind, $any($event.target).value)">
                  <option [value]="binding()?.[kind]">{{ labels().currentVersion }}</option>
                  @for (version of versions.items; track version.id) {
                    @if (version.id !== binding()?.[kind] && version.state === 'published') {
                      <option [value]="version.id">{{ labels().version }} {{ version.versionNo }}</option>
                    }
                  }
                </select>
              </label>
              @if (versions.nextCursor) {
                <button type="button" [disabled]="pending()" (click)="loadComponentVersions(kind, versions.nextCursor)">
                  {{ labels().moreVersions }}
                </button>
              }
            } @else {
              <button type="button" [disabled]="pending()" (click)="loadComponentVersions(kind)">
                {{ labels().loadVersions }} · {{ kind === 'commonVersionId' ? labels().chooseCommon : labels().chooseSupplemental }}
              </button>
            }
          }
        }
        <button type="button" [disabled]="pending()" (click)="loadGraphs()">{{ labels().loadGraphs }}</button>
        @if (graphs(); as graphPage) {
          @if (!graphPage.items.length) { <p>{{ labels().graphEmpty }}</p> }
          @if (graphPage.items.length) {
            <ul>
              @for (graph of graphPage.items; track graph.id) {
                <li>
                  <button type="button" [disabled]="pending()" (click)="openGraph(graph)">
                    {{ labels().chooseGraph }} · <time [attr.datetime]="graph.createdAtUtc">{{ displayTime(graph.createdAtUtc) }}</time>
                    · {{ graph.snapshotDigest.slice(0, 8) }}
                  </button>
                </li>
              }
            </ul>
          }
          @if (graphPage.nextCursor) {
            <button type="button" [disabled]="pending()" (click)="loadGraphs(graphPage.nextCursor)">
              {{ labels().moreGraphs }}
            </button>
          }
        }
      }
      @if (detail(); as current) {
        <p>{{ labels().revision }} {{ current.snapshot.sourceDraftRevision }}</p>
        @if (selectedGraph(); as graph) {
          <p>{{ labels().graphSelected }} · {{ graph.snapshotDigest.slice(0, 8) }}</p>
        }
        @if (bindableCommonVersion(current); as version) {
          <button type="button" [disabled]="pending()" (click)="bindGraph(current, version)">
            {{ labels().bindGraph }} {{ version.number }}
          </button>
        }
        <button type="button" [disabled]="pending()" (click)="closeSnapshot()">{{ labels().close }}</button>
        <p>{{ labels().answers }}</p>
        @for (group of questionPages(); track group.start) {
          @if (group.section; as section) {
            <p>{{ section.labelTranslations?.[i18n.locale()] ?? section.label }}</p>
          }
          @for (field of group.fields; track field.fieldKey; let index = $index) {
            <app-aq-survey-question [field]="field" [index]="group.start + index" [identifierPrefix]="questionIdentifierPrefix"
              [disabled]="pending()" [answer]="answers().get(field.fieldKey)" (answerChanged)="answer(field.fieldKey, $event)" />
          }
        }
        <button type="button" [disabled]="pending()" (click)="preview(current)">{{ targetId() ? labels().targetPreview : labels().preview }}</button>
        @if (result(); as outcome) {
          @if (reviewLayout(); as layout) {
            <h3>{{ labels().rules }}</h3>
            <ul>
              @for (question of layout.questions; track question.fieldKey; let index = $index) {
                <li>
                  <strong>{{ questionLabel(current.fields, question.fieldKey) }}</strong>
                  <span> · {{ index < (current.commonFieldCount ?? 0) ? labels().commonQuestion : labels().supplementalQuestion }}</span>
                  @if (question.transitions.length) {
                    <ol>
                      @for (transition of question.transitions; track $index) {
                        <li>{{ conditionText(current.fields, transition.condition) }} → {{ destinationLabel(current.fields, transition.destination) }}</li>
                      }
                    </ol>
                  }
                  <p>{{ labels().defaultRoute }} · {{ destinationText(current, question, index) }}</p>
                </li>
              }
            </ul>
          }
          @if (publicationReview()) {
            <label>
              <input type="checkbox" [checked]="publishConfirmed()" [disabled]="pending()"
                (change)="publishConfirmed.set($any($event.target).checked)" />
              {{ labels().publishConfirmation }}
            </label>
            <button type="button" [disabled]="pending() || !publishConfirmed()" (click)="publish()">{{ labels().publish }}</button>
          }
          @if (outcome.reachedFields.length) {
            <p>{{ labels().reached }}</p>
            <ol>
              @for (key of outcome.reachedFields; track key) { <li>{{ questionLabel(current.fields, key) }}</li> }
            </ol>
          }
          @if (outcome.error; as error) {
            <p role="status">{{ labels().errors[error] }} {{ questionLabel(current.fields, skippedSampleKey() ?? outcome.fieldKey) }}</p>
            @if (skippedSampleKey(); as key) {
              <button type="button" [disabled]="pending()" (click)="clearSkippedSample(key)">{{ labels().clearSkippedAnswer }}</button>
            }
          } @else if (!outcome.reachedFields.length) {
            <p role="status">{{ targetId() ? labels().targetValid : labels().valid }}</p>
          }
        }
      }
    </details>
  `,
})
export class AqBranchReviewHistory {
  private static nextInstanceId = 0;

  protected readonly questionIdentifierPrefix = `aq-branch-review-${AqBranchReviewHistory.nextInstanceId++}`;
  readonly formId = input.required<string>();
  readonly targetId = input<string>();
  readonly freezeRevision = input<number | null>(null);
  readonly selectedCommonVersion = input<CommonGraphBinding | null>(null);
  readonly branchPublished = output<void>();

  protected readonly i18n = inject(I18nService);
  private readonly api = inject(AqApi);
  private readonly destroy = inject(DestroyRef);
  private readonly path = computed(() => 'forms/' + aqSegment(this.formId()) + '/branch-review-snapshots');
  private readonly targetPath = computed(() => {
    const target = this.targetId();
    return target ? 'survey-targets/' + aqSegment(target) : null;
  });
  protected readonly binding = signal<TargetBinding | null>(null);
  protected readonly graphs = signal<Page<GraphVersion> | null>(null);
  protected readonly questionComponentKinds = ['commonVersionId', 'supplementalVersionId'] as const;
  protected readonly componentVersions = signal<Partial<Record<ComponentKind, Page<QuestionVersion>>>>({});
  protected readonly candidateVersions = signal<VersionSelection | null>(null);
  private readonly selectedCommonVersionId = computed(() => this.candidateVersions()?.commonVersionId ?? this.binding()?.commonVersionId);
  protected readonly selectedGraph = signal<GraphVersion | null>(null);
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  protected readonly attempted = signal(false);
  protected readonly pending = signal(false);
  protected readonly page = signal<SnapshotPage | null>(null);
  protected readonly detail = signal<SnapshotDetail | null>(null);
  protected readonly questionPages = computed(() => surveyPages(this.detail()?.fields ?? []));
  protected readonly answers = signal(new Map<string, AnswerValue>());
  protected readonly result = signal<SnapshotPreview | null>(null);
  protected readonly publishConfirmed = signal(false);
  protected readonly reviewLayout = computed(() => {
    const layout = this.result()?.branchSnapshot;
    const fields = this.detail()?.fields;
    return layout?.version === 1 && fields && layout.questions.length === fields.length &&
      layout.questions.every((question, index) => question.fieldKey === fields[index].fieldKey) ? layout : null;
  });
  protected readonly publicationReview = computed(() => {
    const preview = this.result();
    const graph = this.selectedGraph();
    const binding = this.binding();
    const targetPath = this.targetPath();
    const detail = this.detail();
    if (!targetPath || !graph || !binding || !preview?.candidateSchemaDigest || !this.reviewLayout() ||
        !detail || preview.graphVersionId !== graph.id || !this.matchesPreview(preview, detail.snapshot, binding)) return null;
    return { targetPath, graph, binding, candidateVersions: this.candidateVersions(), candidateSchemaDigest: preview.candidateSchemaDigest };
  });
  protected readonly skippedSampleKey = computed(() => {
    const outcome = this.result();
    if (outcome?.error !== 'outsidePath') return null;

    const answers = this.answers();
    const reached = new Set(outcome.reachedFields);
    const skipped = this.detail()?.fields.filter(field => answers.has(field.fieldKey) && !reached.has(field.fieldKey)) ?? [];
    return skipped.find(field => field.fieldKey === outcome.fieldKey)?.fieldKey ?? skipped[0]?.fieldKey ?? null;
  });
  protected readonly message = signal<'unavailable' | 'stale' | 'failed' | 'targetStale' | 'targetConflict' | 'graphBound' | 'graphUnavailable' | 'published' | null>(null);

  protected loadWhenOpened(event: Event): void {
    if (event.target instanceof HTMLDetailsElement && event.target.open && !this.attempted()) this.load();
  }

  protected load(cursor?: string): void {
    if (this.pending()) return;
    this.attempted.set(true);
    this.pending.set(true);
    this.message.set(null);
    const targetPath = this.targetPath();
    if (targetPath && !cursor) {
      this.closeSnapshot();
      this.binding.set(null);
      this.graphs.set(null);
      this.componentVersions.set({});
      this.candidateVersions.set(null);
    }
    const history = this.api.read<SnapshotPage>(this.path(), cursor ? { cursor } : {});
    const load = targetPath && !cursor
      ? forkJoin({ page: history, binding: this.api.read<TargetBinding>(targetPath + '/branch-review-composition') })
      : history.pipe(map(page => ({ page, binding: this.binding() })));
    load.pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: ({ page, binding }) => {
        this.binding.set(binding);
        const previous = cursor ? this.page()?.items ?? [] : [];
        const items = new Map(previous.map(item => [item.id, item]));
        for (const item of page.items) items.set(item.id, item);
        this.page.set({ ...page, items: [...items.values()] });
        this.pending.set(false);
      },
      error: error => this.fail(error),
    });
  }

  protected freeze(revision: number): void {
    if (this.targetId() || this.pending() || this.page()?.canFreeze !== true || this.freezeRevision() !== revision) return;
    this.pending.set(true);
    this.message.set(null);
    this.api.command<SnapshotSummary>('POST', this.path(), { expectedDraftRevision: revision })
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: summary => {
          this.pending.set(false);
          if (summary.sourceDraftRevision !== revision) {
            this.message.set('failed');
            return;
          }
          this.page.update(page => page && { ...page, items: [summary, ...page.items.filter(item => item.id !== summary.id)] });
          if (this.freezeRevision() === revision) this.open(summary);
        },
        error: error => {
          if (error instanceof HttpErrorResponse && error.status === 409) {
            this.pending.set(false);
            if (this.freezeRevision() === revision) this.message.set('stale');
          } else this.fail(error);
        },
      });
  }

  protected bindableCommonVersion(detail: SnapshotDetail): CommonGraphBinding | null {
    return !this.targetId() && this.page()?.canFreeze === true && this.freezeRevision() === detail.snapshot.sourceDraftRevision
      ? this.selectedCommonVersion() : null;
  }

  protected bindGraph(detail: SnapshotDetail, version: CommonGraphBinding): void {
    if (this.pending() || this.detail() !== detail || this.bindableCommonVersion(detail) !== version) return;
    this.pending.set(true);
    this.message.set(null);
    const { id, digest, sourceDraftRevision } = detail.snapshot;
    this.api.command<GraphVersion>('POST', this.graphPath(version.id), {
      expectedFormVersionNo: version.formVersionNo, expectedDraftRevision: sourceDraftRevision,
      snapshotId: id, snapshotDigest: digest,
    }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: graph => {
        this.pending.set(false);
        this.message.set(graph.commonVersionId === version.id && graph.snapshotId === id && graph.snapshotDigest === digest
          ? 'graphBound' : 'failed');
      },
      error: error => {
        if (error instanceof HttpErrorResponse && error.status === 409) {
          this.pending.set(false);
          this.message.set(normalizeApiError(error).code === 'RowVersionConflict' ? 'stale' : 'targetConflict');
        } else this.fail(error);
      },
    });
  }

  protected loadComponentVersions(kind: ComponentKind, cursor?: string): void {
    const targetPath = this.targetPath();
    if (!targetPath || !this.binding()?.isPublicBranch || this.pending()) return;
    const path = kind === 'commonVersionId' ? 'forms/' + aqSegment(this.formId()) + '/versions' : targetPath + '/question-set-versions';
    this.pending.set(true);
    this.message.set(null);
    this.api.read<Page<QuestionVersion>>(path, cursor ? { cursor } : {}).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: page => {
        const previous = cursor ? this.componentVersions()[kind]?.items ?? [] : [];
        const items = new Map(previous.map(item => [item.id, item]));
        for (const version of page.items) items.set(version.id, version);
        this.componentVersions.update(current => ({ ...current, [kind]: { ...page, items: [...items.values()] } }));
        this.pending.set(false);
      },
      error: error => this.fail(error),
    });
  }

  protected chooseComponent(kind: ComponentKind, id: string): void {
    const binding = this.binding();
    if (!binding?.isPublicBranch || this.pending() || (id !== binding[kind] &&
        !this.componentVersions()[kind]?.items.some(version => version.id === id && version.state === 'published'))) return;
    const selected = this.candidateVersions() ?? binding;
    const candidate = { commonVersionId: selected.commonVersionId, supplementalVersionId: selected.supplementalVersionId, [kind]: id };
    this.closeSnapshot();
    this.graphs.set(null);
    this.candidateVersions.set(candidate.commonVersionId === binding.commonVersionId &&
      candidate.supplementalVersionId === binding.supplementalVersionId ? null : candidate);
  }

  protected loadGraphs(cursor?: string): void {
    const commonVersionId = this.selectedCommonVersionId();
    if (this.pending() || !this.targetId() || !commonVersionId) return;
    this.pending.set(true);
    this.message.set(null);
    this.api.read<Page<GraphVersion>>(this.graphPath(commonVersionId), cursor ? { cursor } : {})
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: page => {
          this.pending.set(false);
          const items = new Map((cursor ? this.graphs()?.items ?? [] : []).map(graph => [graph.id, graph]));
          for (const graph of page.items) if (graph.commonVersionId === commonVersionId) items.set(graph.id, graph);
          this.graphs.set({ ...page, items: [...items.values()] });
        },
        error: error => {
          this.graphs.set(null);
          const status = error instanceof HttpErrorResponse ? error.status : 0;
          if ([401, 403, 404].includes(status)) this.fail(error);
          else {
            this.pending.set(false);
            this.message.set('graphUnavailable');
          }
        },
      });
  }

  protected openGraph(graph: GraphVersion): void {
    if (this.selectedCommonVersionId() !== graph.commonVersionId ||
        !this.graphs()?.items.some(item => item.id === graph.id)) return;
    this.openReview({ id: graph.snapshotId, digest: graph.snapshotDigest }, graph);
  }

  protected open(summary: SnapshotSummary): void {
    if (!this.candidateVersions()) this.openReview(summary);
  }

  private openReview(summary: Pick<SnapshotSummary, 'id' | 'digest'> & Partial<Pick<SnapshotSummary, 'sourceDraftRevision'>>,
    graph?: GraphVersion): void {
    if (this.pending()) return;
    this.closeSnapshot();
    this.pending.set(true);
    const targetPath = this.targetPath();
    const binding = this.binding();
    if (targetPath && !binding) {
      this.fail(null);
      return;
    }
    const supplementalVersionId = this.candidateVersions()?.supplementalVersionId ?? binding?.supplementalVersionId;
    const snapshot = this.api.read<SnapshotDetail>(this.snapshotPath(summary));
    const details = targetPath && supplementalVersionId
      ? forkJoin({
        detail: snapshot,
        supplemental: this.api.read<{ id: string; fields: SurveyField[] }>(
          targetPath + '/question-set-versions/' + aqSegment(supplementalVersionId)),
      })
      : snapshot.pipe(map(detail => ({ detail, supplemental: null })));
    details.pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: ({ detail, supplemental }) => {
        if (detail.snapshot.id === summary.id && detail.snapshot.digest === summary.digest &&
            (summary.sourceDraftRevision === undefined || detail.snapshot.sourceDraftRevision === summary.sourceDraftRevision) &&
            (!supplemental || supplemental.id === supplementalVersionId)) {
          const fields = supplemental ? [...detail.fields, ...supplemental.fields] : detail.fields;
          if (new Set(fields.map(field => field.fieldKey)).size !== fields.length) this.message.set('targetConflict');
          else {
            this.selectedGraph.set(graph ?? null);
            this.detail.set({ ...detail, fields, commonFieldCount: detail.fields.length });
          }
        } else this.message.set('failed');
        this.pending.set(false);
      },
      error: error => this.fail(error),
    });
  }

  protected closeSnapshot(): void {
    this.detail.set(null);
    this.selectedGraph.set(null);
    this.answers.set(new Map());
    this.result.set(null);
    this.publishConfirmed.set(false);
    this.message.set(null);
  }

  protected answer(key: string, value: AnswerValue): void {
    if (this.pending()) return;
    const answers = new Map(this.answers());
    if (hasSurveyAnswer(value)) answers.set(key, value);
    else answers.delete(key);
    this.answers.set(answers);
    this.result.set(null);
    this.publishConfirmed.set(false);
  }

  protected clearSkippedSample(key: string): void {
    if (this.pending() || this.skippedSampleKey() !== key) return;

    const answers = new Map(this.answers());
    answers.delete(key);
    this.answers.set(answers);
    this.result.set(null);
    this.publishConfirmed.set(false);
  }

  protected preview(detail: SnapshotDetail): void {
    if (this.pending() || this.detail() !== detail) return;
    this.pending.set(true);
    this.message.set(null);
    this.result.set(null);
    this.publishConfirmed.set(false);
    const answers = [...this.answers()].map(([fieldKey, value]) => ({ fieldKey, value }));
    const targetPath = this.targetPath();
    const binding = this.binding();
    if (targetPath && !binding) {
      this.fail(null);
      return;
    }
    const path = targetPath ? targetPath + '/branch-review-composition' : this.snapshotPath(detail.snapshot) + '/preview';
    const sample = answers.length ? { answers } : {};
    const graph = this.selectedGraph();
    const selectedReview = graph ? { graphVersionId: graph.id } : { snapshotId: detail.snapshot.id };
    const candidate = this.candidateVersions();
    const request = targetPath ? { ...sample, ...selectedReview, binding, snapshotDigest: detail.snapshot.digest,
      ...(candidate ? { candidateVersions: candidate } : {}) } : sample;
    this.api.command<SnapshotPreview>('POST', path, request)
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: result => {
          if (result.snapshotId === detail.snapshot.id && result.graphVersionId === graph?.id &&
              this.matchesPreview(result, detail.snapshot, binding)) this.result.set(result);
          else {
            this.closeSnapshot();
            this.message.set('failed');
          }
          this.pending.set(false);
        },
        error: error => {
          if (error instanceof HttpErrorResponse && [404, 409].includes(error.status)) this.closeSnapshot();
          this.fail(error);
        },
      });
  }

  protected publish(): void {
    const review = this.publicationReview();
    if (!review || this.pending() || !this.publishConfirmed()) return;
    const { targetPath, graph, binding, candidateVersions, candidateSchemaDigest } = review;
    this.publishConfirmed.set(false);
    this.pending.set(true);
    this.message.set(null);
    this.api.command<PublishedBranch>('POST', targetPath + '/branch-publication', {
      binding,
      branchGraphVersionId: graph.id,
      snapshotDigest: graph.snapshotDigest,
      candidateSchemaDigest,
      confirmPublicPublication: true,
      ...(candidateVersions ? { candidateVersions } : {}),
    }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: publication => {
        this.pending.set(false);
        this.closeSnapshot();
        this.binding.set(null);
        this.graphs.set(null);
        if (!publication.id || publication.id === binding.publicationId || publication.targetVersionNo <= binding.targetVersionNo ||
            publication.branchGraphVersionId !== graph.id || publication.schemaDigest !== candidateSchemaDigest) {
          this.message.set('failed');
          return;
        }
        this.message.set('published');
        this.branchPublished.emit();
      },
      error: error => this.fail(error),
    });
  }

  protected conditionText(fields: SurveyField[], condition: BranchTransition['condition']): string {
    const labels = this.labels();
    if (condition.kind !== 'comparison') {
      return labels[condition.kind] + ' (' + condition.children.map(child => this.conditionText(fields, child)).join(' · ') + ')';
    }
    const field = fields.find(item => item.fieldKey === condition.fieldKey);
    const operand = condition.operand;
    const decimal = readBranchDecimal(operand);
    const option = field?.options?.find(item => item.optionKey === operand);
    const value = option?.labelTranslations?.[this.i18n.locale()] ?? option?.label ?? decimal?.decimal ??
      (typeof operand === 'boolean' ? (operand ? labels.trueAnswer : labels.falseAnswer) : operand);
    return [this.questionLabel(fields, condition.fieldKey), labels.comparisons[condition.comparison], value].filter(Boolean).join(' ');
  }

  protected destinationText(detail: SnapshotDetail, question: BranchQuestion, index: number): string {
    if (question.fallback) return this.destinationLabel(detail.fields, question.fallback);
    if (index + 1 === detail.fields.length) return this.labels().complete;
    return index + 1 === detail.commonFieldCount ? this.labels().nextSupplement : this.labels().nextQuestion;
  }

  protected destinationLabel(fields: SurveyField[], destination: BranchTransition['destination']): string {
    const labels = this.labels();
    if (destination.kind === 'complete') return labels.complete;
    if (destination.kind === 'question') return labels.goToQuestion + ' · ' + this.questionLabel(fields, destination.key);
    const section = fields.find(field => field.constraints?.section?.sectionKey === destination.key)?.constraints?.section;
    return labels.goToSection + ' · ' + (section?.labelTranslations?.[this.i18n.locale()] ?? section?.label ?? destination.key);
  }

  protected questionLabel(fields: SurveyField[], key?: string | null): string {
    const field = fields.find(item => item.fieldKey === key);
    return field?.constraints?.labelTranslations?.[this.i18n.locale()] ?? field?.label ?? '';
  }

  protected displayTime(timestamp: string): string {
    const parsed = new Date(timestamp);
    return Number.isNaN(parsed.getTime()) ? timestamp : parsed.toLocaleString(this.i18n.locale());
  }

  private matchesPreview(result: SnapshotPreview, snapshot: SnapshotSummary, binding: TargetBinding | null): boolean {
    if (!binding) return result.digest === snapshot.digest;
    const selection = this.candidateVersions();
    if (result.candidateVersions?.commonVersionId !== selection?.commonVersionId ||
        result.candidateVersions?.supplementalVersionId !== selection?.supplementalVersionId) return false;

    return result.snapshotDigest === snapshot.digest && !!result.candidateSchemaDigest &&
      result.binding?.targetVersionNo === binding.targetVersionNo && result.binding.publicationId === binding.publicationId &&
      result.binding.commonVersionId === binding.commonVersionId && result.binding.supplementalVersionId === binding.supplementalVersionId;
  }

  private snapshotPath(snapshot: Pick<SnapshotSummary, 'id'>): string {
    return this.path() + '/' + aqSegment(snapshot.id);
  }

  private graphPath(commonVersionId: string): string {
    return 'forms/' + aqSegment(this.formId()) + '/versions/' + aqSegment(commonVersionId) + '/branch-graphs';
  }

  private fail(error: unknown): void {
    this.pending.set(false);
    const status = error instanceof HttpErrorResponse ? error.status : 0;
    if ([401, 403, 404, 405].includes(status)) {
      this.page.set(null);
      this.graphs.set(null);
      this.binding.set(null);
      this.componentVersions.set({});
      this.candidateVersions.set(null);
      this.closeSnapshot();
      this.message.set('unavailable');
    } else if (this.targetId() && status === 409) {
      this.closeSnapshot();
      if (normalizeApiError(error).code === 'RowVersionConflict') {
        this.binding.set(null);
        this.graphs.set(null);
        this.page.set(null);
        this.componentVersions.set({});
        this.candidateVersions.set(null);
        this.message.set('targetStale');
      } else this.message.set('targetConflict');
    } else this.message.set('failed');
  }
}
