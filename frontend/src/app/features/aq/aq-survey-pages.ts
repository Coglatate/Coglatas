import type { AnswerValue, SurveyField, SurveySection } from './aq-api';

interface SurveyPage {
  section?: SurveySection;
  fields: SurveyField[];
  start: number;
}

export function surveyPages(fields: readonly SurveyField[]): SurveyPage[] {
  const pages: SurveyPage[] = [];
  for (const [index, field] of fields.entries()) {
    const section = field.constraints?.section;
    const previous = pages.at(-1);
    if (previous && previous.section?.sectionKey === section?.sectionKey)
      {previous.fields.push(field);}
    else
      {pages.push({ section, fields: [field], start: index });}
  }
  return pages;
}

export function hasSurveyAnswer(value: AnswerValue | undefined): value is AnswerValue {
  if (typeof value === 'string') {return value.trim().length > 0;}
  if (Array.isArray(value)) {return value.length > 0;}
  if (typeof value === 'number') {return Number.isFinite(value);}
  return typeof value === 'boolean';
}

export function validSurveyAnswer(field: SurveyField, value: AnswerValue | undefined): boolean {
  if (!hasSurveyAnswer(value)) {return !field.required;}
  return !Array.isArray(value) || (value.length >= (field.constraints?.minChoices ?? 0) &&
    value.length <= (field.constraints?.maxChoices ?? Number.MAX_SAFE_INTEGER));
}
