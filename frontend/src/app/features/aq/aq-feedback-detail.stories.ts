import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular-vite';
import { EMPTY, NEVER, of, throwError } from 'rxjs';

import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { AqApi } from './aq-api';
import { AqFeedbackDetail } from './aq-feedback';

const presentationId = 'spring-methods-workshop';
const questions = [
  {
    fieldKey: 'usefulness', labels: ['How useful was the session?'], denominator: 32,
    distribution: [
      { optionKey: 'very', labels: ['Very useful'], responses: 22 },
      { optionKey: 'somewhat', labels: ['Somewhat useful'], responses: 8 },
      { optionKey: 'not', labels: ['Not useful'], responses: 2 },
    ],
  },
  { fieldKey: 'examples', labels: ['Were the examples clear?'], denominator: 30 },
  { fieldKey: 'suggestions', labels: ['What should we change next time?'], denominator: 12 },
];
const row = {
  id: 'response-1',
  presentationId,
  submittedAt: '2026-12-11T03:26:00Z',
  answers: [
    {
      id: 'one', fieldKey: 'usefulness', label: questions[0].labels[0],
      visibility: 'visible', choiceLabels: ['Very useful'],
    },
    { id: 'two', fieldKey: 'examples', label: questions[1].labels[0], visibility: 'visible', value: true },
    {
      id: 'three', fieldKey: 'suggestions', label: questions[2].labels[0], visibility: 'visible',
      value: 'Keep the worked example near the start. A short recap before the exercises would help.',
    },
  ],
};

type Story = StoryObj<AqFeedbackDetail>;
type State = 'configured' | 'empty' | 'loading' | 'denied' | 'summaryOnly';
const meta: Meta<AqFeedbackDetail> = {
  title: 'Features/Forms/Presentation Feedback',
  component: AqFeedbackDetail,
  parameters: { layout: 'fullscreen' },
};
export default meta;

function scenario(state: State): Story {
  return {
    decorators: [applicationConfig({
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ presentationId })) } },
        { provide: I18nService, useValue: {
          locale: () => 'en',
          localeTag: () => 'en',
          formatNumber: (number: number) => new Intl.NumberFormat('en').format(number),
          formatDateTime: (date: string, options: Intl.DateTimeFormatOptions) =>
            new Intl.DateTimeFormat('en', { ...options, timeZone: 'UTC' }).format(new Date(date)),
        } },
        { provide: RealtimeFacade, useValue: {
          registerProtectedStateClearer: () => () => undefined,
          registerCatchUp: () => () => undefined,
          durableEvents$: EMPTY,
          initialSynchronizationSettled: () => false,
        } },
        { provide: AqApi, useValue: {
          read: (path: string) => {
            if (path.endsWith('/feedback')) {
              if (state === 'loading') return NEVER;
              if (state === 'denied') return throwError(() => new HttpErrorResponse({ status: 403 }));
              return of({ items: state === 'empty' ? [] : [row] });
            }
            if (path.endsWith('/feedback-summary')) {
              return of(state === 'empty' ? { responses: 0, questions: [] } : { responses: 32, questions });
            }
            if (path === 'me/presentation-feedback') {
              return of({ items: [{
                presentation: { id: presentationId, title: 'Spring methods workshop' },
                capabilities: { exportAggregate: true, exportDetail: state !== 'summaryOnly' },
              }] });
            }
            return of({ items: [] });
          },
          command: () => of({ exportRequestId: 'synthetic-export' }),
        } },
      ],
    })],
  };
}

export const Configured = scenario('configured');
export const SummaryExportOnly = scenario('summaryOnly');
export const NoResponses = scenario('empty');
export const Loading = scenario('loading');
export const Unavailable = scenario('denied');
