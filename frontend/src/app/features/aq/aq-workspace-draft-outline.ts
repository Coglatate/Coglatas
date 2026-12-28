import { Component, computed, inject, input, output } from '@angular/core';
import { I18nService } from '../../core/i18n/i18n.service';
import type { SurveyField, SurveySection } from './aq-api';

const labels = {
  en: {
    outline: 'Form outline', section: 'Section', unsectioned: 'No section', question: 'Question',
    keyboardHelp: 'Use the Up and Down arrows to move, or Home and End to jump to the first or last entry.',
  },
  ja: {
    outline: 'フォームの構成', section: 'セクション', unsectioned: 'セクションなし', question: '設問',
    keyboardHelp: '上下矢印キーで移動できます。Home キーで最初、End キーで最後の項目に移動します。',
  },
} as const;

interface OutlineQuestion {
  key: string;
  position: number;
  label: string;
}

@Component({
  selector: 'app-aq-workspace-draft-outline',
  template: `
    <details open>
      <summary>{{ copy().outline }}</summary>
      <p id="aq-outline-keyboard-help" class="keyboard-help">{{ copy().keyboardHelp }}</p>
      <nav #outline [attr.aria-label]="copy().outline" aria-describedby="aq-outline-keyboard-help"
        (keydown)="moveFocus($event, outline)">
        @for (group of groups(); track group.key) {
          @if (group.key) {
            <button class="section" type="button" [attr.aria-current]="activeSection() === group.key ? true : null" (click)="sectionSelected.emit(group.key)">
              {{ group.label }}
            </button>
          } @else if (groups().length > 1) {
            <p class="section">{{ group.label }}</p>
          }
          @if (group.questions.length) {
            <ol>
              @for (question of group.questions; track question.key) {
                <li [value]="question.position">
                  <button type="button" [attr.aria-current]="activeQuestion() === question.key ? true : null"
                    (click)="questionSelected.emit(question.key)">{{ question.label }}</button>
                </li>
              }
            </ol>
          }
        }
      </nav>
    </details>
  `,
  styleUrl: './aq-workspace-draft-outline.css',
})
export class AqWorkspaceDraftOutline {
  readonly fields = input.required<readonly SurveyField[]>();
  readonly sections = input.required<readonly SurveySection[]>();
  readonly activeQuestion = input<string>();
  readonly activeSection = input<string>();
  readonly questionSelected = output<string>();
  readonly sectionSelected = output<string>();
  private readonly i18n = inject(I18nService);
  protected readonly copy = computed(() => labels[this.i18n.locale()]);
  protected readonly groups = computed(() => {
    const bySection = new Map<string, OutlineQuestion[]>();
    const sections = this.sections();
    for (const section of sections) bySection.set(section.sectionKey, []);

    const unsectioned: OutlineQuestion[] = [];
    this.fields().forEach((field, index) => {
      const key = field.constraints?.section?.sectionKey ?? '';
      const position = index + 1;
      (bySection.get(key) ?? unsectioned).push({
        key: field.fieldKey,
        label: field.label.trim() || this.copy().question + ' ' + position,
        position,
      });
    });

    const groups = sections.map((section, index) => ({
      key: section.sectionKey,
      label: section.label.trim() || this.copy().section + ' ' + (index + 1),
      questions: bySection.get(section.sectionKey) ?? [],
    }));
    if (unsectioned.length) {
      groups.unshift({ key: '', label: this.copy().unsectioned, questions: unsectioned });
    }
    return groups;
  });

  protected moveFocus(event: KeyboardEvent, outline: HTMLElement): void {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        !(event.target instanceof HTMLButtonElement) ||
        !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;

    const entries = Array.from(outline.querySelectorAll<HTMLButtonElement>('button:enabled'));
    const current = entries.indexOf(event.target);
    if (current < 0) return;

    event.preventDefault();
    switch (event.key) {
      case 'ArrowUp': entries[current - 1]?.focus(); break;
      case 'ArrowDown': entries[current + 1]?.focus(); break;
      case 'Home': entries[0]?.focus(); break;
      case 'End': entries.at(-1)?.focus(); break;
    }
  }
}
