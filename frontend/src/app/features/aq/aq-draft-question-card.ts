import { CdkDrag, CdkDragDrop, CdkDragHandle, CdkDropList } from '@angular/cdk/drag-drop';
import { Component, ElementRef, computed, inject, input, output, viewChild } from '@angular/core';
import { LucideArrowDown, LucideArrowUp, LucideCopy, LucideGripVertical, LucideTrash2 } from '@lucide/angular';
import { I18nService, type AppLocale } from '../../core/i18n/i18n.service';
import type { SurveyField } from './aq-api';
import { AqCommonQuestionRow } from './aq-common-question-row';
import { aqDraftEditorLabels } from './aq-draft-editor-copy';

export interface AqDraftMove {
  offset: -1 | 1;
  trigger: HTMLButtonElement;
  opposite: HTMLButtonElement;
}

@Component({
  selector: 'app-aq-draft-question-card',
  imports: [AqCommonQuestionRow, CdkDrag, CdkDragHandle, CdkDropList, LucideArrowDown, LucideArrowUp, LucideCopy, LucideGripVertical, LucideTrash2],
  templateUrl: './aq-draft-question-card.html',
  styleUrls: ['./aq-page.css', './aq-draft-card.css', './aq-draft-question-card.css'],
})
export class AqDraftQuestionCard {
  readonly field = input.required<SurveyField>();
  readonly total = input<number>();
  readonly position = input.required<number>();
  readonly selected = input(false);
  readonly editingBlocked = input(false);
  readonly canMoveUp = input(false);
  readonly canMoveDown = input(false);
  readonly questionLimitReached = input(false);
  readonly referenced = input(false);
  readonly removableOption = input(false);
  readonly propertiesOpened = output<void>();
  readonly selectedByFocus = output<void>();
  readonly questionMoved = output<AqDraftMove>();
  readonly inserted = output<void>();
  readonly duplicated = output<void>();
  readonly removed = output<void>();
  readonly renamed = output<string>();
  readonly translated = output<{ language: AppLocale; label: string }>();
  readonly optionDropped = output<CdkDragDrop<NonNullable<SurveyField['options']>, NonNullable<SurveyField['options']>, string>>();
  readonly optionRenamed = output<{ key: string; label: string }>();
  readonly optionRemoved = output<string>();
  readonly optionMoved = output<AqDraftMove & { key: string }>();
  readonly optionAdded = output<void>();
  readonly optionTranslated = output<{ key: string; language: AppLocale; label: string }>();
  protected readonly i18n = inject(I18nService);
  protected readonly copy = computed(() => aqDraftEditorLabels[this.i18n.locale()]);
  protected readonly translationLanguages = ['ja', 'en'] as const;
  private readonly heading = viewChild.required<ElementRef<HTMLHeadingElement>>('questionHeading');

  focus(): void {
    this.heading().nativeElement.focus();
  }
}
