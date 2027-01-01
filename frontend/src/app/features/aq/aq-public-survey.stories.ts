import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular-vite';
import { NEVER, of, throwError } from 'rxjs';
import { AqApi, type PublicSurvey } from './aq-api';
import { AqPublicSurvey } from './aq-public-survey';

const sample: PublicSurvey = {
  title: 'Workshop evaluation',
  descriptionMarkdown: 'Tell us what worked well and what we could improve.',
  versionRef: 'storybook-version',
  schemaDigest: '0'.repeat(64),
  fields: [
    {
      fieldKey: 'workshop-activities', type: 'multipleChoice', label: 'Which activities helped you learn?', required: true,
      constraints: {
        section: { sectionKey: 'activities', label: 'Workshop activities' },
        minChoices: 1,
      },
      options: [
        { optionKey: 'examples', label: 'Worked examples' },
        { optionKey: 'paired-exercises', label: 'Paired exercises with time to discuss and compare approaches' },
      ],
    },
    {
      fieldKey: 'workshop-feedback', type: 'text', label: 'How could we improve the next workshop?', required: false,
      constraints: { section: { sectionKey: 'feedback', label: 'Your feedback' } },
    },
  ],
  nameMode: 'optionalName',
  accountOptInAvailable: false,
  receptionState: 'open',
  localMarkerKey: '',
  notice: 'Please avoid including personal information in your answers.',
};

const unavailable = new HttpErrorResponse({ status: 503, statusText: 'Unavailable' });

type StoryApi = Pick<AqApi, 'form' | 'submit'>;

function provideSurvey(form: StoryApi['form'], submit: StoryApi['submit'] = () => of({ accepted: true })) {
  return applicationConfig({
    providers: [{ provide: AqApi, useValue: { form, submit } satisfies StoryApi }],
  });
}

const meta: Meta<AqPublicSurvey> = {
  title: 'Features/AQ/Public Respondent',
  component: AqPublicSurvey,
  parameters: { layout: 'fullscreen' },
  decorators: [
    applicationConfig({
      providers: [
        { provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ code: 'storybook-survey' })) } },
      ],
    }),
  ],
};

export default meta;

type Story = StoryObj<AqPublicSurvey>;

export const Open: Story = {
  decorators: [provideSurvey(() => of(sample))],
};

export const Loading: Story = {
  decorators: [provideSurvey(() => NEVER)],
};

export const Closed: Story = {
  decorators: [provideSurvey(() => of({ ...sample, receptionState: 'closed', receptionReason: 'windowExpired' }))],
};

export const LoadFailure: Story = {
  decorators: [provideSurvey(() => throwError(() => unavailable))],
};

export const ConfirmBeforeSending: Story = {
  decorators: [provideSurvey(() => of({ ...sample, requiresConfirmation: true }))],
};

export const RetryAfterNetworkFailure: Story = {
  decorators: [provideSurvey(() => of(sample), () => throwError(() => new HttpErrorResponse({ status: 0 })))],
};
