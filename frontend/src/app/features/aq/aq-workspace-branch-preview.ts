import { Component, DestroyRef, computed, inject, input, linkedSignal, output } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { I18nService } from '../../core/i18n/i18n.service';
import { type AnswerValue, AqApi, type SurveyField, aqSegment } from './aq-api';
import { AqSurveyQuestion } from './aq-survey-question';
import { hasSurveyAnswer, surveyPages } from './aq-survey-pages';

const numericComparisons = ['equal', 'notEqual', 'lessThan', 'atMost', 'greaterThan', 'atLeast'] as const;
type NumericComparison = typeof numericComparisons[number];
const stringComparisons = ['equal', 'notEqual'] as const;
const defaultTextComparisonLimit = 1_000;
type StringComparison = typeof stringComparisons[number];

type PresenceComparison = 'isPresent' | 'isAbsent';
type RuleConditionMode = 'compare' | PresenceComparison;

interface PresencePredicate { comparison: PresenceComparison }
interface ScalarPredicate { comparison: StringComparison | 'containsOption'; operand: boolean | string }
type ReplacementPredicate = PresencePredicate | ScalarPredicate;
type EditablePredicate = ReplacementPredicate | { comparison: NumericComparison; operand: number };

function samePredicate(left: ReplacementPredicate, right: ReplacementPredicate): boolean {
  return left.comparison === right.comparison &&
    ('operand' in left ? 'operand' in right && left.operand === right.operand : !('operand' in right));
}

function canCompareValue(field: SurveyField): boolean {
  return ['boolean', 'number', 'scale'].includes(field.type) ||
    ((field.type === 'singleChoice' || field.type === 'multipleChoice') && Boolean(field.options?.length));
}

function stringOperand(field: SurveyField | undefined, value: string): string | undefined {
  const bounds = field?.constraints;
  if (field?.type === 'text') {
    // A textarea cannot round-trip carriage returns from a stored comparison.
    return !value.includes('\r') && /[^\p{White_Space}]/u.test(value) &&
      value.length >= (bounds?.minLength ?? 0) && value.length <= (bounds?.maxLength ?? defaultTextComparisonLimit)
      ? value : undefined;
  }
  if (field?.type !== 'date' || !/^\d{4}-\d{2}-\d{2}$/u.test(value) || value.startsWith('0000-') ||
      (bounds?.minimumDate && value < bounds.minimumDate) || (bounds?.maximumDate && value > bounds.maximumDate)) {
    return undefined;
  }
  const date = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : undefined;
}

function numericOperand(raw: string): number | undefined {
  const match = /^(-?)([0-9]*)(?:\.([0-9]+))?$/.exec(raw);
  if (!match) return undefined;
  const [, sign, integer, fraction = ''] = match;
  if (!integer && !fraction) return undefined;
  const significantInteger = integer.replace(/^0+/, '');
  const significantFraction = fraction.replace(/0+$/, '');
  const value = Number(raw);
  if (Math.abs(value) > Number.MAX_SAFE_INTEGER || significantFraction.length > 28) return undefined;
  if (!significantInteger && !significantFraction) return 0;
  const canonical = sign + (significantInteger || '0') + (significantFraction ? '.' + significantFraction : '');
  // JSON writes the shortest decimal representation of a double, sometimes with an exponent.
  const encoded = value.toString();
  const exponent = /^(-?)([1-9])(?:\.([0-9]+))?e-([0-9]+)$/.exec(encoded);
  if (!exponent) return encoded === canonical ? value : undefined;
  const [, encodedSign, first, rest = '', places] = exponent;
  const expanded = encodedSign + '0.' + '0'.repeat(Number(places) - 1) + first + rest;
  return expanded === canonical ? value : undefined;
}

type BranchDestination = { kind: 'complete' } | { kind: 'question' | 'section'; key: string };

interface DestinationOption {
  id: string;
  destination: BranchDestination;
  label: string;
}

export interface AqDraftBranchRule {
  fieldKey: string;
  transitions: readonly { condition: unknown; destination: BranchDestination }[];
  fallback?: BranchDestination | null;
}

interface SimpleSavedRule {
  field: SurveyField;
  predicate: ReplacementPredicate;
  destinationId: string;
}

interface RuleReplacement {
  revision: number;
  original: SimpleSavedRule;
  predicate: ReplacementPredicate;
  destinationId: string;
  destinations: readonly DestinationOption[];
  submitted: boolean;
}

interface BranchPreview {
  draftRevision: number;
  reachedFields: string[];
  error?: 'required' | 'invalid' | 'outsidePath' | 'empty';
  fieldKey?: string;
}

const copy = {
  en: {
    heading: 'Draft branching', noSource: 'Add a question to create a rule.', reset: 'Clear sample answers', note: 'Preview uses the saved revision. Clear saved rules before publishing this form.',
    source: 'Rules after', question: 'Branch question', when: 'When the answer is',
    condition: 'Branch condition', compare: 'Compare a value', isPresent: 'Answered', isAbsent: 'Unanswered',
    includes: 'When the answer includes', selectOption: 'Select an option', destination: 'Go to', finish: 'Finish',
    comparison: 'Compare the answer', threshold: 'Comparison value', invalidThreshold: 'Enter a decimal value using a period, within ±9,007,199,254,740,991 and without rounding.',
    comparisonText: 'Exact comparison text', invalidText: 'Enter nonblank text within the question’s length limits.',
    date: 'Comparison date', invalidDate: 'Enter a date within the question’s allowed range.',
    numeric: { equal: 'Equals', notEqual: 'Does not equal', lessThan: 'Less than', atMost: 'At most', greaterThan: 'Greater than', atLeast: 'At least' },
    laterQuestion: 'Question', laterSection: 'Section', yes: 'Yes', no: 'No',
    select: 'Select a question', save: 'Save rule', edit: 'Edit saved rule', replace: 'Save rule changes',
    staleEdit: 'The saved draft changed. Cancel this edit and review the latest rule before replacing it.', clear: 'Clear saved rules', confirm: 'Confirm clearing rules',
    cancel: 'Cancel', preview: 'Preview saved rules', answers: 'Enter sample answers to preview a response path.',
    working: 'Previewing…', checked: 'The saved rules are valid.', reached: 'Questions reached',
    failed: 'The saved rules could not be previewed.',
    errors: {
      required: 'A reached question needs an answer.', invalid: 'Check the answer for this question.',
      outsidePath: 'Remove the answer to this question because the path skips it.', empty: 'Enter a sample answer.',
    },
  },
  ja: {
    heading: '下書きの分岐', noSource: 'ルールを作成するには設問を追加してください。', reset: '回答例を消去', note: '保存済みの版をプレビューします。このフォームを公開する前に、保存済みのルールを消去してください。',
    source: '分岐元', question: '分岐元の設問', when: '回答が次の場合',
    condition: '分岐条件', compare: '値を比較する', isPresent: '回答あり', isAbsent: '未回答',
    includes: '回答に次の選択肢を含む場合', selectOption: '選択肢を選択', destination: '移動先', finish: '終了',
    comparison: '回答の比較方法', threshold: '比較する値', invalidThreshold: '小数点にはピリオドを使い、±9,007,199,254,740,991 の範囲で丸めずに扱える数値を入力してください。',
    comparisonText: '完全一致の比較テキスト', invalidText: '設問で指定された文字数の範囲内で、空白以外の文字を入力してください。',
    date: '比較する日付', invalidDate: '設問で指定された範囲内の日付を入力してください。',
    numeric: { equal: '等しい', notEqual: '等しくない', lessThan: '未満', atMost: '以下', greaterThan: 'より大きい', atLeast: '以上' },
    laterQuestion: '設問', laterSection: 'セクション', yes: 'はい', no: 'いいえ',
    select: '設問を選択', save: 'ルールを保存', edit: '保存済みのルールを編集', replace: 'ルールの変更を保存',
    staleEdit: '保存済みの下書きが変更されました。この編集をキャンセルし、最新のルールを確認してください。', clear: '保存済みのルールを消去', confirm: 'ルールの消去を確定',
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
            <li>
              {{ labels().source }} {{ questionLabel(rule.fieldKey) }}
              @if (rule.transitions.length === 1 && !rule.fallback) {
                @if (savedPresence(rule); as presence) { <span> · {{ labels()[presence] }}</span> }
                <span> · {{ destinationLabel(rule.transitions[0].destination) }}</span>
              }
            </li>
          }
        </ul>
        @if (savedSimpleRule() && !replacement() && !confirmClear()) {
          <button type="button" [disabled]="disabled() || loading()" (click)="editSavedRule()">{{ labels().edit }}</button>
        }
        @if (confirmClear()) {
          <button type="button" [disabled]="disabled()" (click)="clearRules()">{{ labels().confirm }}</button>
          <button type="button" (click)="confirmClear.set(false)">{{ labels().cancel }}</button>
        } @else {
          <button type="button" [disabled]="disabled() || !!replacement()" (click)="confirmClear.set(true)">{{ labels().clear }}</button>
        }
        <p>{{ labels().answers }}</p>
        @for (field of fields(); track field.fieldKey; let index = $index) {
          <app-aq-survey-question identifierPrefix="aq-branch-preview" [field]="field" [index]="index"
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
      } @else if (fields().length && !replacement()) {
        <label>{{ labels().question }}
          <select [disabled]="disabled()" [value]="source()" (change)="source.set($any($event.target).value)">
            <option value="">{{ labels().select }}</option>
            @for (field of fields(); track field.fieldKey) {
              <option [value]="field.fieldKey">{{ questionLabel(field.fieldKey) }}</option>
            }
          </select>
        </label>
        @let selected = selectedSource();
        @if (selected) {
          <fieldset [disabled]="disabled()">
            <legend>{{ labels().condition }}</legend>
            @for (mode of conditionModes(); track mode) {
              <label><input type="radio" [name]="'aq-branch-condition-' + formId()" [value]="mode" [checked]="conditionMode() === mode"
                (change)="setConditionMode(mode)"> {{ labels()[mode] }}</label>
            }
          </fieldset>
        }
        @if (!selected || conditionMode() === 'compare') {
          @if (!selected || selected.type === 'boolean') {
            <label>{{ labels().when }}
              <select [disabled]="disabled() || !selected" [value]="booleanAnswer() ? 'true' : 'false'"
                (change)="booleanAnswer.set($any($event.target).value === 'true')">
                <option value="true">{{ labels().yes }}</option>
                <option value="false">{{ labels().no }}</option>
              </select>
            </label>
          } @else if (selected.type === 'number' || selected.type === 'scale') {
            <label>{{ labels().comparison }}
              <select #comparisonSelect [disabled]="disabled()"
                [value]="numericComparison()" (change)="setNumericComparison(comparisonSelect.value)">
                @for (comparison of comparisons; track comparison) {
                  <option [value]="comparison">{{ labels().numeric[comparison] }}</option>
                }
              </select>
            </label>
            <label>{{ labels().threshold }}
              <input #thresholdInput type="text" inputmode="decimal" maxlength="64" [disabled]="disabled()"
                [value]="threshold()" [attr.aria-invalid]="invalidThreshold() || null"
                (input)="threshold.set(thresholdInput.value)">
            </label>
            @if (invalidThreshold()) { <p role="status">{{ labels().invalidThreshold }}</p> }
          } @else if (selected.type === 'date' || selected.type === 'text') {
            <label>{{ labels().comparison }}
              <select #stringSelect [disabled]="disabled()"
                [value]="stringComparison()" (change)="setStringComparison(stringSelect.value)">
                @for (comparison of stringOptions; track comparison) {
                  <option [value]="comparison">{{ labels().numeric[comparison] }}</option>
                }
              </select>
            </label>
            @if (selected.type === 'date') {
              <label>{{ labels().date }}
                <input #dateInput type="date" [disabled]="disabled()"
                  [value]="comparisonDate()" [attr.min]="selected.constraints?.minimumDate"
                  [attr.max]="selected.constraints?.maximumDate" [attr.aria-invalid]="invalidDate() || null" (input)="comparisonDate.set(dateInput.value)">
              </label>
              @if (invalidDate()) { <p role="status">{{ labels().invalidDate }}</p> }
            } @else {
              <label>{{ labels().comparisonText }}
                <textarea #textInput rows="2" [disabled]="disabled()"
                  [value]="comparisonText()" [attr.minlength]="selected.constraints?.minLength"
                  [attr.maxlength]="textComparisonLimit()" [attr.aria-invalid]="invalidText() || null" (input)="comparisonText.set(textInput.value)"></textarea>
              </label>
              @if (invalidText()) { <p role="status">{{ labels().invalidText }}</p> }
            }
          } @else {
            <label>{{ selected.type === 'multipleChoice' ? labels().includes : labels().when }}
              <select [disabled]="disabled()" [value]="choiceOption()" (change)="choiceOption.set($any($event.target).value)">
                <option value="">{{ labels().selectOption }}</option>
                @for (option of selected.options ?? []; track option.optionKey) {
                  <option [value]="option.optionKey">{{ option.labelTranslations?.[i18n.locale()] ?? option.label }}</option>
                }
              </select>
            </label>
          }
        }
        <label>{{ labels().destination }}
          <select [disabled]="disabled() || !selectedSource()" [value]="destinationId()"
            (change)="destinationId.set($any($event.target).value)">
            @for (option of destinations(); track option.id) {
              <option [value]="option.id">{{ option.label }}</option>
            }
          </select>
        </label>
        <button type="button" [disabled]="disabled() || !selectedPredicate() || !selectedDestination()" (click)="saveRule()">{{ labels().save }}</button>
      } @else if (!replacement()) {
        <p>{{ labels().noSource }}</p>
      }
      @if (replacement(); as edit) {
        <p>{{ labels().source }} {{ edit.original.field.constraints?.labelTranslations?.[i18n.locale()] ?? edit.original.field.label }}</p>
        <fieldset data-testid="aq-saved-rule-editor" [disabled]="disabled() || staleReplacement() || loading()">
          @if (presenceReplacementModes().length) {
            <label>{{ labels().condition }}
              <select #editPresence (change)="setReplacementPresence(editPresence.value)">
                @for (mode of presenceReplacementModes(); track mode) {
                  <option [value]="mode" [selected]="mode === edit.predicate.comparison">{{ labels()[mode] }}</option>
                }
              </select>
            </label>
          } @else if (edit.original.field.type === 'boolean') {
            <label>{{ labels().when }}
              <select #editBoolean (change)="setReplacementOperand(editBoolean.value === 'true')">
                <option value="true" [selected]="'operand' in edit.predicate && edit.predicate.operand === true">{{ labels().yes }}</option>
                <option value="false" [selected]="'operand' in edit.predicate && edit.predicate.operand === false">{{ labels().no }}</option>
              </select>
            </label>
          } @else if (edit.original.field.type === 'text' || edit.original.field.type === 'date') {
            <label>{{ labels().comparison }}
              <select #editComparison (change)="setReplacementStringComparison(editComparison.value)">
                @for (option of stringOptions; track option) {
                  <option [value]="option" [selected]="option === edit.predicate.comparison">{{ labels().numeric[option] }}</option>
                }
              </select>
            </label>
            @let operand = 'operand' in edit.predicate ? edit.predicate.operand.toString() : '';
            @if (edit.original.field.type === 'date') {
              <label>{{ labels().date }}
                <input #editDate type="date" [value]="operand"
                  [attr.min]="edit.original.field.constraints?.minimumDate" [attr.max]="edit.original.field.constraints?.maximumDate"
                  [attr.aria-invalid]="!validReplacement() || null" (input)="setReplacementOperand(editDate.value)">
              </label>
              @if (operand && !validReplacement()) { <p>{{ labels().invalidDate }}</p> }
            } @else {
              <label>{{ labels().comparisonText }}
                <textarea #editText rows="2" [value]="operand"
                  [attr.minlength]="edit.original.field.constraints?.minLength"
                  [attr.maxlength]="edit.original.field.constraints?.maxLength ?? textLimit"
                  [attr.aria-invalid]="!validReplacement() || null" (input)="setReplacementOperand(editText.value)"></textarea>
              </label>
              @if (operand && !validReplacement()) { <p>{{ labels().invalidText }}</p> }
            }
          } @else {
            <label>{{ edit.original.predicate.comparison === 'containsOption' ? labels().includes : labels().when }}
              <select #editChoice (change)="setReplacementOperand(editChoice.value)">
                @for (option of edit.original.field.options ?? []; track option.optionKey) {
                  <option [value]="option.optionKey" [selected]="'operand' in edit.predicate && option.optionKey === edit.predicate.operand">{{ option.labelTranslations?.[i18n.locale()] ?? option.label }}</option>
                }
              </select>
            </label>
          }
          <label>{{ labels().destination }}
            <select #editDestination (change)="setReplacementDestination(editDestination.value)">
              @for (option of edit.destinations; track option.id) {
                <option [value]="option.id" [selected]="option.id === edit.destinationId">{{ destinationLabel(option.destination) }}</option>
              }
            </select>
          </label>
          <button type="button" [disabled]="!replacementChanged() || !validReplacement()"
            (click)="replaceSavedRule()">{{ labels().replace }}</button>
        </fieldset>
        @if (staleReplacement()) { <p role="status">{{ labels().staleEdit }}</p> }
        <button type="button" (click)="replacement.set(null)">{{ labels().cancel }}</button>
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

  protected readonly i18n = inject(I18nService);
  private readonly api = inject(AqApi);
  private readonly destroy = inject(DestroyRef);
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  private readonly context = computed(() => ({ formId: this.formId(), revision: this.revision() }));
  protected readonly source = linkedSignal({ source: this.context, computation: () => '' });
  protected readonly selectedSource = computed(() => this.fields().find(field => field.fieldKey === this.source()));
  private readonly ruleSource = computed(() => ({ context: this.context(), source: this.source() }));
  protected readonly conditionModes = computed<RuleConditionMode[]>(() => {
    const field = this.selectedSource();
    if (!field) return [];
    const modes: RuleConditionMode[] = (field.type === 'date' || field.type === 'text') ? ['isPresent', 'compare']
      : canCompareValue(field) ? ['compare', 'isPresent'] : ['isPresent'];
    if (!field.required) modes.push('isAbsent');
    return modes;
  });
  protected readonly conditionMode = linkedSignal({
    source: this.conditionModes, computation: modes => modes[0] ?? 'compare',
  });
  protected readonly destinationId = linkedSignal({ source: this.ruleSource, computation: () => 'complete' });
  protected readonly destinations = computed(() => this.destinationOptions(this.selectedSource()));
  protected readonly selectedDestination = computed(() => this.destinations().find(option => option.id === this.destinationId()));
  protected readonly booleanAnswer = linkedSignal({ source: this.context, computation: () => true });
  protected readonly choiceOption = linkedSignal({ source: this.ruleSource, computation: () => '' });
  protected readonly comparisons = numericComparisons;
  protected readonly numericComparison = linkedSignal({ source: this.ruleSource, computation: (): NumericComparison => 'equal' });
  protected readonly threshold = linkedSignal({ source: this.ruleSource, computation: () => '' });
  private readonly thresholdOperand = computed(() => numericOperand(this.threshold()));
  protected readonly invalidThreshold = computed(() => Boolean(this.threshold()) && this.thresholdOperand() === undefined);
  protected readonly stringOptions = stringComparisons;
  protected readonly stringComparison = linkedSignal({ source: this.ruleSource, computation: (): StringComparison => 'equal' });
  protected readonly comparisonDate = linkedSignal({ source: this.ruleSource, computation: () => '' });
  private readonly dateOperand = computed(() => stringOperand(this.selectedSource(), this.comparisonDate()));
  protected readonly invalidDate = computed(() => Boolean(this.comparisonDate()) && this.dateOperand() === undefined);
  protected readonly comparisonText = linkedSignal({ source: this.ruleSource, computation: () => '' });
  protected readonly textLimit = defaultTextComparisonLimit;
  protected readonly textComparisonLimit = computed(() => this.selectedSource()?.constraints?.maxLength ?? this.textLimit);
  private readonly textOperand = computed(() => stringOperand(this.selectedSource(), this.comparisonText()));
  protected readonly invalidText = computed(() => Boolean(this.comparisonText()) && this.textOperand() === undefined);
  protected readonly selectedPredicate = computed<EditablePredicate | undefined>(() => {
    const field = this.selectedSource();
    const mode = this.conditionMode();
    if (!field || !this.conditionModes().includes(mode)) return undefined;
    if (mode !== 'compare') return { comparison: mode };
    if (field.type === 'boolean') return { comparison: 'equal', operand: this.booleanAnswer() };
    if (field.type === 'number' || field.type === 'scale') {
      const operand = this.thresholdOperand();
      return operand === undefined ? undefined : { comparison: this.numericComparison(), operand };
    }
    if (field.type === 'date') {
      const operand = this.dateOperand();
      return operand === undefined ? undefined : { comparison: this.stringComparison(), operand };
    }
    if (field.type === 'text') {
      const operand = this.textOperand();
      return operand === undefined ? undefined : { comparison: this.stringComparison(), operand };
    }
    const key = this.choiceOption();
    if (!field.options?.some(option => option.optionKey === key)) return undefined;
    return { comparison: field.type === 'multipleChoice' ? 'containsOption' : 'equal', operand: key };
  });
  protected readonly savedSimpleRule = computed<SimpleSavedRule | null>(() => {
    const [rule] = this.rules();
    if (this.rules().length !== 1 || !rule || rule.transitions.length !== 1 || rule.fallback != null ||
        !Object.keys(rule).every(key => key === 'fieldKey' || key === 'transitions' || key === 'fallback')) return null;
    const field = this.fields().find(candidate => candidate.fieldKey === rule.fieldKey);
    if (!field) return null;
    const [transition] = rule.transitions;
    if (Object.keys(transition).length !== 2) return null;
    const { destination } = transition;
    const predicate = this.readReplacementPredicate(rule, field);
    if (!predicate) return null;
    if (!destination || Object.keys(destination).length !== (destination.kind === 'complete' ? 1 : 2)) return null;
    const destinationId = destination.kind === 'complete' ? 'complete' : destination.kind + ':' + destination.key;
    if (!this.destinationOptions(field).some(option => option.id === destinationId)) return null;
    return { field, predicate, destinationId };
  });
  private readonly replacementContext = computed(() => ({
    formId: this.formId(), revision: this.revision(), saved: this.savedSimpleRule(),
  }));
  protected readonly replacement = linkedSignal({
    source: this.replacementContext,
    computation: (current, previous): RuleReplacement | null => {
      const edit = previous?.value;
      if (!edit || current.formId !== previous?.source.formId) return null;
      const {saved} = current;
      if (edit.submitted && current.revision === edit.revision + 1 && saved && saved.field.fieldKey === edit.original.field.fieldKey &&
          samePredicate(saved.predicate, edit.predicate) && saved.destinationId === edit.destinationId) return null;
      return edit;
    },
  });
  protected readonly staleReplacement = computed(() => {
    const edit = this.replacement();
    const saved = this.savedSimpleRule();
    return Boolean(edit) && (edit.revision !== this.revision() || !saved || saved.field.fieldKey !== edit.original.field.fieldKey ||
      !samePredicate(saved.predicate, edit.original.predicate) ||
      saved.destinationId !== edit.original.destinationId);
  });
  protected readonly presenceReplacementModes = computed<PresenceComparison[]>(() => {
    const original = this.replacement()?.original;
    if (!original || 'operand' in original.predicate) return [];
    return original.field.required ? ['isPresent'] : ['isPresent', 'isAbsent'];
  });
  protected readonly replacementChanged = computed(() => {
    const edit = this.replacement();
    return Boolean(edit) && (!samePredicate(edit.predicate, edit.original.predicate) ||
      edit.destinationId !== edit.original.destinationId);
  });
  protected readonly validReplacement = computed(() => {
    const edit = this.replacement();
    return Boolean(edit) && this.validReplacementPredicate(edit.original.field, edit.predicate);
  });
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

  private destinationOptions(source: SurveyField | undefined): DestinationOption[] {
    const options: DestinationOption[] = [{ id: 'complete', destination: { kind: 'complete' }, label: this.labels().finish }];
    if (!source) return options;
    const fields = this.fields();
    const sourceIndex = fields.findIndex(field => field.fieldKey === source.fieldKey);
    if (sourceIndex < 0) return options;
    for (const field of fields.slice(sourceIndex + 1)) {
      const destination = { kind: 'question', key: field.fieldKey } as const;
      options.push({ id: 'question:' + field.fieldKey, destination, label: this.destinationLabel(destination) });
    }
    const seen = new Set<string>();
    for (const { section, start } of surveyPages(fields)) {
      if (!section || seen.has(section.sectionKey)) continue;
      seen.add(section.sectionKey);
      if (start <= sourceIndex) continue;
      const destination = { kind: 'section', key: section.sectionKey } as const;
      options.push({ id: 'section:' + section.sectionKey, destination, label: this.destinationLabel(destination) });
    }
    return options;
  }
  protected editSavedRule(): void {
    const original = this.savedSimpleRule();
    if (!original || this.disabled() || this.loading() || this.replacement() || this.confirmClear()) return;
    this.replacement.set({
      revision: this.revision(), original, predicate: original.predicate, destinationId: original.destinationId,
      destinations: this.destinationOptions(original.field), submitted: false,
    });
  }

  protected setReplacementOperand(operand: boolean | string): void {
    this.replacement.update(edit => edit && 'operand' in edit.predicate
      ? { ...edit, predicate: { ...edit.predicate, operand }, submitted: false } : edit);
  }

  protected setReplacementPresence(value: string): void {
    const comparison = this.presenceReplacementModes().find(mode => mode === value);
    if (comparison) {
      this.replacement.update(edit => edit ? { ...edit, predicate: { comparison }, submitted: false } : null);
    }
  }

  protected setReplacementStringComparison(value: string): void {
    const comparison = stringComparisons.find(option => option === value);
    if (!comparison) return;

    this.replacement.update(edit => edit && 'operand' in edit.predicate
      ? { ...edit, predicate: { ...edit.predicate, comparison }, submitted: false } : edit);
  }

  protected setReplacementDestination(destinationId: string): void {
    this.replacement.update(edit => edit ? { ...edit, destinationId, submitted: false } : null);
  }

  protected replaceSavedRule(): void {
    const edit = this.replacement();
    if (!edit || this.disabled() || this.loading() || this.staleReplacement() || !this.replacementChanged()) return;
    const { field } = edit.original;
    const destination = this.destinationOptions(field).find(option => option.id === edit.destinationId)?.destination;
    if (!destination || !this.validReplacementPredicate(field, edit.predicate)) return;
    this.replacement.set({ ...edit, submitted: true });
    this.save.emit([{ fieldKey: field.fieldKey, transitions: [{
      condition: { kind: 'comparison', fieldKey: field.fieldKey, ...edit.predicate },
      destination,
    }] }]);
  }

  protected setConditionMode(mode: RuleConditionMode): void {
    if (this.conditionModes().includes(mode)) this.conditionMode.set(mode);
  }

  protected savedPresence(rule: AqDraftBranchRule): PresenceComparison | undefined {
    const condition = rule.transitions[0]?.condition;
    if (condition === null || typeof condition !== 'object' || !('kind' in condition) || condition.kind !== 'comparison' ||
        !('fieldKey' in condition) || condition.fieldKey !== rule.fieldKey || !('comparison' in condition) ||
        'operand' in condition || Object.keys(condition).length !== 3) return undefined;
    const { comparison } = condition;
    return comparison === 'isPresent' || comparison === 'isAbsent' ? comparison : undefined;
  }

  private readReplacementPredicate(rule: AqDraftBranchRule, field: SurveyField): ReplacementPredicate | undefined {
    const presence = this.savedPresence(rule);
    if (presence) return presence === 'isAbsent' && field.required ? undefined : { comparison: presence };

    const {condition} = rule.transitions[0];
    if (!condition || typeof condition !== 'object' || !('kind' in condition) || condition.kind !== 'comparison' ||
        !('fieldKey' in condition) || condition.fieldKey !== field.fieldKey || !('comparison' in condition) ||
        !('operand' in condition) || Object.keys(condition).length !== 4) return undefined;
    const { comparison, operand } = condition;
    if ((comparison !== 'equal' && comparison !== 'notEqual' && comparison !== 'containsOption') ||
        (typeof operand !== 'boolean' && typeof operand !== 'string')) return undefined;
    const predicate: ScalarPredicate = { comparison, operand };
    return this.validReplacementPredicate(field, predicate) ? predicate : undefined;
  }

  private validReplacementPredicate(field: SurveyField, predicate: ReplacementPredicate): boolean {
    if (!('operand' in predicate)) return predicate.comparison === 'isPresent' || !field.required;
    if (field.type === 'boolean') return predicate.comparison === 'equal' && typeof predicate.operand === 'boolean';
    if (field.type === 'text' || field.type === 'date') {
      return predicate.comparison !== 'containsOption' && typeof predicate.operand === 'string' &&
        stringOperand(field, predicate.operand) !== undefined;
    }
    return (field.type === 'singleChoice' || field.type === 'multipleChoice') &&
      predicate.comparison === (field.type === 'multipleChoice' ? 'containsOption' : 'equal') &&
      Boolean(field.options?.some(option => option.optionKey === predicate.operand));
  }

  protected setNumericComparison(value: string): void {
    const comparison = numericComparisons.find(option => option === value);
    if (comparison) this.numericComparison.set(comparison);
  }

  protected setStringComparison(value: string): void {
    const comparison = stringComparisons.find(option => option === value);
    if (comparison) this.stringComparison.set(comparison);
  }

  protected questionLabel(key: string): string {
    const field = this.fields().find(item => item.fieldKey === key);
    return field?.constraints?.labelTranslations?.[this.i18n.locale()] ?? field?.label ?? key;
  }

  protected destinationLabel(destination: BranchDestination): string {
    if (destination.kind === 'complete') return this.labels().finish;
    if (destination.kind === 'question') return this.labels().laterQuestion + ' · ' + this.questionLabel(destination.key);
    const section = this.fields().find(field => field.constraints?.section?.sectionKey === destination.key)?.constraints?.section;
    const label = section?.labelTranslations?.[this.i18n.locale()] ?? section?.label ?? destination.key;
    return this.labels().laterSection + ' · ' + label;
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
    const destination = this.selectedDestination();
    const predicate = this.selectedPredicate();
    if (this.disabled() || this.replacement() || this.rules().length || !field || !destination || !predicate) return;
    this.save.emit([{ fieldKey: field.fieldKey, transitions: [{
      condition: { kind: 'comparison', fieldKey: field.fieldKey, ...predicate },
      destination: destination.destination,
    }] }]);
  }

  protected clearRules(): void {
    if (this.disabled() || this.replacement() || !this.confirmClear()) return;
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
