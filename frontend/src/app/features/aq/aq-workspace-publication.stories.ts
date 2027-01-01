import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular-vite';
import { NEVER, of, throwError } from 'rxjs';
import { I18nService } from '../../core/i18n/i18n.service';
import { AqApi } from './aq-api';
import { AqWorkspacePublication } from './aq-workspace-publication';

const meta: Meta<AqWorkspacePublication> = {
  title: 'Features/Forms/Workspace publication',
  component: AqWorkspacePublication,
  parameters: { layout: 'fullscreen' },
};
export default meta;
type Story = StoryObj<AqWorkspacePublication>;

function scenario(state: 'draft' | 'awaitingLink' | 'closed' | 'open' | 'loading' | 'failed'): Story {
  const versions = [
    { id: 'initial-version', versionNo: 1 },
    { id: 'reviewed-version', versionNo: 2 },
  ];
  return {
    args: { formId: 'workshop-feedback' },
    decorators: [applicationConfig({ providers: [
      I18nService,
      { provide: AqApi, useValue: {
        read: (path: string) => {
          if (state === 'loading') return NEVER;
          if (state === 'failed') return throwError(() => new Error('Publication unavailable'));
          if (path.endsWith('/versions')) return of({ items: versions });
          if (path.endsWith('/workspace-publication/history')) return of({ items: state === 'draft' ? [] : [{
            id: 'version-selected', kind: 'version-activated', recordedAtUtc: '2026-12-01T10:00:00Z',
            publicationRevision: 1, questionVersionNo: 2,
          }] });
          const version = versions.find(item => path.endsWith('/versions/' + item.id));
          if (version) return of({ ...version, fields: [{
            fieldKey: 'session', label: 'Preferred session', required: true,
            options: [{ optionKey: 'first', label: 'Hands-on workshop' }],
          }] });
          if (path.endsWith('/responses')) return of({
            items: [{
              id: 'response', submittedAt: '2026-12-01T00:00:00Z',
              answers: [{ id: 'answer', label: 'Preferred session',
                visibility: 'visible', value: 'first', choiceLabels: ['Hands-on workshop'] }],
            }],
          });
          if (path.endsWith('/summary')) return of({ responses: 1, canExportAggregate: true, questions: [{
            fieldKey: 'session', labels: ['Preferred session'], denominator: 1,
            distribution: [{ optionKey: 'first', labels: ['Hands-on workshop'], responses: 1 }],
          }] });
          return of({
            versionNo: state === 'draft' ? 0 : 4,
            formVersionId: state === 'draft' ? null : 'reviewed-version',
            receptionOpen: state === 'open',
            hasActivePublicCode: state === 'open' || state === 'closed',
          });
        },
      } },
    ] })],
  };
}
export const Draft = scenario('draft');
export const AwaitingResponseLink = scenario('awaitingLink');
export const ReceptionOpen = scenario('open');
export const ReceptionClosed = scenario('closed');
export const Loading = scenario('loading');
export const ErrorState = scenario('failed');
