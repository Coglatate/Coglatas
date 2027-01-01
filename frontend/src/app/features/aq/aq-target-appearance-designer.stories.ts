import { signal } from '@angular/core';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular-vite';
import { I18nService } from '../../core/i18n/i18n.service';
import { aqBuiltInThemes } from './aq-survey-theme';
import { AqTargetAppearanceDesigner, type CustomDraftTheme } from './aq-target-appearance-designer';

const custom: CustomDraftTheme = {
  ...aqBuiltInThemes.business, mode: 'dark', background: '#14222E', text: '#F5F8FC',
  actionBackground: '#E7B46C', actionText: '#1B2632', radius: 'large', spacing: 'comfortable',
};

const meta: Meta<AqTargetAppearanceDesigner> = {
  title: 'Features/Forms/Event Appearance Designer',
  component: AqTargetAppearanceDesigner,
  decorators: [applicationConfig({
    providers: [{ provide: I18nService, useValue: { locale: signal('en'), localeTag: signal('en') } }],
  })],
  args: { custom, pinned: { theme: aqBuiltInThemes.school } },
};

export default meta;
type Story = StoryObj<AqTargetAppearanceDesigner>;

export const PresetReview: Story = {
  args: { preset: 'event', draftStatus: 'unsavedDraftTheme', preview: aqBuiltInThemes.event },
};

export const CustomReview: Story = {
  args: { preset: 'custom', draftStatus: 'unsavedCustom', preview: custom },
};

export const ContrastFailure: Story = {
  args: {
    preset: 'custom', draftStatus: 'unsavedCustom',
    custom: { ...custom, text: custom.background }, preview: { ...custom, text: custom.background },
  },
};

export const PublishedUnavailable: Story = {
  args: { preset: '', draftStatus: 'carryDraftTheme', pinned: 'unavailable' },
};
