import { signal } from '@angular/core';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular-vite';
import { I18nService } from '../../core/i18n/i18n.service';
import type { SurveyField, SurveySection } from './aq-api';
import { AqWorkspaceDraftOutline } from './aq-workspace-draft-outline';

const sections: SurveySection[] = [
  { sectionKey: 'session', label: 'Session feedback' },
  { sectionKey: 'follow-up', label: 'Follow-up' },
];

const field = (fieldKey: string, label: string, section?: SurveySection): SurveyField => ({
  fieldKey, label, type: 'text', required: false, ...(section ? { constraints: { section } } : {}),
});

const english = [
  field('role', 'What was your role at the event?'),
  field('session', 'What was most useful in this session?', sections[0]),
  field('follow-up', 'What would you like us to cover next time?', sections[1]),
];

const meta: Meta<AqWorkspaceDraftOutline> = {
  title: 'Features/Forms/Draft Outline',
  component: AqWorkspaceDraftOutline,
  decorators: [applicationConfig({
    providers: [{ provide: I18nService, useValue: { locale: signal('en') } }],
  })],
  args: { fields: english, sections },
};

export default meta;
type Story = StoryObj<AqWorkspaceDraftOutline>;

export const GroupedQuestions: Story = {};

export const LongJapaneseLabels: Story = {
  decorators: [applicationConfig({
    providers: [{ provide: I18nService, useValue: { locale: signal('ja') } }],
  })],
  args: {
    sections: [],
    fields: [
      field('first', '今回の発表で特に参考になった内容について、今後の活動でどのように活用したいかを、具体的な例を挙げて教えてください。'),
      field('untitled', ''),
    ],
  },
};

export const FullLengthForm: Story = {
  args: {
    fields: Array.from({ length: 200 }, (_, index) => field(
      'question-' + (index + 1), 'Feedback question ' + (index + 1), sections[Math.floor(index / 100)])),
  },
};
