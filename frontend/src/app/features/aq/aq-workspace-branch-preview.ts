import { Component, DestroyRef, computed, inject, input, linkedSignal, output } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { I18nService } from '../../core/i18n/i18n.service';
import { AnswerValue, AqApi, SurveyField, aqSegment } from './aq-api';
import { AqSurveyQuestion } from './aq-survey-question';
import { hasSurveyAnswer } from './aq-survey-pages';

export interface AqDraftBranchRule {
  fieldKey: string;
  transitions: readonly { condition: unknown; destination: unknown }[];
  fallback?: unknown;
}

interface BranchPreview {
  draftRevision: number;
  reachedFields: string[];
  error?: 'required' | 'invalid' | 'outsidePath' | 'empty';
  fieldKey?: string;
}

const copy = {
  en: {
    heading: 'Draft branching', noSource: 'Add a yes or no question to create a rule.', reset: 'Clear sample answers', note: 'Preview uses the saved revision. Clear saved rules before publishing this form.',
    source: 'Rules after', question: 'Yes or no question', when: 'Finish when the answer is', yes: 'Yes', no: 'No',
    select: 'Select a question', save: 'Save rule', clear: 'Clear saved rules', confirm: 'Confirm clearing rules',
    cancel: 'Cancel', preview: 'Preview saved rules', answers: 'Enter sample answers to preview a response path.',
    working: 'Previewing…', checked: 'The saved rules are valid.', reached: 'Questions reached',
    failed: 'The saved rules could not be previewed.',
    errors: {
      required: 'A reached question needs an answer.', invalid: 'Check the answer for this question.',
      outsidePath: 'Remove the answer to this question because the path skips it.', empty: 'Enter a sample answer.',
    },
  },
  ja: {
    heading: '下書きの分岐', noSource: 'ルールを作成するには、はい・いいえの設問を追加してください。', reset: '回答例を消去', note: '保存済みの版をプレビューします。このフォームを公開する前に、保存済みのルールを消去してください。',
    source: '分岐元', question: 'はい・いいえの設問', when: '回答が次の場合に終了', yes: 'はい', no: 'いいえ',
    select: '設問を選択', save: 'ルールを保存', clear: '保存済みのルールを消去', confirm: 'ルールの消去を確定',
    cancel: 'キャンセル', preview: '保存済みのルールをプレビュー', answers: '回答経路を確認するには、回答例を入力してください。',
    working: 'プレビュー中…', checked: '保存済みのルールは有効です。', reached: '回答経路の設問',
    failed: '保存済みのルールをプレビューできませんでした。',
    errors: {
      required: '回答経路に必須の設問があります。', invalid: 'この設問の回答を確認してください。',
      outsidePath: '回答経路に含まれないため、この設問の回答を消去してください。', empty: '回答例を入力してください。',
    },
  },
} as const;

@Component({
  selector: 'app-aq-workspace-branch-preview',
  imports: [AqSurveyQuestion],
  template: `
    <details class="aq-panel">
      <summary>{{ labels().heading }}</summary>
      <p>{{ labels().note }}</p>
      @if (rules().length) {
        <ul>
          @for (rule of rules(); track rule.fieldKey) {
            <li>{{ labels().source }} {{ questionLabel(rule.fieldKey) }}</li>
          }
        </ul>
        @if (confirmClear()) {
          <button type="button" [disabled]="disabled()" (click)="clearRules()">{{ labels().confirm }}</button>
          <button type="button" (click)="confirmClear.set(false)">{{ labels().cancel }}</button>
        } @else {
          <button type="button" [disabled]="disabled()" (click)="confirmClear.set(true)">{{ labels().clear }}</button>
        }
        <p>{{ labels().answers }}</p>
        @for (field of fields(); track field.fieldKey; let index = $index) {
          <app-aq-survey-question [field]="field" [index]="index" identifierPrefix="aq-branch-preview"
            [disabled]="disabled() || loading()" [answer]="answers().get(field.fieldKey)"
            (answerChanged)="answer(field.fieldKey, $event)" />
        }
        <button type="button" [disabled]="disabled() || loading()" (click)="preview()">{{ labels().preview }}</button>
        @if (answers().size) {
          <button type="button" [disabled]="disabled() || loading()" (click)="clearAnswers()">{{ labels().reset }}</button>
        }
        @if (loading()) { <p role="status">{{ labels().working }}</p> }
        @if (failed()) { <p role="alert">{{ labels().failed }}</p> }
        @if (currentResult(); as result) {
          @if (result.reachedFields.length) {
            <p>{{ labels().reached }}</p>
            <ol>
              @for (key of result.reachedFields; track key) { <li>{{ questionLabel(key) }}</li> }
            </ol>
          }
          @if (result.error; as error) {
            <p role="status">{{ labels().errors[error] }} {{ result.fieldKey ? questionLabel(result.fieldKey) : '' }}</p>
          } @else if (!result.reachedFields.length) {
            <p role="status">{{ labels().checked }}</p>
          }
        }
      } @else if (booleanQuestions().length) {
        <label>{{ labels().question }}
          <select [disabled]="disabled()" [value]="source()" (change)="source.set($any($event.target).value)">
            <option value="">{{ labels().select }}</option>
            @for (field of booleanQuestions(); track field.fieldKey) {
              <option [value]="field.fieldKey">{{ questionLabel(field.fieldKey) }}</option>
            }
          </select>
        </label>
        <label>{{ labels().when }}
          <select [disabled]="disabled()" [value]="finishOn() ? 'true' : 'false'" (change)="finishOn.set($any($event.target).value === 'true')">
            <option value="true">{{ labels().yes }}</option>
            <option value="false">{{ labels().no }}</option>
          </select>
        </label>
        <button type="button" [disabled]="disabled() || !selectedSource()" (click)="saveRule()">{{ labels().save }}</button>
      } @else {
        <p>{{ labels().noSource }}</p>
      }
    </details>
  `,
})
export class AqWorkspaceBranchPreview {
  readonly formId = input.required<string>();
  readonly revision = input.required<number>();
  readonly fields = input.required<SurveyField[]>();
  readonly rules = input.required<readonly AqDraftBranchRule[]>();
  readonly disabled = input(false);
  readonly save = output<readonly AqDraftBranchRule[] | null>();
  readonly accessLost = output<HttpErrorResponse>();

  private readonly i18n = inject(I18nService);
  private readonly api = inject(AqApi);
  private readonly destroy = inject(DestroyRef);
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  protected readonly booleanQuestions = computed(() => this.fields().filter(field => field.type === 'boolean'));
  private readonly context = computed(() => ({ formId: this.formId(), revision: this.revision() }));
  protected readonly source = linkedSignal({ source: this.context, computation: () => '' });
  protected readonly selectedSource = computed(() => this.booleanQuestions().find(field => field.fieldKey === this.source()));
  protected readonly finishOn = linkedSignal({ source: this.context, computation: () => true });
  protected readonly confirmClear = linkedSignal({ source: this.context, computation: () => false });
  protected readonly answers = linkedSignal({ source: this.context, computation: () => new Map<string, AnswerValue>() });
  protected readonly loading = linkedSignal({ source: this.context, computation: () => false });
  protected readonly failed = linkedSignal({ source: this.context, computation: () => false });
  private readonly result = linkedSignal({
    source: this.context, computation: (): BranchPreview | null => null,
  });
  protected readonly currentResult = computed(() => {
    const result = this.result();
    return !this.disabled() && result?.draftRevision === this.revision() ? result : null;
  });

  protected questionLabel(key: string): string {
    const field = this.fields().find(item => item.fieldKey === key);
    return field?.constraints?.labelTranslations?.[this.i18n.locale()] ?? field?.label ?? key;
  }

  protected answer(key: string, value: AnswerValue): void {
    const values = new Map(this.answers());
    if (hasSurveyAnswer(value)) values.set(key, value);
    else values.delete(key);
    this.answers.set(values);
    this.result.set(null);
    this.failed.set(false);
  }

  protected clearAnswers(): void {
    this.answers.set(new Map());
    this.result.set(null);
    this.failed.set(false);
  }

  protected saveRule(): void {
    const field = this.selectedSource();
    if (this.disabled() || this.rules().length || !field) return;
    this.save.emit([{ fieldKey: field.fieldKey, transitions: [{
      condition: { kind: 'comparison', fieldKey: field.fieldKey, comparison: 'equal', operand: this.finishOn() },
      destination: { kind: 'complete' },
    }] }]);
  }

  protected clearRules(): void {
    if (this.disabled() || !this.confirmClear()) return;
    this.confirmClear.set(false);
    this.save.emit(null);
  }

  protected preview(): void {
    if (this.disabled() || this.loading() || !this.rules().length) return;
    const context = this.context();
    const answers = [...this.answers()].map(([fieldKey, value]) => ({ fieldKey, value }));
    this.result.set(null);
    this.loading.set(true);
    this.failed.set(false);
    this.api.command<BranchPreview>('POST', 'forms/' + aqSegment(context.formId) + '/question-draft/branch-preview', {
      expectedDraftRevision: context.revision, ...(answers.length ? { answers } : {}),
    }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: result => {
        if (this.context() !== context) return;
        this.loading.set(false);
        if (result.draftRevision === context.revision) this.result.set(result);
      },
      error: error => {
        if (this.context() !== context) return;
        this.loading.set(false);
        if (error instanceof HttpErrorResponse && [401, 403, 404, 409].includes(error.status)) this.accessLost.emit(error);
        else this.failed.set(true);
      },
    });
  }
}
