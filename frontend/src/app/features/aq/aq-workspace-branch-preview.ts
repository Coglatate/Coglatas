import { Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, inject, input, linkedSignal, output, viewChild } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { normalizeApiError } from '../../core/api/api-error.adapter';
import type { FrontendApiError } from '../../core/api/api-error.model';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { I18nService } from '../../core/i18n/i18n.service';
import { AnswerValue, AqApi, SurveyField, aqSegment } from './aq-api';
import {
  AqBranchExpressionEditor, type BranchExpression, type BranchGroup, readRoundTripExpression, updateBranchExpression,
} from './aq-branch-expression-editor';
import { BranchLayoutIssue, inspectBranchLayout } from './aq-branch-layout';
import {
  aqNumericComparisons as numericComparisons, branchDecimal, readBranchDecimal, type AqBranchDecimal, type AqNumericComparison,
} from './aq-branch-decimal';
import { AqSurveyQuestion } from './aq-survey-question';
import { hasSurveyAnswer, surveyPages } from './aq-survey-pages';

const stringComparisons = ['equal', 'notEqual'] as const;
const defaultTextComparisonLimit = 1_000;
type StringComparison = typeof stringComparisons[number];

type PresenceComparison = 'isPresent' | 'isAbsent';
type RuleConditionMode = 'compare' | PresenceComparison;

type PresencePredicate = { comparison: PresenceComparison };
type ScalarPredicate = { comparison: StringComparison | 'containsOption'; operand: boolean | string };
type ReplacementPredicate = PresencePredicate | { comparison: AqNumericComparison | 'containsOption'; operand: AqBranchDecimal | boolean | string };

function samePredicate(left: ReplacementPredicate, right: ReplacementPredicate): boolean {
  if (left.comparison !== right.comparison) return false;
  if (!('operand' in left) || !('operand' in right)) return !('operand' in left) && !('operand' in right);
  return typeof left.operand === 'object' && typeof right.operand === 'object'
    ? left.operand.decimal === right.operand.decimal : left.operand === right.operand;
}

function canCompareValue(field: SurveyField): boolean {
  return ['boolean', 'number', 'scale'].includes(field.type) ||
    ((field.type === 'singleChoice' || field.type === 'multipleChoice') && !!field.options?.length);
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

type BranchDestination = { kind: 'complete' } | { kind: 'question' | 'section'; key: string };

interface DestinationOption {
  id: string;
  destination: BranchDestination;
  label: string;
}

function destinationId(destination: BranchDestination | null | undefined): string {
  if (!destination) return '';
  return destination.kind === 'complete' ? 'complete' : destination.kind + ':' + destination.key;
}

export interface AqDraftBranchRule {
  fieldKey: string;
  transitions: readonly { condition: unknown; destination: BranchDestination }[];
  fallback?: BranchDestination | null;
}

interface SimpleSavedRule {
  field: SurveyField;
  index: number;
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

interface ExpressionEdit {
  readonly rule: AqDraftBranchRule;
  readonly index: number;
  readonly original: BranchExpression;
  readonly proposed: BranchExpression;
  readonly target: BranchGroup | null;
  readonly trigger: HTMLButtonElement;
}

interface BranchPreview {
  draftRevision: number;
  reachedFields: string[];
  error?: 'required' | 'invalid' | 'outsidePath' | 'empty';
  fieldKey?: string;
}

const copy = {
  en: {
    expression: 'Edit expression', expressionHeading: 'Condition expression', comparisonQuestion: 'Comparison question',
    addToExpression: 'Add comparison to group', saveExpression: 'Save expression', expressionGroupSelected: 'Choose a comparison below.',
    routes: 'Route map', otherwise: 'Otherwise', next: 'Continue in question order', always: 'Default path',
    all: 'All conditions', any: 'Any condition', unknownCondition: 'Stored condition', containsOption: 'Includes option',
    selectedRoute: 'Show routes after', allRoutes: 'All questions', author: 'Routing rules', previewHeading: 'Test a response path',
    draftRequired: 'Save the question draft to edit and test its routes.', noRoutes: 'Questions follow their current order.',
    editDefault: 'Set default destination', saveDefault: 'Save default destination', removeRoute: 'Remove routing from this question',
    confirmRemove: 'Confirm removal', removeImpact: 'Removing this routing sends respondents to the next question in order.',
    transitionActions: 'Condition actions', moveUp: 'Move condition up', moveDown: 'Move condition down',
    removeCondition: 'Remove condition', confirmConditionRemoval: 'Confirm condition removal',
    conditionRemovalImpact: 'Respondents who match this condition will follow the default path.',
    structureHeading: 'Route checks', invalidProposal: 'The proposed change breaks the question layout.',
    preserveRules: 'This draft contains saved comparisons that require an exact server-side edit.',
    issues: {
      unreachable: 'Unreachable question', missingSource: 'Missing source question', missingDestination: 'Missing destination',
      backward: 'Destination must be later in the form', missingDependency: 'Missing condition question',
      skippedDependency: 'Condition question may be skipped',
    },
    heading: 'Draft branching', noSource: 'Add a question to create a rule.', reset: 'Clear sample answers', note: 'Preview uses the saved revision. Publishing pins these rules to the public survey version.',
    source: 'Rules after', question: 'Branch question', when: 'When the answer is',
    condition: 'Branch condition', compare: 'Compare a value', isPresent: 'Answered', isAbsent: 'Unanswered',
    includes: 'When the answer includes', selectOption: 'Select an option', destination: 'Go to', finish: 'Finish',
    comparison: 'Compare the answer', threshold: 'Comparison value', invalidThreshold: 'Enter a decimal value using a period, with up to 28 decimal places and without rounding.',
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
    expression: '条件式を編集', expressionHeading: '条件式', comparisonQuestion: '比較する設問',
    addToExpression: 'グループに比較条件を追加', saveExpression: '条件式を保存', expressionGroupSelected: '以下で比較条件を選択してください。',
    routes: '経路マップ', otherwise: 'それ以外の場合', next: '設問の順序に沿って進む', always: '既定の経路',
    all: 'すべての条件', any: 'いずれかの条件', unknownCondition: '保存済みの条件', containsOption: '選択肢を含む',
    selectedRoute: '表示する分岐元', allRoutes: 'すべての設問', author: '分岐ルール', previewHeading: '回答経路をテスト',
    draftRequired: '経路を編集してテストするには設問の下書きを保存してください。', noRoutes: '現在の設問の順序に沿って進みます。',
    editDefault: '既定の移動先を設定', saveDefault: '既定の移動先を保存', removeRoute: 'この設問の分岐を削除',
    confirmRemove: '削除を確定', removeImpact: 'この分岐を削除すると、回答者は順序に沿って次の設問へ進みます。',
    transitionActions: '条件の操作', moveUp: '条件を上に移動', moveDown: '条件を下に移動',
    removeCondition: '条件を削除', confirmConditionRemoval: '条件の削除を確定',
    conditionRemovalImpact: 'この条件に一致する回答者は既定の経路に進みます。',
    structureHeading: '経路チェック', invalidProposal: 'この変更は設問の経路構造を壊します。',
    preserveRules: 'この下書きにはサーバー上で正確に編集する必要がある比較条件が保存されています。',
    issues: {
      unreachable: '到達できない設問', missingSource: '分岐元の設問が見つかりません', missingDestination: '移動先が見つかりません',
      backward: '移動先は後続の設問にしてください', missingDependency: '条件の設問が見つかりません',
      skippedDependency: '条件の設問がスキップされる可能性があります',
    },
    heading: '下書きの分岐', noSource: 'ルールを作成するには設問を追加してください。', reset: '回答例を消去', note: '保存済みの版をプレビューします。公開すると、このルールが公開版に固定されます。',
    source: '分岐元', question: '分岐元の設問', when: '回答が次の場合',
    condition: '分岐条件', compare: '値を比較する', isPresent: '回答あり', isAbsent: '未回答',
    includes: '回答に次の選択肢を含む場合', selectOption: '選択肢を選択', destination: '移動先', finish: '終了',
    comparison: '回答の比較方法', threshold: '比較する値', invalidThreshold: '小数点にはピリオドを使い、小数部が28桁以内の、丸めずに扱える数値を入力してください。',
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
  imports: [AqSurveyQuestion, NgTemplateOutlet, AqBranchExpressionEditor],
  templateUrl: './aq-workspace-branch-preview.html',
  styleUrl: './aq-workspace-branch-preview.css',
})
export class AqWorkspaceBranchPreview {
  readonly formId = input.required<string>();
  readonly revision = input.required<number>();
  readonly fields = input.required<SurveyField[]>();
  readonly rules = input.required<readonly AqDraftBranchRule[]>();
  readonly disabled = input(false);
  readonly designer = input(false);
  readonly save = output<readonly AqDraftBranchRule[] | null>();
  readonly accessLost = output<FrontendApiError>();

  protected readonly i18n = inject(I18nService);
  private readonly api = inject(AqApi);
  private readonly destroy = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly expressionHeading = viewChild<ElementRef<HTMLHeadingElement>>('expressionHeading');
  private readonly ruleSourceControl = viewChild<ElementRef<HTMLSelectElement>>('ruleSource');
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  private readonly context = computed(() => ({ formId: this.formId(), revision: this.revision() }));
  protected readonly filterSource = linkedSignal({ source: this.context, computation: () => '' });
  protected readonly pendingRemoval = linkedSignal({ source: this.context, computation: () => '' });
  protected readonly pendingConditionRemoval = linkedSignal({
    source: this.context,
    computation: (): { fieldKey: string; index: number } | null => null,
  });
  protected readonly editingBlocked = computed(() => this.disabled() || this.loading() ||
    !!this.replacement() || !!this.expressionEdit() || this.confirmClear() || !!this.pendingRemoval() || !!this.pendingConditionRemoval());
  protected readonly expressionEdit = linkedSignal({
    source: this.context,
    computation: (): ExpressionEdit | null => null,
  });
  protected readonly expressionChanged = computed(() => {
    const edit = this.expressionEdit();
    return edit !== null && edit.proposed !== edit.original;
  });
  protected readonly expressionStale = computed(() => {
    const edit = this.expressionEdit();
    return edit !== null && this.rulesBySource().get(edit.rule.fieldKey) !== edit.rule;
  });
  protected readonly expressionLabel = (expression: BranchExpression) => this.conditionLabel(expression);
  protected readonly authoringSources = computed(() => {
    const fields = this.fields();
    const edit = this.expressionEdit();
    if (!edit) return fields;
    const index = fields.findIndex(field => field.fieldKey === edit.rule.fieldKey);
    return fields.slice(0, index + 1);
  });
  protected readonly proposedIssues = linkedSignal({ source: this.context, computation: (): BranchLayoutIssue[] => [] });
  protected readonly visibleIssues = computed(() => this.proposedIssues().length
    ? this.proposedIssues()
    : inspectBranchLayout(this.fields(), this.rules()));
  private readonly rulesBySource = computed(() => new Map(this.rules().map(rule => [rule.fieldKey, rule])));
  protected readonly routeNodes = computed(() => this.fields()
    .map((field, position, fields) => {
      const rule = this.rulesBySource().get(field.fieldKey);
      const section = field.constraints?.section;
      const next = fields[position + 1];
      return {
        field, position, rule,
        editableTransitions: this.canRewriteSavedRules() && rule
          ? rule.transitions.map((_, index) => this.editableTransition(rule, index)) : [],
        sectionLabel: section?.labelTranslations?.[this.i18n.locale()] ?? section?.label,
        defaultLabel: rule?.fallback ? this.destinationLabel(rule.fallback)
          : next ? this.destinationLabel({ kind: 'question', key: next.fieldKey }) : this.labels().finish,
      };
    })
    .filter(node => !this.filterSource() || node.field.fieldKey === this.filterSource()));
  protected readonly canRewriteSavedRules = computed(() => this.rules().every(rule =>
    rule.transitions.every(transition => readRoundTripExpression(transition.condition) !== null)));
  private readonly fieldByKey = computed(() => new Map(this.fields().map(field => [field.fieldKey, field])));
  protected readonly source = linkedSignal({ source: this.context, computation: () => '' });
  protected readonly selectedSource = computed(() => this.fieldByKey().get(this.source()));
  private readonly selectedRule = computed(() => this.rulesBySource().get(this.source()));
  protected readonly fallbackId = linkedSignal({
    source: () => ({ source: this.ruleSource(), fallback: this.selectedRule()?.fallback }),
    computation: ({ fallback }) => destinationId(fallback),
  });
  protected readonly fallbackChanged = computed(() => destinationId(this.selectedRule()?.fallback) !== this.fallbackId());
  protected readonly canAppendTransition = computed(() => this.canRewriteSavedRules() && (this.selectedRule()?.transitions.length ?? 0) < 16);
  protected readonly hasPendingTransition = linkedSignal({ source: this.context, computation: () => false });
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
  protected readonly numericComparison = linkedSignal({ source: this.ruleSource, computation: (): AqNumericComparison => 'equal' });
  protected readonly threshold = linkedSignal({ source: this.ruleSource, computation: () => '' });
  private readonly thresholdOperand = computed(() => branchDecimal(this.threshold()));
  protected readonly invalidThreshold = computed(() => !!this.threshold() && this.thresholdOperand() === undefined);
  protected readonly stringOptions = stringComparisons;
  protected readonly stringComparison = linkedSignal({ source: this.ruleSource, computation: (): StringComparison => 'equal' });
  protected readonly comparisonDate = linkedSignal({ source: this.ruleSource, computation: () => '' });
  private readonly dateOperand = computed(() => stringOperand(this.selectedSource(), this.comparisonDate()));
  protected readonly invalidDate = computed(() => !!this.comparisonDate() && this.dateOperand() === undefined);
  protected readonly comparisonText = linkedSignal({ source: this.ruleSource, computation: () => '' });
  protected readonly textLimit = defaultTextComparisonLimit;
  protected readonly textComparisonLimit = computed(() => this.selectedSource()?.constraints?.maxLength ?? this.textLimit);
  private readonly textOperand = computed(() => stringOperand(this.selectedSource(), this.comparisonText()));
  protected readonly invalidText = computed(() => !!this.comparisonText() && this.textOperand() === undefined);
  protected readonly selectedPredicate = computed<ReplacementPredicate | undefined>(() => {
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
    return this.editableTransition(rule, 0);
  });
  private readonly editingRoute = linkedSignal({
    source: () => this.formId(),
    computation: (): { key: string; index: number } | null => null,
  });
  private readonly currentEditableRule = computed(() => {
    const selection = this.editingRoute();
    if (!this.designer() || !selection) return this.savedSimpleRule();
    const rule = this.rulesBySource().get(selection.key);
    return rule ? this.editableTransition(rule, selection.index) : null;
  });
  private readonly replacementContext = computed(() => ({
    formId: this.formId(), revision: this.revision(), saved: this.currentEditableRule(),
  }));
  protected readonly replacement = linkedSignal({
    source: this.replacementContext,
    computation: (current, previous): RuleReplacement | null => {
      const edit = previous?.value;
      if (!edit || current.formId !== previous?.source.formId) return null;
      const saved = current.saved;
      if (edit.submitted && current.revision === edit.revision + 1 && saved && saved.field.fieldKey === edit.original.field.fieldKey &&
          saved.index === edit.original.index &&
          samePredicate(saved.predicate, edit.predicate) && saved.destinationId === edit.destinationId) return null;
      return edit;
    },
  });
  protected readonly staleReplacement = computed(() => {
    const edit = this.replacement();
    const saved = this.currentEditableRule();
    return !!edit && (edit.revision !== this.revision() || !saved || saved.field.fieldKey !== edit.original.field.fieldKey ||
      saved.index !== edit.original.index ||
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
    return !!edit && (!samePredicate(edit.predicate, edit.original.predicate) ||
      edit.destinationId !== edit.original.destinationId);
  });
  protected readonly validReplacement = computed(() => {
    const edit = this.replacement();
    return !!edit && this.validReplacementPredicate(edit.original.field, edit.predicate);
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
  protected editableTransition(rule: AqDraftBranchRule, index: number): SimpleSavedRule | null {
    const field = this.fieldByKey().get(rule.fieldKey);
    const transition = rule.transitions[index];
    if (!field || !transition || Object.keys(transition).length !== 2) return null;
    const { destination } = transition;
    const predicate = this.readReplacementPredicate(transition.condition, field);
    if (!predicate || !destination || Object.keys(destination).length !== (destination.kind === 'complete' ? 1 : 2)) return null;
    const id = destinationId(destination);
    if (!this.destinationOptions(field).some(option => option.id === id)) return null;
    return { field, index, predicate, destinationId: id };
  }

  protected editSavedRule(route?: SimpleSavedRule): void {
    const original = route ?? this.savedSimpleRule();
    if (!original || this.disabled() || this.loading() || this.replacement() || this.confirmClear()) return;
    if (route && (this.editingBlocked() || !this.canRewriteSavedRules())) return;
    this.editingRoute.set(route ? { key: original.field.fieldKey, index: original.index } : null);
    this.replacement.set({
      revision: this.revision(), original, predicate: original.predicate, destinationId: original.destinationId,
      destinations: this.destinationOptions(original.field), submitted: false,
    });
  }

  protected setReplacementOperand(operand: boolean | string | AqBranchDecimal): void {
    this.replacement.update(edit => edit && 'operand' in edit.predicate
      ? { ...edit, predicate: { ...edit.predicate, operand }, submitted: false } : edit);
  }

  protected setReplacementNumericComparison(value: string): void {
    const comparison = numericComparisons.find(option => option === value);
    if (!comparison) return;
    this.replacement.update(edit => edit && 'operand' in edit.predicate && typeof edit.predicate.operand === 'object'
      ? { ...edit, predicate: { comparison, operand: edit.predicate.operand }, submitted: false } : edit);
  }

  protected readonly replacementDecimal = computed(() => {
    const predicate = this.replacement()?.predicate;
    return predicate && 'operand' in predicate && typeof predicate.operand === 'object' ? predicate.operand.decimal : '';
  });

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
    const editing = edit.predicate;
    const predicate = 'operand' in editing && typeof editing.operand === 'object'
      ? { ...editing, operand: branchDecimal(editing.operand.decimal) } : editing;
    const transition = { condition: { kind: 'comparison', fieldKey: field.fieldKey, ...predicate }, destination };
    this.replacement.set({ ...edit, submitted: true });
    if (this.designer()) {
      const rule = this.rulesBySource().get(field.fieldKey);
      if (!rule || !this.canRewriteSavedRules()) return;
      const transitions = rule.transitions.map((item, index) => index === edit.original.index ? transition : item);
      this.saveRoutes(field.fieldKey, { ...rule, transitions });
    } else {
      this.save.emit([{ fieldKey: field.fieldKey, transitions: [transition] }]);
    }
  }

  protected setConditionMode(mode: RuleConditionMode): void {
    if (this.conditionModes().includes(mode)) this.conditionMode.set(mode);
  }

  protected savedPresence(rule: AqDraftBranchRule): PresenceComparison | undefined {
    return this.readPresence(rule.transitions[0]?.condition, rule.fieldKey);
  }

  private readPresence(condition: unknown, fieldKey: string): PresenceComparison | undefined {
    if (condition === null || typeof condition !== 'object' || !('kind' in condition) || condition.kind !== 'comparison' ||
        !('fieldKey' in condition) || condition.fieldKey !== fieldKey || !('comparison' in condition) ||
        'operand' in condition || Object.keys(condition).length !== 3) return undefined;
    const { comparison } = condition;
    return comparison === 'isPresent' || comparison === 'isAbsent' ? comparison : undefined;
  }

  private readReplacementPredicate(condition: unknown, field: SurveyField): ReplacementPredicate | undefined {
    const presence = this.readPresence(condition, field.fieldKey);
    if (presence) return presence === 'isAbsent' && field.required ? undefined : { comparison: presence };

    if (!condition || typeof condition !== 'object' || !('kind' in condition) || condition.kind !== 'comparison' ||
        !('fieldKey' in condition) || condition.fieldKey !== field.fieldKey || !('comparison' in condition) ||
        !('operand' in condition) || Object.keys(condition).length !== 4) return undefined;
    const { comparison, operand } = condition;
    if (field.type === 'number' || field.type === 'scale') {
      const decimal = readBranchDecimal(operand);
      const numeric = numericComparisons.find(option => option === comparison);
      return numeric && decimal ? { comparison: numeric, operand: decimal } : undefined;
    }
    if ((comparison !== 'equal' && comparison !== 'notEqual' && comparison !== 'containsOption') ||
        (typeof operand !== 'boolean' && typeof operand !== 'string')) return undefined;
    const predicate: ScalarPredicate = { comparison, operand };
    return this.validReplacementPredicate(field, predicate) ? predicate : undefined;
  }

  private validReplacementPredicate(field: SurveyField, predicate: ReplacementPredicate): boolean {
    if (!('operand' in predicate)) return predicate.comparison === 'isPresent' || !field.required;
    if (field.type === 'number' || field.type === 'scale') {
      return typeof predicate.operand === 'object' && !!branchDecimal(predicate.operand.decimal);
    }
    if (field.type === 'boolean') return predicate.comparison === 'equal' && typeof predicate.operand === 'boolean';
    if (field.type === 'text' || field.type === 'date') {
      return predicate.comparison !== 'containsOption' && typeof predicate.operand === 'string' &&
        stringOperand(field, predicate.operand) !== undefined;
    }
    return (field.type === 'singleChoice' || field.type === 'multipleChoice') &&
      predicate.comparison === (field.type === 'multipleChoice' ? 'containsOption' : 'equal') &&
      !!field.options?.some(option => option.optionKey === predicate.operand);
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
    const field = this.fieldByKey().get(key);
    return field?.constraints?.labelTranslations?.[this.i18n.locale()] ?? field?.label ?? key;
  }

  protected destinationLabel(destination: BranchDestination): string {
    if (destination.kind === 'complete') return this.labels().finish;
    if (destination.kind === 'question') return this.labels().laterQuestion + ' · ' + this.questionLabel(destination.key);
    const section = this.fields().find(field => field.constraints?.section?.sectionKey === destination.key)?.constraints?.section;
    const label = section?.labelTranslations?.[this.i18n.locale()] ?? section?.label ?? destination.key;
    return this.labels().laterSection + ' · ' + label;
  }

  hasUnsavedChanges(): boolean {
    return this.designer() && (this.replacementChanged() || this.expressionChanged() || this.fallbackChanged() || this.hasPendingTransition());
  }

  protected setSource(key: string): void {
    this.source.set(key);
    this.proposedIssues.set([]);
    this.hasPendingTransition.set(!!key && !this.expressionEdit());
  }

  protected openExpression(rule: AqDraftBranchRule, index: number, trigger: HTMLButtonElement): void {
    if (this.editingBlocked() || !this.canRewriteSavedRules() || this.hasPendingTransition() ||
        this.rulesBySource().get(rule.fieldKey) !== rule) return;
    const expression = readRoundTripExpression(rule.transitions[index]?.condition);
    if (!expression) return;
    this.expressionEdit.set({ rule, index, original: expression, proposed: expression, target: null, trigger });
    this.setSource(rule.fieldKey);
    afterNextRender({ write: () => this.expressionHeading()?.nativeElement.focus() }, { injector: this.injector });
  }

  protected closeExpression(): void {
    const trigger = this.expressionEdit()?.trigger;
    this.expressionEdit.set(null);
    this.setSource('');
    afterNextRender({ write: () => trigger?.focus() }, { injector: this.injector });
  }

  protected updateExpression(proposed: BranchExpression): void {
    if (this.disabled() || this.loading() || this.expressionStale()) return;
    this.proposedIssues.set([]);
    this.expressionEdit.update(edit => edit ? { ...edit, proposed, target: null } : null);
  }

  protected chooseExpressionGroup(target: BranchGroup): void {
    if (this.disabled() || this.loading() || this.expressionStale()) return;
    this.expressionEdit.update(edit => edit ? { ...edit, target } : null);
    afterNextRender({ write: () => this.ruleSourceControl()?.nativeElement.focus() }, { injector: this.injector });
  }

  protected appendComparison(): void {
    const edit = this.expressionEdit();
    const field = this.selectedSource();
    const predicate = this.selectedPredicate();
    if (!edit?.target || !field || !predicate ||
        !this.authoringSources().some(item => item.fieldKey === field.fieldKey)) return;
    const proposed = updateBranchExpression(edit.proposed, edit.target, {
      ...edit.target,
      children: [...edit.target.children, { kind: 'comparison', fieldKey: field.fieldKey, ...predicate }],
    });
    if (proposed) this.updateExpression(proposed);
  }

  protected saveExpression(): void {
    const edit = this.expressionEdit();
    if (!edit || this.disabled() || this.loading() || this.expressionStale() ||
        !this.expressionChanged() || !this.canRewriteSavedRules()) return;
    const rule = edit.rule;
    const transitions = rule.transitions.map((transition, index) => index === edit.index
      ? { ...transition, condition: edit.proposed } : transition);
    this.saveRoutes(rule.fieldKey, { ...rule, transitions });
  }

  protected conditionLabel(condition: unknown): string {
    const copy = this.labels();
    if (!condition || typeof condition !== 'object' || !('kind' in condition)) return copy.unknownCondition;
    if ((condition.kind === 'all' || condition.kind === 'any') &&
        'children' in condition && Array.isArray(condition.children)) {
      const separator = condition.kind === 'all' ? ' ∧ ' : ' ∨ ';
      return copy[condition.kind] + ' (' + condition.children.map(child => this.conditionLabel(child)).join(separator) + ')';
    }
    if (condition.kind !== 'comparison' || !('fieldKey' in condition) || typeof condition.fieldKey !== 'string' ||
        !('comparison' in condition) || typeof condition.comparison !== 'string') return copy.unknownCondition;
    const source = this.questionLabel(condition.fieldKey);
    const comparison = condition.comparison;
    if (comparison === 'isPresent' || comparison === 'isAbsent') return source + ' · ' + copy[comparison];
    const numeric = numericComparisons.find(option => option === comparison);
    const operand = 'operand' in condition ? this.operandLabel(condition.fieldKey, condition.operand) : '';
    if (comparison === 'containsOption') return source + ' · ' + copy.containsOption + ' · ' + operand;
    return numeric ? source + ' · ' + copy.numeric[numeric] + ' · ' + operand : copy.unknownCondition;
  }

  private operandLabel(key: string, operand: unknown): string {
    if (typeof operand === 'boolean') return this.labels()[operand ? 'yes' : 'no'];
    if (typeof operand === 'number') return String(operand);
    if (typeof operand !== 'string') return readBranchDecimal(operand)?.decimal ?? '';
    const option = this.fieldByKey().get(key)?.options?.find(item => item.optionKey === operand);
    return option?.labelTranslations?.[this.i18n.locale()] ?? option?.label ?? operand;
  }

  protected issueLabel(issue: BranchLayoutIssue): string {
    return this.labels().issues[issue.kind] + ' · ' + this.questionLabel(issue.fieldKey) +
      ('relatedKey' in issue ? ' → ' + this.questionLabel(issue.relatedKey) : '');
  }

  protected saveFallback(): void {
    const field = this.selectedSource();
    const fallback = this.destinations().find(option => option.id === this.fallbackId())?.destination;
    if (!field || this.disabled() || this.loading() || !this.fallbackChanged() ||
        (this.fallbackId() && !fallback) || !this.canRewriteSavedRules()) return;
    const transitions = this.selectedRule()?.transitions ?? [];
    this.saveRoutes(field.fieldKey, transitions.length || fallback
      ? { fieldKey: field.fieldKey, transitions, ...(fallback ? { fallback } : {}) } : undefined);
  }

  protected conditionRemovalPending(fieldKey: string, index: number): boolean {
    const pending = this.pendingConditionRemoval();
    return pending?.fieldKey === fieldKey && pending.index === index;
  }

  protected canRemoveCondition(rule: AqDraftBranchRule, index: number): boolean {
    return rule.transitions.every((transition, position) => position === index ||
      readRoundTripExpression(transition.condition) !== null) && this.canRemoveSource(rule.fieldKey);
  }

  protected requestConditionRemoval(rule: AqDraftBranchRule, index: number): void {
    if (this.editingBlocked() || !this.canRemoveCondition(rule, index)) return;
    this.proposedIssues.set([]);
    this.pendingConditionRemoval.set({ fieldKey: rule.fieldKey, index });
  }

  protected removeCondition(rule: AqDraftBranchRule, index: number): void {
    if (this.disabled() || this.loading() || this.replacement() || this.confirmClear() ||
        !this.conditionRemovalPending(rule.fieldKey, index) ||
        this.rulesBySource().get(rule.fieldKey) !== rule || !this.canRemoveCondition(rule, index)) return;
    const transitions = rule.transitions.filter((_, position) => position !== index);
    this.saveRoutes(rule.fieldKey, transitions.length || rule.fallback ? { ...rule, transitions } : undefined);
  }

  protected moveCondition(rule: AqDraftBranchRule, from: number, offset: -1 | 1): void {
    const to = from + offset;
    if (this.editingBlocked() || !this.canRewriteSavedRules() || this.rulesBySource().get(rule.fieldKey) !== rule ||
        from < 0 || from >= rule.transitions.length || to < 0 || to >= rule.transitions.length) return;

    const transitions = [...rule.transitions];
    const [transition] = transitions.splice(from, 1);
    transitions.splice(to, 0, transition);
    this.saveRoutes(rule.fieldKey, { ...rule, transitions });
  }

  protected removeSource(key: string): void {
    if (this.disabled() || this.loading() || this.replacement() ||
        key !== this.pendingRemoval() || !this.canRemoveSource(key)) return;
    this.saveRoutes(key);
  }

  protected canRemoveSource(key: string): boolean {
    return this.rules().every(rule => rule.fieldKey === key ||
      rule.transitions.every(transition => readRoundTripExpression(transition.condition) !== null));
  }

  private saveRoutes(key: string, replacement?: AqDraftBranchRule): void {
    const rules = this.rules().filter(rule => rule.fieldKey !== key);
    if (replacement) rules.push(replacement);
    const issues = inspectBranchLayout(this.fields(), rules);
    this.proposedIssues.set(issues);
    if (issues.length) return;
    this.save.emit(rules.length ? rules : null);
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
    if (this.disabled() || this.loading() || this.replacement() || this.expressionEdit() || !field || !destination || !predicate) return;
    const transition = {
      condition: { kind: 'comparison', fieldKey: field.fieldKey, ...predicate },
      destination: destination.destination,
    };
    if (this.designer()) {
      if (!this.canAppendTransition()) return;
      const rule = this.selectedRule();
      this.saveRoutes(field.fieldKey, {
        ...rule, fieldKey: field.fieldKey, transitions: [...(rule?.transitions ?? []), transition],
      });
    } else if (!this.rules().length) {
      this.save.emit([{ fieldKey: field.fieldKey, transitions: [transition] }]);
    }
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
        const normalized = normalizeApiError(error);
        if ([401, 403, 404, 409].includes(normalized.httpStatus)) this.accessLost.emit(normalized);
        else this.failed.set(true);
      },
    });
  }
}
