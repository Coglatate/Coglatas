import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, input, output } from '@angular/core';
import { I18nService } from '../../core/i18n/i18n.service';
import {
  aqBuiltInThemes, aqThemeContrastFailures, aqThemeFonts, aqThemeRadii, aqThemeSpacing, AqSurveyThemeStyle,
  type AqBuiltInTheme, type AqSurveyTheme,
} from './aq-survey-theme';
import { targetThemeCopy } from './aq-target-theme-copy';

export type CustomDraftTheme = AqSurveyTheme & { mode: 'light' | 'dark' };
export type DraftThemeSelection = AqBuiltInTheme | 'custom' | '';
type DraftThemeStatus = 'unsavedDraftTheme' | 'savedDraftTheme' | 'carryDraftTheme' | 'unsavedCustom' | 'savedCustom';
type ThemeEdit = { [K in keyof CustomDraftTheme]: { key: K; value: CustomDraftTheme[K] } }[keyof CustomDraftTheme];

const editorCopy = {
  en: {
    heading: 'Appearance designer', draftPreview: 'Draft preview', previewQuestion: 'How helpful was the presentation?',
    previewAnswer: 'Your answer', save: 'Save theme and questions', contrast: 'Adjust these color pairs before saving.', assets: 'Published assets and appearance',
  },
  ja: {
    heading: '外観デザイナー', draftPreview: '下書きのプレビュー', previewQuestion: '発表はどのくらい参考になりましたか？',
    previewAnswer: '回答を入力', save: 'テーマと設問を保存', contrast: '保存する前に次の色の組み合わせを調整してください。', assets: '公開中の画像と外観',
  },
} as const;

@Component({
  selector: 'app-aq-target-appearance-designer',
  imports: [AqSurveyThemeStyle, NgTemplateOutlet],
  templateUrl: './aq-target-appearance-designer.html',
  styleUrl: './aq-target-appearance-designer.css',
})
export class AqTargetAppearanceDesigner {
  readonly preset = input.required<DraftThemeSelection>();
  readonly custom = input.required<CustomDraftTheme>();
  readonly draftStatus = input.required<DraftThemeStatus>();
  readonly preview = input<AqSurveyTheme | null>(null);
  readonly pinned = input.required<'loading' | 'unavailable' | { theme: AqSurveyTheme | null }>();
  readonly disabled = input(false);
  readonly showAssets = input(false);
  readonly presetChanged = output<DraftThemeSelection>();
  readonly customChanged = output<ThemeEdit>();
  readonly saved = output<void>();
  protected readonly i18n = inject(I18nService);
  protected readonly copy = computed(() => targetThemeCopy(this.i18n.locale()));
  protected readonly editor = computed(() => editorCopy[this.i18n.locale()]);
  protected readonly themeOptions = Object.keys(aqBuiltInThemes) as AqBuiltInTheme[];
  protected readonly customThemeColors = ['background', 'text', 'actionBackground', 'actionText'] as const;
  protected readonly customThemeFonts = Object.keys(aqThemeFonts) as (keyof typeof aqThemeFonts)[];
  protected readonly customThemeRadii = Object.keys(aqThemeRadii) as (keyof typeof aqThemeRadii)[];
  protected readonly customThemeSpacings = Object.keys(aqThemeSpacing) as (keyof typeof aqThemeSpacing)[];
  protected readonly draftPreview = computed(() => {
    if (this.preset()) return this.preview();
    const current = this.pinned();
    return typeof current === 'object' ? current.theme : null;
  });
  protected readonly previewAvailable = computed(() => this.preset() ? this.preview() !== null : typeof this.pinned() === 'object');
  protected readonly contrastFailures = computed(() => this.preset() === 'custom' ? aqThemeContrastFailures(this.custom()) : []);
  protected readonly needsSave = computed(() => this.draftStatus() === 'unsavedDraftTheme' || this.draftStatus() === 'unsavedCustom');
}
