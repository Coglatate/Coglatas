import { Component, ElementRef, computed, inject, input, output, viewChild } from '@angular/core';
import { LucideArrowDown, LucideArrowUp } from '@lucide/angular';
import { I18nService, type AppLocale } from '../../core/i18n/i18n.service';
import type { SurveySection } from './aq-api';
import { aqDraftEditorLabels } from './aq-draft-editor-copy';
import type { AqDraftMove } from './aq-draft-question-card';

@Component({
  selector: 'app-aq-draft-section-card',
  imports: [LucideArrowDown, LucideArrowUp],
  templateUrl: './aq-draft-section-card.html',
  styleUrls: ['./aq-page.css', './aq-draft-card.css'],
})
export class AqDraftSectionCard {
  readonly section = input.required<SurveySection>();
  readonly position = input.required<number>();
  readonly first = input(false);
  readonly last = input(false);
  readonly used = input(false);
  readonly pendingDeletion = input(false);
  readonly selected = input(false);
  readonly propertiesOpened = output<void>();
  readonly selectedByFocus = output<void>();
  readonly renamed = output<string>();
  readonly translated = output<{ language: AppLocale; label: string }>();
  readonly moved = output<AqDraftMove>();
  readonly removed = output<void>();
  private readonly i18n = inject(I18nService);
  protected readonly copy = computed(() => aqDraftEditorLabels[this.i18n.locale()]);
  protected readonly translationLanguages = ['ja', 'en'] as const;
  private readonly heading = viewChild.required<ElementRef<HTMLHeadingElement>>('sectionHeading');
  private readonly label = viewChild.required<ElementRef<HTMLInputElement>>('sectionLabel');

  focus(): void {
    this.heading().nativeElement.focus();
  }

  focusLabel(): void {
    this.label().nativeElement.focus();
  }
}
