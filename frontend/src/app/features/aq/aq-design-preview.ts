import { Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { I18nService } from '../../core/i18n/i18n.service';
import type { AnswerValue, SurveyField, SurveySection } from './aq-api';
import { AqDescriptionView } from './aq-description-view';
import { maximumAqDescriptionLength } from './aq-description';
import { AqSurveyQuestion } from './aq-survey-question';
import { AQ_PUBLIC_COPY } from './aq-public-copy';
import { surveyPages, validSurveyAnswer } from './aq-survey-pages';
import { aqBuiltInThemes, aqThemeContrastFailures, aqThemeFonts as fonts, aqThemeRadii as radii, aqThemeSpacing as spacing,
  AqSurveyThemeStyle, resolveAqDraftTheme, type AqCustomTheme, type AqDraftAppearance, type AqThemePalette } from './aq-survey-theme';

type Viewport = 'desktop' | 'tablet' | 'phone';
type ColorRole = keyof AqThemePalette;
const presets = {
  ...aqBuiltInThemes,
  dark: { ...aqBuiltInThemes.standard, background: '#0B141D', text: '#D6E1F0', actionBackground: '#0669DF', actionText: '#F2F5FB' },
} as const;
type Preset = keyof typeof presets;
const colors: readonly ColorRole[] = ['background', 'text', 'actionBackground', 'actionText'];
const text = {
  ja: {
    preview: 'フォームの表示をプレビュー', only: '編集中の設問を表示します。プレビューの設定は保存されません。',
    inherit: 'ワークスペースの既定値', custom: 'カスタム', design: 'フォームのデザイン',
    designHint: '保存したデザインは次に公開するバージョンに反映されます。',
    description: '説明文（プレビュー用）',
    descriptionHint: '改行、リスト、強調、HTTPS リンクのラベルをプレビューできます。入力した説明文は保存されません。',
    theme: 'テーマ', standard: '標準', school: '学校', event: 'イベント', business: 'ビジネス', dark: 'ダーク',
    width: '表示幅', desktop: 'デスクトップ', tablet: 'タブレット', phone: 'スマートフォン',
    empty: 'プレビューする設問がありません。', title: 'フォーム', customize: '表示を調整',
    background: '背景色', text: '文字色', actionBackground: '送信ボタンの背景色', actionText: '送信ボタンの文字色',
    font: '書体', coglatas: '標準', systemSans: 'ゴシック', systemSerif: '明朝',
    corners: '角の丸み', none: 'なし', small: '小', medium: '中', large: '大', extraLarge: '特大',
    spacing: '間隔', compact: '狭い', comfortable: '標準', spacious: '広い',
    contrast: '以下の色を調整してください。コントラストが不足しています。',
    contrastDetail: (ratio: string, minimum: string) => `現在 ${ratio}:1、必要 ${minimum}:1`, submit: '送信',
    submitted: 'プレビューの回答を確認しました。', restart: 'プレビューをやり直す',
  },
  en: {
    preview: 'Preview form appearance', only: 'Preview the current draft questions. Preview settings are temporary.',
    inherit: 'Workspace defaults', custom: 'Custom', design: 'Form design',
    designHint: 'Your saved design takes effect in the next published version.',
    description: 'Sample description',
    descriptionHint: 'Preview line breaks, lists, emphasis, and HTTPS link labels. The sample is temporary.',
    theme: 'Theme', standard: 'Standard', school: 'School', event: 'Event', business: 'Business', dark: 'Dark',
    width: 'Width', desktop: 'Desktop', tablet: 'Tablet', phone: 'Phone',
    empty: 'There are no questions to preview.', title: 'Form', customize: 'Customize appearance',
    background: 'Background color', text: 'Text color', actionBackground: 'Submit button background',
    actionText: 'Submit button text', font: 'Font', coglatas: 'Default', systemSans: 'System sans', systemSerif: 'System serif',
    corners: 'Corner radius', none: 'None', small: 'Small', medium: 'Medium', large: 'Large', extraLarge: 'Extra large',
    spacing: 'Spacing', compact: 'Compact', comfortable: 'Comfortable', spacious: 'Spacious',
    contrast: 'Adjust these colors to improve contrast.',
    contrastDetail: (ratio: string, minimum: string) => `Current ${ratio}:1, required ${minimum}:1`, submit: 'Submit',
    submitted: 'Preview response complete.', restart: 'Restart preview',
  },
} as const;


@Component({
  selector: 'app-aq-design-preview',
  imports: [AqDescriptionView, AqSurveyQuestion, AqSurveyThemeStyle],
  templateUrl: './aq-design-preview.html',
  styleUrl: './aq-design-preview.css',
  host: { '[attr.lang]': 'i18n.localeTag()' },
})
export class AqDesignPreview {
  readonly formId = input.required<string>();
  readonly title = input.required<string>();
  readonly persistedDescription = input<string | null>();
  readonly fields = input.required<readonly SurveyField[]>();
  readonly interactive = input(false);
  readonly appearance = input<AqDraftAppearance>();
  readonly inheritedTheme = input<AqCustomTheme | null>(null);
  readonly publishedStylePreview = input(false);
  readonly appearanceBlocked = input(false);
  readonly appearanceChanged = output<AqDraftAppearance>();
  protected readonly editingDesign = computed(() => !!this.appearance() && !!this.inheritedTheme() && !this.publishedStylePreview());
  protected readonly i18n = inject(I18nService);
  protected get copy() { return text[this.i18n.locale()]; }
  protected get navigation() { return AQ_PUBLIC_COPY[this.i18n.locale()]; }
  protected readonly open = signal(false);
  protected readonly responsePages = computed(() => surveyPages(this.fields()));
  protected readonly responsePageIndex = linkedSignal({ source: this.fields, computation: () => 0 });
  protected readonly previewAnswers = linkedSignal({
    source: this.fields, computation: () => new Map<string, AnswerValue>(),
  });
  protected readonly invalidFields = linkedSignal({
    source: this.fields, computation: () => new Set<string>(),
  });
  protected readonly submitted = linkedSignal({ source: this.fields, computation: () => false });
  protected readonly description = linkedSignal({ source: this.formId, computation: () => '' });
  protected readonly visibleDescription = computed(() => this.persistedDescription() === undefined
    ? this.description() : (this.persistedDescription() ?? ''));
  protected readonly descriptionLimit = maximumAqDescriptionLength;
  protected readonly preset = signal<Preset>('standard');
  protected readonly viewport = signal<Viewport>('desktop');
  protected readonly font = signal<keyof typeof fonts>('coglatas');
  protected readonly radius = signal<keyof typeof radii>('medium');
  protected readonly gap = signal<keyof typeof spacing>('comfortable');
  private readonly customColors = signal<Partial<AqThemePalette>>({});
  protected readonly colorRoles = colors;
  protected readonly presetOptions = Object.keys(presets) as Preset[];
  protected readonly builtInThemes = aqBuiltInThemes;
  protected readonly builtInPresets = Object.keys(aqBuiltInThemes) as (keyof typeof aqBuiltInThemes)[];
  protected readonly fontOptions = Object.keys(fonts) as (keyof typeof fonts)[];
  protected readonly radiusOptions = Object.keys(radii) as (keyof typeof radii)[];
  protected readonly spacingOptions = Object.keys(spacing) as (keyof typeof spacing)[];
  protected readonly palette = computed<AqThemePalette>(() => ({ ...presets[this.preset()], ...this.customColors() }));
  protected readonly theme = computed(() => ({
    ...this.palette(), font: this.font(), radius: this.radius(), spacing: this.gap(),
  }));
  protected readonly effectiveTheme = computed(() => {
    const appearance = this.appearance();
    const inherited = this.inheritedTheme();
    return appearance && inherited ? resolveAqDraftTheme(appearance, inherited) : this.theme();
  });
  protected readonly contrastFailures = computed(() => aqThemeContrastFailures(this.effectiveTheme()));

  protected chooseAppearance(preset: AqDraftAppearance['publicThemePreset']): void {
    if (preset === this.appearance()?.publicThemePreset) return;
    if (preset === 'custom') {
      const inherited = this.inheritedTheme();
      const current = this.appearance();
      if (inherited && current) this.appearanceChanged.emit({
        publicThemePreset: 'custom', customTheme: resolveAqDraftTheme(current, inherited),
      });
    } else {
      this.appearanceChanged.emit({ publicThemePreset: preset });
    }
  }

  protected setAppearanceColor(role: ColorRole, control: HTMLInputElement): void {
    if (control.reportValidity() && /^#[0-9a-f]{6}$/iu.test(control.value)) {
      this.editAppearance(role, control.value.toUpperCase());
    }
  }

  protected editAppearance<K extends keyof AqCustomTheme>(key: K, value: AqCustomTheme[K]): void {
    const appearance = this.appearance();
    if (appearance?.publicThemePreset === 'custom') {
      this.appearanceChanged.emit({ publicThemePreset: 'custom', customTheme: { ...appearance.customTheme, [key]: value } });
    }
  }

  protected contrastDetail(ratio: number, minimum: number): string {
    // Round down so a near-threshold failure never displays as a passing ratio.
    return this.copy.contrastDetail(this.i18n.formatNumber(Math.floor(ratio * 100) / 100), this.i18n.formatNumber(minimum));
  }

  protected setPreset(value: string): void {
    if (!Object.hasOwn(presets, value)) return;
    this.preset.set(value as Preset);
    this.customColors.set({});
    this.font.set('coglatas');
    this.radius.set(presets[value as Preset].radius);
    this.gap.set(presets[value as Preset].spacing);
  }

  protected setViewport(value: string): void {
    if (value === 'desktop' || value === 'tablet' || value === 'phone') this.viewport.set(value);
  }

  protected sectionLabel(section: SurveySection): string {
    return section.labelTranslations?.[this.i18n.locale()] ?? section.label;
  }

  protected answer(fieldKey: string, value: AnswerValue): void {
    this.previewAnswers.update(answers => new Map(answers).set(fieldKey, value));
    this.invalidFields.update(fields => new Set([...fields].filter(field => field !== fieldKey)));
  }

  protected submitPreview(event: Event): void {
    event.preventDefault();
    const next = this.responsePageIndex() + 1;
    const hasNextPage = next < this.responsePages().length;
    const fields = hasNextPage ? this.responsePages()[next - 1].fields : this.fields();
    const invalid = fields.filter(field => !validSurveyAnswer(field, this.previewAnswers().get(field.fieldKey)));
    this.invalidFields.set(new Set(invalid.map(field => field.fieldKey)));
    if (invalid.length) {
      this.responsePageIndex.set(this.responsePages().findIndex(page => page.fields.includes(invalid[0])));
    } else if (hasNextPage) {
      this.responsePageIndex.set(next);
    } else {
      this.submitted.set(true);
    }
  }

  protected restartPreview(): void {
    this.previewAnswers.set(new Map());
    this.invalidFields.set(new Set());
    this.responsePageIndex.set(0);
    this.submitted.set(false);
  }

  protected setColor(role: ColorRole, value: string): void {
    if (value.length === 7 && /^#[0-9a-f]{6}$/iu.test(value)) {
      this.customColors.update(previous => ({ ...previous, [role]: value.toUpperCase() }));
    }
  }

  protected setFont(value: string): void {
    if (Object.hasOwn(fonts, value)) this.font.set(value as keyof typeof fonts);
  }

  protected setRadius(value: string): void {
    if (Object.hasOwn(radii, value)) this.radius.set(value as keyof typeof radii);
  }

  protected setGap(value: string): void {
    if (Object.hasOwn(spacing, value)) this.gap.set(value as keyof typeof spacing);
  }
}
