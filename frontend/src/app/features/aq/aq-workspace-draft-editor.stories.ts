import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular-vite';
import { EMPTY, NEVER, of, throwError } from 'rxjs';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { AqApi, type SurveyField, type SurveySection } from './aq-api';
import { AqWorkspaceDraftEditor } from './aq-workspace-draft-editor';

const section: SurveySection = { sectionKey: 'workshop', label: 'Workshop experience' };
const followUp: SurveySection = { sectionKey: 'follow-up', label: 'Follow-up' };
const questions: SurveyField[] = [
  { fieldKey: 'workshop', label: 'Which workshop did you attend?', type: 'singleChoice', required: true,
    constraints: { section }, options: [{ optionKey: 'design', label: 'Design' }, { optionKey: 'engineering', label: 'Engineering' }] },
  { fieldKey: 'improvement', label: 'How could we make the next workshop more useful?', type: 'text', required: false,
    constraints: { section: followUp, maxLength: 500 } },
];

function draftFixture(fields: SurveyField[], sections: SurveySection[] = [], loading = false, locale: 'en' | 'ja' = 'en') {
  return applicationConfig({
    providers: [
      { provide: I18nService, useValue: { locale: signal(locale), localeTag: signal(locale) } },
      { provide: AqApi, useValue: {
        read: (path: string) => {
          if (loading) return NEVER;
          if (path.endsWith('/question-draft')) {
            return of({ revision: fields.length ? 3 : 0, questions: fields.map(field => ({ field })), sections });
          }
          return of({ items: [] });
        },
        command: () => throwError(() => new HttpErrorResponse({ status: 409 })),
      } },
    ],
  });
}

const meta: Meta<AqWorkspaceDraftEditor> = {
  title: 'Features/Forms/Workspace Draft Editor',
  component: AqWorkspaceDraftEditor,
  decorators: [applicationConfig({
    providers: [
      { provide: RealtimeFacade, useValue: {
        durableEvents$: EMPTY, registerCatchUp: () => () => {}, registerSubscription: () => () => {}, isSynchronized: () => false,
        authorizationRevision: () => 0, workspaceEditorPresenceBinding: () => null,
      } },
    ],
  })],
  args: {
    formId: 'storybook-workshop',
    title: 'Workshop feedback',
    formVersionNo: 1,
    canPublishFirstVersion: true,
  },
};

export default meta;
type Story = StoryObj<AqWorkspaceDraftEditor>;

export const Ready: Story = { decorators: [draftFixture(questions, [section, followUp])] };
export const Empty: Story = { decorators: [draftFixture([])] };
export const ReadyJapanese: Story = { decorators: [draftFixture(questions, [section, followUp], false, 'ja')] };
export const EmptyJapanese: Story = { decorators: [draftFixture([], [], false, 'ja')] };
export const Loading: Story = { decorators: [draftFixture([], [], true)] };
export const LongForm: Story = {
  decorators: [draftFixture(Array.from({ length: 35 }, (_, index) => ({
    fieldKey: 'question-' + (index + 1),
    label: 'Tell us about an activity you would change and explain what would make it more useful.',
    type: 'text',
    required: false,
    constraints: { section },
  })), [section])],
};
