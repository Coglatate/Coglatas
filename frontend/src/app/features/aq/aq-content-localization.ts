import type { AppLocale } from '../../core/i18n/i18n.service';
import type { SurveyLabelTranslations, WorkspaceSurveyLocalizedContent } from './aq-api';

export function localizedSurveyLabel(
  base: string, translations: SurveyLabelTranslations | undefined, locale: AppLocale, defaultLanguage?: AppLocale,
): string {
  return translations?.[locale] ?? (defaultLanguage ? translations?.[defaultLanguage] : undefined) ?? base;
}

export function surveyLabelLanguage(
  translations: SurveyLabelTranslations | undefined, locale: AppLocale, defaultLanguage?: AppLocale,
): AppLocale | undefined {
  return translations?.[locale] ? locale : defaultLanguage;
}

export function publishedSurveyInstructions(
  content: WorkspaceSurveyLocalizedContent | undefined, locale: AppLocale, liveInstructions?: string,
): { text: string; language?: AppLocale } | null {
  if (!content) return liveInstructions ? { text: liveInstructions } : null;
  const translations = { ja: content.instructionsJa, en: content.instructionsEn };
  const translated = translations[locale];
  if (translated) return { text: translated, language: locale };

  const fallback = translations[content.defaultLanguage] ?? content.defaultInstructions;
  return fallback ? { text: fallback, language: content.defaultLanguage } : null;
}
