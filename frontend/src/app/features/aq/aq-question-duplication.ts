import { createCryptographicUuid } from '../../core/security/client-id';
import type { SurveyField } from './aq-api';

export function duplicateSurveyQuestion(fields: SurveyField[], key: string): SurveyField[] {
  const index = fields.findIndex(field => field.fieldKey === key);
  if (index < 0) {return fields;}
  const field = fields[index];
  const duplicate: SurveyField = {
    ...field,
    fieldKey: createCryptographicUuid(),
    ...(field.options ? {
      options: field.options.map(option => ({ ...option, optionKey: createCryptographicUuid() })),
    } : {}),
    ...(field.constraints ? { constraints: { ...field.constraints } } : {}),
  };
  return [...fields.slice(0, index + 1), duplicate, ...fields.slice(index + 1)];
}
