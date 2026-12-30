import type { AnswerValue } from './aq-api';
import { readBranchDecimal, type AqBranchDecimal, type AqNumericComparison } from './aq-branch-decimal';
import { hasSurveyAnswer } from './aq-survey-pages';

type Destination = { kind: 'complete' } | { kind: 'question' | 'section'; key: string };
type Condition =
  | { kind: 'all' | 'any'; children: Condition[] }
  | { kind: 'comparison'; fieldKey: string;
      comparison: AqNumericComparison | 'isPresent' | 'isAbsent' | 'containsOption';
      operand?: string | boolean | AqBranchDecimal };

export interface AqPublicBranchSnapshot {
  version: 1;
  questions: {
    fieldKey: string;
    sectionKey?: string;
    transitions: { condition: Condition; destination: Destination }[];
    fallback?: Destination;
  }[];
}

function numberOrder(answer: number, operand: AqBranchDecimal): number {
  // Match the numeric token JSON.stringify sends, without rounding the stored operand.
  const [, sign, integer, fraction = '', exponent = '0'] =
    /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(answer.toString())!;
  const [targetInteger, targetFraction = ''] = operand.decimal.split('.');
  const scale = fraction.length - Number(exponent);
  const commonScale = Math.max(scale, targetFraction.length);
  const left = BigInt(sign + integer + fraction) * 10n ** BigInt(commonScale - scale);
  const right = BigInt(targetInteger + targetFraction) * 10n ** BigInt(commonScale - targetFraction.length);
  return left === right ? 0 : left < right ? -1 : 1;
}

function matches(condition: Condition, reached: ReadonlyMap<string, AnswerValue | undefined>): boolean {
  if (condition.kind !== 'comparison') {
    return condition.kind === 'all'
      ? condition.children.every(child => matches(child, reached))
      : condition.children.some(child => matches(child, reached));
  }
  if (!reached.has(condition.fieldKey)) return false;
  const answer = reached.get(condition.fieldKey);
  const target = condition.operand;
  if (!hasSurveyAnswer(answer)) return condition.comparison === 'isAbsent';
  if (condition.comparison === 'isPresent') return true;
  if (condition.comparison === 'isAbsent') return false;
  if (condition.comparison === 'containsOption') {
    return typeof target === 'string' && (Array.isArray(answer) ? answer.includes(target) : answer === target);
  }

  const decimal = readBranchDecimal(target);
  const order = typeof answer === 'number' && decimal
    ? numberOrder(answer, decimal)
    : typeof answer === 'string' && typeof target === 'string'
      ? (answer === target ? 0 : answer < target ? -1 : 1)
      : typeof answer === 'boolean' && typeof target === 'boolean'
        ? Number(answer) - Number(target)
        : undefined;
  if (order === undefined) return false;
  switch (condition.comparison) {
    case 'equal': return order === 0;
    case 'notEqual': return order !== 0;
    case 'lessThan': return order < 0;
    case 'atMost': return order <= 0;
    case 'greaterThan': return order > 0;
    case 'atLeast': return order >= 0;
  }
}

export function publicBranchPath(
  snapshot: AqPublicBranchSnapshot, answers: ReadonlyMap<string, AnswerValue>,
): number[] | undefined {
  if (snapshot.version !== 1) return undefined;
  const questions = snapshot.questions;
  const path: number[] = [];
  const reached = new Map<string, AnswerValue | undefined>();
  for (let index = 0; index < questions.length;) {
    const question = questions[index];
    path.push(index);
    reached.set(question.fieldKey, answers.get(question.fieldKey));
    const destination = question.transitions.find(transition => matches(transition.condition, reached))?.destination
      ?? question.fallback;
    if (destination?.kind === 'complete') break;
    const next = destination?.kind === 'question'
      ? questions.findIndex(candidate => candidate.fieldKey === destination.key)
      : destination?.kind === 'section'
        ? questions.findIndex(candidate => candidate.sectionKey === destination.key)
        : index + 1;
    if (next <= index) return undefined;
    index = next;
  }
  return path;
}
