import { Component, computed, inject, input, output } from '@angular/core';
import { I18nService } from '../../core/i18n/i18n.service';
import { aqDraftEditorLabels } from './aq-draft-editor-copy';

export type AqDraftEditorView = 'questions' | 'design' | 'preview' | 'branching' | 'settings' | 'publication' | 'responses' | 'analytics';

@Component({
  selector: 'app-aq-draft-editor-navigation',
  template: `
    <nav class="aq-editor-views" [attr.aria-label]="copy().navigation">
      @for (view of views(); track view) {
        <button type="button" [attr.aria-pressed]="activeView() === view" (click)="viewSelected.emit(view)">
          {{ copy()[view] }}
        </button>
      }
    </nav>
  `,
  styleUrl: './aq-draft-editor-navigation.css',
})
export class AqDraftEditorNavigation {
  readonly views = input.required<readonly AqDraftEditorView[]>();
  readonly activeView = input.required<AqDraftEditorView>();
  readonly viewSelected = output<AqDraftEditorView>();
  private readonly i18n = inject(I18nService);
  protected readonly copy = computed(() => aqDraftEditorLabels[this.i18n.locale()]);
}
