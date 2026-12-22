import { Component, inject } from '@angular/core';
import { I18nService } from '../../core/i18n/i18n.service';
import { AQ_PUBLIC_COPY } from './aq-public-copy';

@Component({
  selector: 'app-aq-public-language',
  template: `
    <label>
      {{ labels[i18n.locale()].language }}
      <span class="language-select">
        <select (change)="choose($any($event.target).value)">
          @for (locale of i18n.localeOptions; track locale.value) {
            <option [value]="locale.value" [selected]="locale.value === i18n.locale()" [attr.lang]="locale.languageTag">{{ locale.nativeName }}</option>
          }
        </select>
      </span>
    </label>
  `,
  styles: `
    :host { display: block; margin-block-end: .75rem; }
    .language-select { display: inline-block; position: relative; max-inline-size: 100%; }
    .language-select::after {
      border: solid currentColor;
      border-width: 0 2px 2px 0;
      content: '';
      inline-size: .45em;
      block-size: .45em;
      inset-inline-end: .65em;
      inset-block-start: 50%;
      pointer-events: none;
      position: absolute;
      transform: translateY(-75%) rotate(45deg);
    }
    select {
      appearance: none;
      background-color: var(--coglatas-color-bg-control);
      border: 1px solid var(--coglatas-color-border-strong);
      border-radius: .4rem;
      color: inherit;
      font: inherit;
      margin-inline-start: .5rem;
      max-inline-size: 100%;
      min-block-size: 2.75rem;
      padding-inline: .5rem 1.75rem;
    }
    @media (forced-colors: active) {
      select { appearance: auto; padding-inline-end: .5rem; }
      .language-select::after { display: none; }
    }
    select:focus-visible { outline: 2px solid var(--coglatas-color-focus); outline-offset: 3px; }
  `,
})
export class AqPublicLanguage {
  protected readonly i18n = inject(I18nService);
  protected readonly labels = AQ_PUBLIC_COPY;

  protected choose(locale: string): void {
    if (locale === 'ja' || locale === 'en') this.i18n.setLocale(locale);
  }
}
