import { Component, ElementRef, computed, inject, input, output, viewChild } from '@angular/core';
import { I18nService } from '../../core/i18n/i18n.service';
import type { SurveyField, SurveySection } from './aq-api';
import { AqQuestionSettings, type AqQuestionSettingChange } from './aq-question-settings';
import { aqDraftEditorLabels } from './aq-draft-editor-copy';

@Component({
  selector: 'app-aq-draft-inspector',
  imports: [AqQuestionSettings],
  templateUrl: './aq-draft-inspector.html',
  styleUrls: ['./aq-page.css', './aq-draft-card.css'],
})
export class AqDraftInspector {
  readonly question = input<{ field: SurveyField; position: number }>();
  readonly section = input<SurveySection>();
  readonly sections = input.required<readonly SurveySection[]>();
  readonly sectionQuestionCount = input(0);
  readonly editingBlocked = input(false);
  readonly settingsChanged = output<{ key: string; change: AqQuestionSettingChange }>();
  readonly sectionAssigned = output<{ field: SurveyField; sectionKey: string }>();
  readonly questionFocused = output<string>();
  readonly sectionFocused = output<string>();
  protected readonly i18n = inject(I18nService);
  protected readonly copy = computed(() => aqDraftEditorLabels[this.i18n.locale()]);
  private readonly heading = viewChild.required<ElementRef<HTMLHeadingElement>>('heading');

  focus(): void {
    this.heading().nativeElement.focus();
  }
}
