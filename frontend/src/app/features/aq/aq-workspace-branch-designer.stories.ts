import { HttpErrorResponse } from '@angular/common/http';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular-vite';
import { of, throwError } from 'rxjs';

import { I18nService } from '../../core/i18n/i18n.service';
import { AqApi, type SurveyField } from './aq-api';
import { AqWorkspaceBranchPreview, type AqDraftBranchRule } from './aq-workspace-branch-preview';

const fields: SurveyField[] = [
  { fieldKey: 'attended', label: 'Did you attend a session?', type: 'boolean', required: true },
  { fieldKey: 'reason', label: 'What kept you from attending?', type: 'text', required: false },
  {
    fieldKey: 'ideas', label: 'What would you like us to cover next time?', type: 'text', required: false,
    constraints: { section: { sectionKey: 'next-event', label: 'Future sessions' } },
  },
];
const rules: AqDraftBranchRule[] = [{
  fieldKey: 'attended',
  transitions: [{
    condition: { kind: 'comparison', fieldKey: 'attended', comparison: 'equal', operand: true },
    destination: { kind: 'section', key: 'next-event' },
  }],
}];

const meta: Meta<AqWorkspaceBranchPreview> = {
  title: 'Features/Forms/Branching Designer',
  component: AqWorkspaceBranchPreview,
  parameters: { layout: 'padded' },
  args: { designer: true, formId: 'workspace-survey', revision: 4, fields, rules, disabled: false },
  decorators: [applicationConfig({
    providers: [
      { provide: I18nService, useValue: { locale: () => 'en' } },
      { provide: AqApi, useValue: { command: () => of({ draftRevision: 4, reachedFields: ['attended', 'ideas'] }) } },
    ],
  })],
};

export default meta;
type Story = StoryObj<AqWorkspaceBranchPreview>;

export const Configured: Story = {};
export const Linear: Story = { args: { rules: [] } };
export const UnsavedQuestions: Story = { args: { disabled: true } };
export const InvalidReference: Story = {
  args: { fields: fields.slice(0, 2), disabled: true },
};
export const PreviewError: Story = {
  decorators: [applicationConfig({
    providers: [{ provide: AqApi, useValue: { command: () => throwError(() => new HttpErrorResponse({ status: 503 })) } }],
  })],
};

export const MultipleConditions: Story = {
  args: {
    rules: [{
      ...rules[0],
      transitions: [
        ...rules[0].transitions,
        {
          condition: { kind: 'comparison', fieldKey: 'attended', comparison: 'equal', operand: false },
          destination: { kind: 'question', key: 'reason' },
        },
      ],
    }],
  },
};

export const NestedExpression: Story = {
  args: {
    rules: [{
      fieldKey: 'ideas',
      transitions: [{
        condition: {
          kind: 'all',
          children: [
            { kind: 'any', children: [
              { kind: 'comparison', fieldKey: 'attended', comparison: 'equal', operand: true },
              { kind: 'comparison', fieldKey: 'reason', comparison: 'isPresent' },
            ] },
            { kind: 'comparison', fieldKey: 'ideas', comparison: 'isPresent' },
          ],
        },
        destination: { kind: 'complete' },
      }],
    }],
  },
};
