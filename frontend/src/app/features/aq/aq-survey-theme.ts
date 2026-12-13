import { Directive, computed, input } from '@angular/core';

export const aqThemeFonts = {
  coglatas: 'var(--coglatas-font-family)', systemSans: 'system-ui, sans-serif', systemSerif: 'serif',
} as const;
export const aqThemeRadii = {
  none: 'var(--coglatas-radius-none)', small: 'var(--coglatas-radius-sm)', medium: 'var(--coglatas-radius-md)',
  large: 'var(--coglatas-radius-lg)', extraLarge: 'var(--coglatas-radius-xl)',
} as const;
export const aqThemeSpacing = {
  compact: 'var(--coglatas-space-2)', comfortable: 'var(--coglatas-space-4)', spacious: 'var(--coglatas-space-5)',
} as const;

export type AqThemePalette = Readonly<Record<'background' | 'text' | 'actionBackground' | 'actionText', string>>;

export interface AqSurveyTheme extends AqThemePalette {
  font: keyof typeof aqThemeFonts;
  radius: keyof typeof aqThemeRadii;
  spacing: keyof typeof aqThemeSpacing;
}

export type AqCustomTheme = AqSurveyTheme & { mode: 'light' | 'dark' };

const standard = {
  background: '#FFFFFF', text: '#29374C', actionBackground: '#315BD8', actionText: '#F0F4FA',
  font: 'coglatas', radius: 'medium', spacing: 'comfortable',
} as const;
export const aqBuiltInThemes = {
  standard,
  school: { ...standard, actionBackground: '#087B65', spacing: 'spacious' },
  event: { ...standard, actionBackground: '#6753BD', radius: 'extraLarge' },
  business: { ...standard, actionBackground: '#29374C', radius: 'small' },
} as const satisfies Record<string, AqSurveyTheme>;
export type AqBuiltInTheme = keyof typeof aqBuiltInThemes;
export type AqDraftAppearance =
  | { publicThemePreset: AqBuiltInTheme | null }
  | { publicThemePreset: 'custom'; customTheme: AqCustomTheme };

export function resolveAqDraftTheme(appearance: AqDraftAppearance, inherited: AqCustomTheme): AqCustomTheme {
  const preset = appearance.publicThemePreset;
  return preset === 'custom' ? appearance.customTheme
    : preset === null ? inherited : { ...aqBuiltInThemes[preset], mode: 'light' };
}

function contrast(first: string, second: string): number {
  const a = luminance(first);
  const b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function luminance(rgb: string): number {
  return [0.2126, 0.7152, 0.0722].reduce((result, coefficient, channel) => {
    const start = 1 + channel * 2;
    const value = Number.parseInt(rgb.slice(start, start + 2), 16) / 255;
    return result + coefficient * (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  }, 0);
}

export function aqThemeContrastFailures(palette: AqThemePalette) {
  return ([
    ['text', 'background', 4.5],
    ['actionText', 'actionBackground', 4.5],
    ['actionBackground', 'background', 3],
  ] as const).map(([from, to, minimum]) => ({ from, to, minimum, ratio: contrast(palette[from], palette[to]) }))
    .filter(issue => issue.ratio < issue.minimum);
}

@Directive({
  selector: '[aqSurveyTheme]',
  host: {
    '[class.aq-themed]': 'resolved() !== null',
    '[style.background-color]': 'resolved()?.background',
    '[style.--coglatas-color-bg-surface]': 'resolved()?.background',
    '[style.--coglatas-color-bg-surface-subtle]': 'resolved()?.background',
    '[style.--coglatas-color-bg-control]': 'resolved()?.background',
    '[style.--coglatas-color-action-primary]': 'resolved()?.actionBackground',
    '[style.--coglatas-color-action-primary-fill]': 'resolved()?.actionBackground',
    '[style.--coglatas-color-action-primary-fill-hover]': 'resolved()?.actionBackground',
    '[style.--coglatas-color-action-primary-text]': 'resolved()?.actionText',
    '[style.--coglatas-color-text-heading]': 'resolved()?.text',
    '[style.--coglatas-color-text-secondary]': 'resolved()?.text',
    '[style.--coglatas-color-border-default]': 'resolved()?.text',
    '[style.--coglatas-color-border-strong]': 'resolved()?.text',
    '[style.color]': 'resolved()?.text',
    '[style.font-family]': 'resolved()?.font',
    '[style.--aq-theme-radius]': 'resolved()?.radius',
    '[style.--aq-theme-spacing]': 'resolved()?.spacing',
  },
})
export class AqSurveyThemeStyle {
  readonly aqSurveyTheme = input<AqSurveyTheme | null>();
  protected readonly resolved = computed(() => {
    const theme = this.aqSurveyTheme();
    if (!theme || ![theme.background, theme.text, theme.actionBackground, theme.actionText]
      .every(value => typeof value === 'string' && /^#[\da-f]{6}$/i.test(value)) ||
      !Object.hasOwn(aqThemeFonts, theme.font) || !Object.hasOwn(aqThemeRadii, theme.radius) ||
      !Object.hasOwn(aqThemeSpacing, theme.spacing)) return null;

    return { ...theme, font: aqThemeFonts[theme.font], radius: aqThemeRadii[theme.radius], spacing: aqThemeSpacing[theme.spacing] };
  });
}
