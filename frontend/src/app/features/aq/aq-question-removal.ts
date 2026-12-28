import type { SurveyField } from './aq-api';
import type { AqDraftBranchRule } from './aq-workspace-branch-preview';

export function branchReferencedQuestionKeys(
  fields: readonly SurveyField[], rules: readonly AqDraftBranchRule[],
): ReadonlySet<string> {
  const protectedKeys = new Set<string>();
  if (!rules.length) return protectedKeys;

  const sectionEntries = new Map<string, string>();
  for (const field of fields) {
    const section = field.constraints?.section?.sectionKey;
    if (section && !sectionEntries.has(section)) sectionEntries.set(section, field.fieldKey);
  }

  function protectDestination(destination: AqDraftBranchRule['fallback']): void {
    if (destination?.kind === 'question') {
      protectedKeys.add(destination.key);
    } else if (destination?.kind === 'section') {
      const question = sectionEntries.get(destination.key);
      if (question) protectedKeys.add(question);
    }
  }

  for (const rule of rules) {
    protectedKeys.add(rule.fieldKey);
    protectDestination(rule.fallback);
    for (const transition of rule.transitions) {
      protectDestination(transition.destination);
      collectConditionKeys(transition.condition, protectedKeys);
    }
  }
  return protectedKeys;
}

function collectConditionKeys(condition: unknown, keys: Set<string>): void {
  if (!condition || typeof condition !== 'object') return;
  if ('fieldKey' in condition && typeof condition.fieldKey === 'string') keys.add(condition.fieldKey);
  if ('children' in condition && Array.isArray(condition.children)) {
    for (const child of condition.children) collectConditionKeys(child, keys);
  }
}
