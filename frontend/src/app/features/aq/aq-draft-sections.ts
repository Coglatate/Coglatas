import type { SurveyField, SurveySection } from './aq-api';

type CanvasRow =
  | { kind: 'section'; key: string; index: number; section: SurveySection }
  | { kind: 'question'; key: string; index: number; field: SurveyField };

export function draftCanvasRows(fields: readonly SurveyField[], sections: readonly SurveySection[]): CanvasRow[] {
  const firstQuestion = new Map<string, number>();
  fields.forEach((field, index) => {
    const key = field.constraints?.section?.sectionKey;
    if (key && !firstQuestion.has(key)) firstQuestion.set(key, index);
  });
  const sectionRows = new Map<number, CanvasRow[]>();
  let position = fields.length;
  for (let index = sections.length - 1; index >= 0; index--) {
    const section = sections[index];
    position = firstQuestion.get(section.sectionKey) ?? position;
    const atPosition = sectionRows.get(position) ?? [];
    atPosition.unshift({ kind: 'section', key: 'section:' + section.sectionKey, index, section });
    sectionRows.set(position, atPosition);
  }
  const rows = fields.flatMap<CanvasRow>((field, index) => [
    ...(sectionRows.get(index) ?? []),
    { kind: 'question', key: 'question:' + field.fieldKey, index, field },
  ]);
  rows.push(...(sectionRows.get(fields.length) ?? []));
  return rows;
}

export function orderDraftQuestionsBySection(
  fields: readonly SurveyField[], sections: readonly SurveySection[],
): SurveyField[] {
  const index = new Map(sections.map((section, position) => [section.sectionKey, position]));
  return [...fields].sort((a, b) =>
    (index.get(a.constraints?.section?.sectionKey ?? '') ?? -1) -
    (index.get(b.constraints?.section?.sectionKey ?? '') ?? -1));
}

export function canMoveDraftQuestion(fields: readonly SurveyField[], from: number, destination: number): boolean {
  return !!fields[from] && !!fields[destination] &&
    fields[from].constraints?.section?.sectionKey === fields[destination].constraints?.section?.sectionKey;
}

export function draftSectionsFromFields(fields: readonly SurveyField[]): SurveySection[] {
  const sections = new Map<string, SurveySection>();
  for (const field of fields) {
    const section = field.constraints?.section;
    if (section) sections.set(section.sectionKey, section);
  }
  return Array.from(sections.values());
}
