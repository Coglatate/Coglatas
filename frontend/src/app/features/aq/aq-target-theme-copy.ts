import type { AppLocale } from '../../core/i18n/i18n.service';

export function targetThemeCopy(locale: AppLocale) {
  return locale === 'ja'
    ? { theme: '公開テーマ', inherit: '標準表示のまま', carry: '現在公開中のテーマを維持',
        draft: '次の公開版のテーマ', custom: 'カスタム（レビュー用）',
        customPreview: 'カスタムテーマのレビュー', unsavedCustom: 'レビュー案を下書きに保存してください。',
        savedCustom: 'レビュー案を保存しました。公開するには、標準テーマまたは公開中のテーマを選択して保存してください。',
        background: '背景', text: '本文', actionBackground: 'ボタン背景', actionText: 'ボタン文字',
        mode: 'モード', light: 'ライト', dark: 'ダーク', font: 'フォント', radius: '角の丸み', spacing: '間隔',
        coglatas: '標準', systemSans: 'ゴシック', systemSerif: '明朝', none: 'なし', small: '小', medium: '中',
        large: '大', extraLarge: '特大', compact: '狭い', comfortable: '標準', spacious: '広い', pinned: '現在公開中のテーマ', defaultAppearance: '標準表示',
        appearanceLoading: '公開中のテーマを読み込んでいます。', appearanceUnavailable: '公開中のテーマを確認できません。',
        unsavedDraftTheme: '選択内容を下書きに保存してください。保存後、公開すると反映されます。',
        savedDraftTheme: '下書きに保存済みです。公開すると反映されます。',
        carryDraftTheme: '次の公開版でも現在公開中の外観を引き継ぎます。',
        saved: '保存済みのテーマ', proposed: '編集中のテーマ', standard: '標準', school: '学校',
        event: 'イベント', business: 'ビジネス', sample: '送信' }
    : { theme: 'Public theme', inherit: 'Keep current appearance', carry: 'Keep the published theme',
        draft: 'Theme for the next publication', custom: 'Custom review proposal',
        customPreview: 'Custom theme review', unsavedCustom: 'Save the custom proposal to the draft for review.',
        savedCustom: 'The proposal is saved for review. To publish, select and save a built-in theme or keep the published theme.',
        background: 'Background', text: 'Text', actionBackground: 'Button background', actionText: 'Button text',
        mode: 'Mode', light: 'Light', dark: 'Dark', font: 'Font', radius: 'Corners', spacing: 'Spacing',
        coglatas: 'Default', systemSans: 'System sans', systemSerif: 'System serif', none: 'None', small: 'Small',
        medium: 'Medium', large: 'Large', extraLarge: 'Extra large', compact: 'Compact', comfortable: 'Comfortable', spacious: 'Spacious', pinned: 'Currently published theme', defaultAppearance: 'Default appearance',
        appearanceLoading: 'Loading the published theme.', appearanceUnavailable: 'Could not verify the published theme.',
        unsavedDraftTheme: 'Save this selection to the draft before publishing it.',
        savedDraftTheme: 'Saved in the draft. The theme takes effect when you publish.',
        carryDraftTheme: 'The next publication will keep the current published appearance.',
        saved: 'Saved theme', proposed: 'Proposed theme', standard: 'Standard', school: 'School',
        event: 'Event', business: 'Business', sample: 'Submit' };
}
