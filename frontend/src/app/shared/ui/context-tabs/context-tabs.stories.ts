import { moduleMetadata, type Meta, type StoryObj } from '@storybook/angular';
import { expect, userEvent, within } from 'storybook/test';
import { ContextTabsDirective } from './context-tabs.directive';

interface ContextTabsStory {
  locale: 'en' | 'ja';
}

const labels = {
  en: { views: 'Project views', overview: 'Overview', members: 'Members' },
  ja: { views: 'プロジェクトビュー', overview: '概要', members: 'メンバー' },
};

const meta: Meta<ContextTabsStory> = {
  title: 'Shared/Context tabs',
  decorators: [moduleMetadata({ imports: [ContextTabsDirective] })],
  render: ({ locale }) => ({
    props: { locale, copy: labels[locale], selected: 'overview' },
    template: `
      <section [attr.lang]="locale">
        <div appContextTabs [attr.aria-label]="copy.views">
          <button id="overview-tab" type="button" role="tab" aria-controls="overview-panel"
            class="coglatas-button coglatas-button--quiet"
            [attr.aria-selected]="selected === 'overview'" [tabIndex]="selected === 'overview' ? 0 : -1"
            (click)="selected = 'overview'">{{ copy.overview }}</button>
          <button id="members-tab" type="button" role="tab" aria-controls="members-panel"
            class="coglatas-button coglatas-button--quiet"
            [attr.aria-selected]="selected === 'members'" [tabIndex]="selected === 'members' ? 0 : -1"
            (click)="selected = 'members'">{{ copy.members }}</button>
        </div>
        <div id="overview-panel" role="tabpanel" aria-labelledby="overview-tab"
          [hidden]="selected !== 'overview'" tabindex="0"><h2>{{ copy.overview }}</h2></div>
        <div id="members-panel" role="tabpanel" aria-labelledby="members-tab"
          [hidden]="selected !== 'members'" tabindex="0"><h2>{{ copy.members }}</h2></div>
      </section>
    `,
    styles: [`[role="tab"][aria-selected="true"] { text-decoration: underline; }`],
  }),
};
export default meta;
type Story = StoryObj<ContextTabsStory>;

export const KeyboardNavigation: Story = {
  args: { locale: 'en' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    canvas.getByRole('tab', { name: 'Overview' }).focus();
    await userEvent.keyboard('{ArrowRight}');
    await expect(canvas.getByRole('tab', { name: 'Members', selected: true })).toHaveFocus();
    await userEvent.tab();
    await expect(canvas.getByRole('tabpanel', { name: 'Members' })).toHaveFocus();
  },
};

export const Japanese: Story = { args: { locale: 'ja' } };
