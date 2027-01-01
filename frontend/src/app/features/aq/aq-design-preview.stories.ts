import { signal } from '@angular/core';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular-vite';
import { I18nService } from '../../core/i18n/i18n.service';
import { AqDesignPreview } from './aq-design-preview';
import { aqBuiltInThemes, type AqCustomTheme } from './aq-survey-theme';

const inheritedTheme: AqCustomTheme = { ...aqBuiltInThemes.school, mode: 'light' };

const customTheme: AqCustomTheme = {
  background: '#14222E', text: '#F5F8FC', actionBackground: '#E7B46C', actionText: '#1B2632',
  font: 'systemSerif', mode: 'dark', radius: 'large', spacing: 'spacious',
};

const meta: Meta<AqDesignPreview> = {
  title: 'Features/Forms/Workspace Appearance Designer',
  component: AqDesignPreview,
  decorators: [applicationConfig({
    providers: [{ provide: I18nService, useValue: { locale: signal('en'), localeTag: signal('en') } }],
  })],
  args: {
    formId: 'storybook-workspace-appearance',
    title: 'Workshop feedback',
    persistedDescription: 'Share your experience so we can improve the next session.',
    interactive: true,
    inheritedTheme,
    fields: [
      { fieldKey: 'feedback', label: 'What could we improve?', type: 'text', required: false },
      { fieldKey: 'activity', label: 'Which activity did you prefer?', type: 'singleChoice', required: true,
        options: [{ optionKey: 'discussion', label: 'Group discussion' }, { optionKey: 'practice', label: 'Hands-on practice' }] },
    ],
  },
};

export default meta;
type Story = StoryObj<AqDesignPreview>;

export const Inherited: Story = { args: { appearance: { publicThemePreset: null } } };
export const Custom: Story = { args: { appearance: { publicThemePreset: 'custom', customTheme } } };
export const ContrastIssue: Story = {
  args: { appearance: { publicThemePreset: 'custom', customTheme: { ...customTheme, text: customTheme.background } } },
};
