import { HttpErrorResponse } from '@angular/common/http';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular-vite';
import { NEVER, of, throwError } from 'rxjs';
import { I18nService } from '../../core/i18n/i18n.service';
import { AqApi } from './aq-api';
import { AqWorkspaceResults } from './aq-workspace-results';

const meta: Meta<AqWorkspaceResults> = {
  title: 'Features/Forms/Workspace results',
  component: AqWorkspaceResults,
  parameters: { layout: 'padded' },
};
export default meta;
type Story = StoryObj<AqWorkspaceResults>;

const versions = { items: [{ id: 'current', versionNo: 2 }, { id: 'previous', versionNo: 1 }] };
const date = '2026-12-01';
const entries = [
  { id: 'response-1', submittedAt: date + 'T00:12:00Z', versionId: 'current', versionNo: 2, status: 'submitted' },
  { id: 'response-2', submittedAt: date + 'T00:03:00Z', versionId: 'previous', versionNo: 1, status: 'submitted' },
];
const summary = {
  responses: 14, canExportAggregate: false,
  trend: [{ dateUtc: '2026-11-29', responses: 3 }, { dateUtc: '2026-11-30', responses: 5 }, { dateUtc: date, responses: 6 }],
  questions: [{
    fieldKey: 'session', labels: ['Which session helped you most?'], denominator: 14,
    distribution: [
      { optionKey: 'workshop', labels: ['Hands-on workshop'], responses: 10 },
      { optionKey: 'demo', labels: ['Demonstration and discussion'], responses: 4 },
    ],
  }],
};

function scenario(mode: 'responses' | 'analytics', state: 'ready' | 'empty' | 'loading' | 'denied' | 'error', locale = 'en'): Story {
  return {
    args: { formId: 'workshop', mode },
    decorators: [applicationConfig({ providers: [
      { provide: I18nService, useValue: {
        locale: () => locale, localeTag: () => locale,
        formatDateTime: (value: string, options: Intl.DateTimeFormatOptions) =>
          new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(new Date(value)),
        formatNumber: (value: number, options: Intl.NumberFormatOptions) => new Intl.NumberFormat(locale, options).format(value),
      } },
      { provide: AqApi, useValue: { read: (path: string) => {
        if (path.endsWith('/versions')) return of(versions);
        if (state === 'loading') return NEVER;
        if (state === 'denied' || state === 'error')
          return throwError(() => new HttpErrorResponse({ status: state === 'denied' ? 403 : 503 }));
        if (path.endsWith('/summary'))
          return of(state === 'empty' ? { ...summary, responses: 0, questions: [], trend: [] } : summary);
        if (path.endsWith('/response-catalogue'))
          return of(state === 'empty' ? { items: [], total: 0, matchingTotal: 0 } :
            { items: entries, total: entries.length, matchingTotal: entries.length });
        if (path.includes('/versions/'))
          return of({ fields: [{ fieldKey: 'session', label: 'Which session helped you most?' }] });
        const entry = entries.find(item => path.endsWith('/' + item.id));
        return of({ ...entry, answers: [{
          id: 'answer', label: 'Which session helped you most?', visibility: 'visible', choiceLabels: ['Hands-on workshop'],
        }] });
      } } },
    ] })],
  };
}

export const Responses = scenario('responses', 'ready');
export const Analytics = scenario('analytics', 'ready');
export const JapaneseResponses = scenario('responses', 'ready', 'ja');
export const EmptyResponses = scenario('responses', 'empty');
export const LoadingAnalytics = scenario('analytics', 'loading');
export const Unavailable = scenario('responses', 'denied');
export const ErrorState = scenario('analytics', 'error');
