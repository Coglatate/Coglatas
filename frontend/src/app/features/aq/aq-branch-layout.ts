import type { SurveyField } from './aq-api';
import type { AqDraftBranchRule } from './aq-workspace-branch-preview';

export type BranchLayoutIssue =
  | { kind: 'unreachable' | 'missingSource'; fieldKey: string }
  | { kind: 'missingDestination' | 'backward' | 'missingDependency' | 'skippedDependency'; fieldKey: string; relatedKey: string };

export function inspectBranchLayout(
  fields: readonly SurveyField[], rules: readonly AqDraftBranchRule[],
): BranchLayoutIssue[] {
  const questionPositions = new Map(fields.map((field, position) => [field.fieldKey, position]));
  const sectionPositions = new Map<string, number>();
  for (const [position, field] of fields.entries()) {
    const section = field.constraints?.section?.sectionKey;
    if (section && !sectionPositions.has(section)) sectionPositions.set(section, position);
  }

  const issues: BranchLayoutIssue[] = [];
  const bySource = new Map(rules.map(rule => [rule.fieldKey, rule]));
  for (const rule of rules) {
    if (!questionPositions.has(rule.fieldKey)) issues.push({ kind: 'missingSource', fieldKey: rule.fieldKey });
  }

  // A comparison can use an earlier answer only when every path to its source reaches it.
  const alwaysReached = new Map<number, Set<string>>([[0, new Set()]]);
  for (const [position, field] of fields.entries()) {
    const fieldKey = field.fieldKey;
    const reached = alwaysReached.get(position);
    if (!reached) issues.push({ kind: 'unreachable', fieldKey });
    reached?.add(fieldKey);

    const rule = bySource.get(fieldKey);
    for (const transition of rule?.transitions ?? []) {
      for (const relatedKey of conditionKeys(transition.condition)) {
        if (!questionPositions.has(relatedKey)) issues.push({ kind: 'missingDependency', fieldKey, relatedKey });
        else if (reached && !reached.has(relatedKey)) issues.push({ kind: 'skippedDependency', fieldKey, relatedKey });
      }
    }

    const destinations = [...(rule?.transitions.map(transition => transition.destination) ?? []), rule?.fallback];
    for (const destination of destinations) {
      if (destination?.kind === 'complete') continue;
      const target = !destination ? position + 1
        : (destination.kind === 'question' ? questionPositions : sectionPositions).get(destination.key);
      if (target === undefined && destination) {
        issues.push({ kind: 'missingDestination', fieldKey, relatedKey: destination.key });
      } else if (target !== undefined && target <= position && destination) {
        issues.push({ kind: 'backward', fieldKey, relatedKey: destination.key });
      } else if (reached && target !== undefined && target < fields.length) {
        const previous = alwaysReached.get(target);
        if (previous) {
          for (const key of previous) if (!reached.has(key)) previous.delete(key);
        } else {
          alwaysReached.set(target, new Set(reached));
        }
      }
    }
  }
  return issues;
}

function conditionKeys(condition: unknown): string[] {
  if (!condition || typeof condition !== 'object') return [];
  if ('fieldKey' in condition && typeof condition.fieldKey === 'string') return [condition.fieldKey];
  if ('children' in condition && Array.isArray(condition.children)) {
    return [...new Set(condition.children.flatMap(conditionKeys))];
  }
  return [];
}
