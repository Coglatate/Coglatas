import { Component, DestroyRef, computed, inject, input, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { I18nService } from '../../core/i18n/i18n.service';
import { AnswerValue, AqApi, Page, SurveyField, aqSegment } from './aq-api';
import { AqSurveyQuestion } from './aq-survey-question';
import { hasSurveyAnswer, surveyPages } from './aq-survey-pages';

interface SnapshotSummary {
  id: string;
  sourceDraftRevision: number;
  digest: string;
  createdAtUtc: string;
}

interface SnapshotPage extends Page<SnapshotSummary> { canFreeze: boolean }
interface SnapshotDetail { snapshot: SnapshotSummary; fields: SurveyField[] }
interface SnapshotPreview {
  snapshotId: string;
  digest: string;
  reachedFields: string[];
  error?: 'required' | 'invalid' | 'outsidePath' | 'empty';
  fieldKey?: string;
}

const copy = {
  en: {
    heading: 'Branch review history', load: 'Load review history', retry: 'Reload review history',
    empty: 'No branch review snapshots yet.', more: 'Load more snapshots', open: 'Open snapshot',
    freeze: 'Freeze saved revision', unavailable: 'Branch review history is unavailable.',
    stale: 'Reload the current draft before freezing this revision.', failed: 'The review action could not be completed.',
    close: 'Close snapshot', revision: 'Draft revision', preview: 'Preview frozen questions',
    answers: 'Enter sample answers to preview a path through this snapshot.',
    loading: 'Working…', valid: 'The frozen branch rules are valid.', reached: 'Questions reached',
    errors: {
      required: 'A reached question needs an answer.', invalid: 'Check the answer for this question.',
      outsidePath: 'Remove the answer to this question because the path skips it.', empty: 'Enter a sample answer.',
    },
  },
  ja: {
    heading: '分岐レビュー履歴', load: 'レビュー履歴を読み込む', retry: 'レビュー履歴を再読み込み',
    empty: '分岐レビューのスナップショットはまだありません。', more: 'さらに読み込む', open: 'スナップショットを開く',
    freeze: '保存済みの版を固定する', unavailable: '分岐レビュー履歴を利用できません。',
    stale: 'この版を固定する前に、現在の下書きを読み直してください。', failed: 'レビュー操作を完了できませんでした。',
    close: 'スナップショットを閉じる', revision: '下書きの版', preview: '固定した設問をプレビュー',
    answers: 'このスナップショットの回答経路を確認するには、回答例を入力してください。',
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
      <summary>{{ labels().heading }}</summary>
      @if (pending()) { <p role="status">{{ labels().loading }}</p> }
      @if (message(); as notice) { <p role="status">{{ labels()[notice] }}</p> }
      @if (page(); as history) {
        <button type="button" [disabled]="pending()" (click)="load()">{{ labels().retry }}</button>
        @if (history.canFreeze && freezeRevision(); as revision) {
          <button type="button" [disabled]="pending()"
            (click)="freeze(revision)">{{ labels().freeze }} · {{ revision }}</button>
        }
        @if (!history.items.length) { <p>{{ labels().empty }}</p> }
        @if (history.items.length) {
          <ul>
            @for (snapshot of history.items; track snapshot.id) {
              <li>
                <button type="button" [disabled]="pending()"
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
      @if (detail(); as current) {
        <p>{{ labels().revision }} {{ current.snapshot.sourceDraftRevision }}</p>
        <button type="button" [disabled]="pending()" (click)="closeSnapshot()">{{ labels().close }}</button>
        <p>{{ labels().answers }}</p>
        @for (group of questionPages(); track group.start) {
          @if (group.section; as section) {
            <p>{{ section.labelTranslations?.[i18n.locale()] ?? section.label }}</p>
          }
          @for (field of group.fields; track field.fieldKey; let index = $index) {
            <app-aq-survey-question [field]="field" [index]="group.start + index" identifierPrefix="aq-branch-review"
              [disabled]="pending()" [answer]="answers().get(field.fieldKey)" (answerChanged)="answer(field.fieldKey, $event)" />
          }
        }
        <button type="button" [disabled]="pending()" (click)="preview(current)">{{ labels().preview }}</button>
        @if (result(); as outcome) {
          @if (outcome.reachedFields.length) {
            <p>{{ labels().reached }}</p>
            <ol>
              @for (key of outcome.reachedFields; track key) { <li>{{ questionLabel(current.fields, key) }}</li> }
            </ol>
          }
          @if (outcome.error; as error) {
            <p role="status">{{ labels().errors[error] }} {{ questionLabel(current.fields, outcome.fieldKey) }}</p>
          } @else if (!outcome.reachedFields.length) {
            <p role="status">{{ labels().valid }}</p>
          }
        }
      }
    </details>
  `,
})
export class AqBranchReviewHistory {
  readonly formId = input.required<string>();
  readonly freezeRevision = input<number | null>(null);

  protected readonly i18n = inject(I18nService);
  private readonly api = inject(AqApi);
  private readonly destroy = inject(DestroyRef);
  private readonly path = computed(() => 'forms/' + aqSegment(this.formId()) + '/branch-review-snapshots');
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  protected readonly attempted = signal(false);
  protected readonly pending = signal(false);
  protected readonly page = signal<SnapshotPage | null>(null);
  protected readonly detail = signal<SnapshotDetail | null>(null);
  protected readonly questionPages = computed(() => surveyPages(this.detail()?.fields ?? []));
  protected readonly answers = signal(new Map<string, AnswerValue>());
  protected readonly result = signal<SnapshotPreview | null>(null);
  protected readonly message = signal<'unavailable' | 'stale' | 'failed' | null>(null);

  protected loadWhenOpened(event: Event): void {
    if (event.target instanceof HTMLDetailsElement && event.target.open && !this.attempted()) this.load();
  }

  protected load(cursor?: string): void {
    if (this.pending()) return;
    this.attempted.set(true);
    this.pending.set(true);
    this.message.set(null);
    this.api.read<SnapshotPage>(this.path(), cursor ? { cursor } : {}).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: page => {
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
    if (this.pending() || this.page()?.canFreeze !== true || this.freezeRevision() !== revision) return;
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

  protected open(summary: SnapshotSummary): void {
    if (this.pending()) return;
    this.closeSnapshot();
    this.pending.set(true);
    this.api.read<SnapshotDetail>(this.snapshotPath(summary)).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: detail => {
        if (detail.snapshot.id === summary.id && detail.snapshot.digest === summary.digest &&
            detail.snapshot.sourceDraftRevision === summary.sourceDraftRevision) this.detail.set(detail);
        else this.message.set('failed');
        this.pending.set(false);
      },
      error: error => this.fail(error),
    });
  }

  protected closeSnapshot(): void {
    this.detail.set(null);
    this.answers.set(new Map());
    this.result.set(null);
    this.message.set(null);
  }

  protected answer(key: string, value: AnswerValue): void {
    if (this.pending()) return;
    const answers = new Map(this.answers());
    if (hasSurveyAnswer(value)) answers.set(key, value);
    else answers.delete(key);
    this.answers.set(answers);
    this.result.set(null);
  }

  protected preview(detail: SnapshotDetail): void {
    if (this.pending() || this.detail() !== detail) return;
    this.pending.set(true);
    this.message.set(null);
    this.result.set(null);
    const answers = [...this.answers()].map(([fieldKey, value]) => ({ fieldKey, value }));
    this.api.command<SnapshotPreview>('POST', this.snapshotPath(detail.snapshot) + '/preview', answers.length ? { answers } : {})
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: result => {
          if (result.snapshotId === detail.snapshot.id && result.digest === detail.snapshot.digest) this.result.set(result);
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

  protected questionLabel(fields: SurveyField[], key?: string): string {
    const field = fields.find(item => item.fieldKey === key);
    return field?.constraints?.labelTranslations?.[this.i18n.locale()] ?? field?.label ?? '';
  }

  protected displayTime(timestamp: string): string {
    const parsed = new Date(timestamp);
    return Number.isNaN(parsed.getTime()) ? timestamp : parsed.toLocaleString(this.i18n.locale());
  }

  private snapshotPath(snapshot: SnapshotSummary): string {
    return this.path() + '/' + aqSegment(snapshot.id);
  }

  private fail(error: unknown): void {
    this.pending.set(false);
    const status = error instanceof HttpErrorResponse ? error.status : 0;
    if ([401, 403, 404, 405].includes(status)) {
      this.page.set(null);
      this.closeSnapshot();
      this.message.set('unavailable');
    } else this.message.set('failed');
  }
}
