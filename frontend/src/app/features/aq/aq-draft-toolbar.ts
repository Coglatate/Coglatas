import { Component, ElementRef, computed, inject, input, output, viewChild } from '@angular/core';
import { I18nService } from '../../core/i18n/i18n.service';
import type { SurveyField } from './aq-api';
import { aqDraftEditorLabels } from './aq-draft-editor-copy';

@Component({
  selector: 'app-aq-draft-toolbar',
  templateUrl: './aq-draft-toolbar.html',
  styleUrls: ['./aq-page.css', './aq-draft-card.css'],
})
export class AqDraftToolbar {
  readonly questionType = input.required<SurveyField['type']>();
  readonly undoAvailable = input(false);
  readonly redoAvailable = input(false);
  readonly questionLimitReached = input(false);
  readonly sectionLimitReached = input(false);
  readonly canSave = input(false);
  readonly undone = output<void>();
  readonly redone = output<void>();
  readonly typeChanged = output<SurveyField['type']>();
  readonly questionAdded = output<void>();
  readonly sectionAdded = output<void>();
  private readonly i18n = inject(I18nService);
  protected readonly copy = computed(() => aqDraftEditorLabels[this.i18n.locale()]);
  protected readonly types = Object.keys(aqDraftEditorLabels.en.types) as SurveyField['type'][];
  private readonly typePicker = viewChild.required<ElementRef<HTMLSelectElement>>('questionTypePicker');
  private readonly addSectionButton = viewChild.required<ElementRef<HTMLButtonElement>>('addSectionButton');

  focusQuestionType(): void {
    this.typePicker().nativeElement.focus();
  }

  focusAddSection(): void {
    this.addSectionButton().nativeElement.focus();
  }
}
