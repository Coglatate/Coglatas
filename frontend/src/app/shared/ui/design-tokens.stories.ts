import type { Meta, StoryObj } from '@storybook/angular';
import type { CoglatasDensity, CoglatasTheme } from '../../core/theme/coglatas-theme.service';

type Locale = 'en' | 'ja';

interface DesignTokenStory {
  theme: CoglatasTheme;
  density: CoglatasDensity;
  locale: Locale;
}

const messages = {
  en: {
    heading: 'Workspace preferences',
    description: 'Name and appearance for the workspace directory.',
    field: 'Workspace name',
    error: 'Enter a workspace name.',
    save: 'Save preferences',
    cancel: 'Cancel',
    unavailable: 'Restore defaults'
  },
  ja: {
    heading: 'ワークスペースの表示設定',
    description: 'ワークスペース一覧に表示する名前と外観を設定します。',
    field: 'ワークスペース名',
    error: 'ワークスペース名を入力してください。',
    save: '設定を保存',
    cancel: 'キャンセル',
    unavailable: '既定の設定に戻す'
  }
} satisfies Record<Locale, Record<string, string>>;

const meta: Meta<DesignTokenStory> = {
  title: 'Shared/Design Tokens',
  render: (args) => ({
    props: { ...args, copy: messages[args.locale] },
    template: `
      <section class="coglatas-theme-scope token-example"
        [attr.data-coglatas-theme]="theme" [attr.data-coglatas-density]="density"
        [attr.lang]="locale" data-testid="design-token-scope">
        <div class="token-example__surface">
          <h1>{{ copy.heading }}</h1>
          <p>{{ copy.description }}</p>
          <label for="design-token-name">{{ copy.field }}</label>
          <input id="design-token-name" aria-invalid="true" aria-describedby="design-token-error" />
          <p id="design-token-error" class="token-example__error">{{ copy.error }}</p>
          <div class="token-example__actions">
            <button type="button" class="coglatas-button coglatas-button--primary">{{ copy.save }}</button>
            <button type="button" class="coglatas-button coglatas-button--secondary">{{ copy.cancel }}</button>
            <button type="button" class="coglatas-button coglatas-button--quiet" disabled>{{ copy.unavailable }}</button>
          </div>
        </div>
      </section>
    `,
    styles: [`
      .token-example {
        padding: var(--coglatas-space-4);
        background: var(--coglatas-color-bg-canvas);
        color: var(--coglatas-color-text-primary);
        font-family: var(--coglatas-font-family);
        overflow-wrap: anywhere;
      }

      .token-example__surface {
        display: grid;
        gap: var(--coglatas-component-gap);
        max-width: 40rem;
        padding: var(--coglatas-space-4);
        background: var(--coglatas-color-bg-surface);
        border: 1px solid var(--coglatas-color-border-default);
        border-radius: var(--coglatas-radius-panel);
      }

      h1, p { margin: 0; }
      h1 { font-size: var(--coglatas-font-size-2xl); }
      p { font-size: var(--coglatas-font-size-sm); }
      input { min-width: 0; min-height: var(--coglatas-control-height); }
      .token-example__error { color: var(--coglatas-color-danger); }
      .token-example__actions { display: flex; flex-wrap: wrap; gap: var(--coglatas-component-gap); }
    `]
  })
};

export default meta;
type Story = StoryObj<DesignTokenStory>;

export const DarkCompact: Story = { args: { theme: 'dark', density: 'compact', locale: 'en' } };
export const DarkComfortable: Story = { args: { theme: 'dark', density: 'comfortable', locale: 'ja' } };
export const LightCompact: Story = { args: { theme: 'light', density: 'compact', locale: 'ja' } };
export const LightComfortable: Story = { args: { theme: 'light', density: 'comfortable', locale: 'en' } };
