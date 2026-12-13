import { DOCUMENT } from '@angular/common';
import { inject } from '@angular/core';
import type { CanDeactivateFn } from '@angular/router';
import { I18nService } from '../../core/i18n/i18n.service';

export interface AqDraftExitAware {
  hasUnsavedChanges(): boolean;
}

const discardDraft = {
  en: 'Leave this form and discard the unsaved draft changes?',
  ja: '未保存の下書きの変更を破棄して、このフォームから移動しますか？',
} as const;

export const confirmAqDraftExit: CanDeactivateFn<AqDraftExitAware> = editor => {
  if (!editor.hasUnsavedChanges()) return true;

  const document = inject(DOCUMENT);
  const locale = inject(I18nService).locale();
  return document.defaultView?.confirm(discardDraft[locale]) ?? false;
};
