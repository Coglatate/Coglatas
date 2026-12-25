import { Component, computed, inject, input, output } from '@angular/core';
import { I18nService, type AppLocale } from '../../core/i18n/i18n.service';
import type { AnswerValue, SurveyField, SurveyLabelTranslations } from './aq-api';
import { AQ_PUBLIC_COPY } from './aq-public-copy';
import { localizedSurveyLabel, surveyLabelLanguage } from './aq-content-localization';

@Component({
  selector: 'app-aq-survey-question',
  templateUrl: './aq-survey-question.html',
  styleUrl: './aq-survey-question.css',
})
export class AqSurveyQuestion {
  readonly field = input.required<SurveyField>();
  readonly defaultContentLanguage = input<AppLocale>();
  readonly index = input.required<number>();
  readonly answer = input<AnswerValue>();
  readonly invalid = input(false);
  readonly disabled = input(false);
  readonly identifierPrefix = input('aq');
  readonly answerChanged = output<AnswerValue>();

  private readonly i18n = inject(I18nService);
  protected get copy() { return AQ_PUBLIC_COPY[this.i18n.locale()]; }
  protected readonly controlName = computed(() => this.identifierPrefix() + '-' + this.index());
  protected readonly hintId = computed(() => this.identifierPrefix() + '-field-hints-' + this.index());
  protected readonly hints = computed(() => {
    const field = this.field();
    const rule = field.constraints;
    if (!rule) return [];
    const formatter = new Intl.NumberFormat(this.i18n.locale(), { maximumSignificantDigits: 16 });
    const numeric = (value?: number) => value == null ? undefined : formatter.format(value);
    const hints: [string, string | undefined][] = [];
    switch (field.type) {
      case 'text':
        hints.push([this.copy.minimumCharacters, numeric(rule.minLength)], [this.copy.maximumCharacters, numeric(rule.maxLength)]);
        break;
      case 'number':
      case 'scale':
        hints.push([this.copy.minimumValue, numeric(rule.minimum)], [this.copy.maximumValue, numeric(rule.maximum)],
          [this.copy.valueIncrement, numeric(rule.step)]);
        break;
      case 'date':
        hints.push([this.copy.earliestDate, rule.minimumDate], [this.copy.latestDate, rule.maximumDate]);
        break;
      case 'multipleChoice':
        hints.push([this.copy.minimumChoices, numeric(rule.minChoices)], [this.copy.maximumChoices, numeric(rule.maxChoices)]);
        break;
    }
    return hints.filter(([, value]) => value !== undefined);
  });
  protected readonly describedBy = computed(() => {
    const hints = this.hints().length ? this.hintId() : '';
    const error = this.invalid() ? this.errorId() : '';
    return [hints, error].filter(Boolean).join(' ') || null;
  });
  protected readonly errorId = computed(() => this.identifierPrefix() + '-field-error-' + this.index());
  protected readonly label = computed(() => this.displayLabel(this.field().label, this.field().constraints?.labelTranslations));

  protected displayLabel(label: string, translations?: SurveyLabelTranslations): string {
    return localizedSurveyLabel(label, translations, this.i18n.locale(), this.defaultContentLanguage());
  }

  protected labelLanguage(translations?: SurveyLabelTranslations): string | undefined {
    return surveyLabelLanguage(translations, this.i18n.locale(), this.defaultContentLanguage());
  }

  protected chosen(option: string): boolean {
    const current = this.answer();
    return Array.isArray(current) && current.includes(option);
  }

  protected selectChoice(option: string, selected: boolean): void {
    const current = this.answer();
    const options = new Set(Array.isArray(current) ? current : []);
    if (selected) options.add(option);
    else options.delete(option);
    this.answerChanged.emit([...options]);
  }
}
