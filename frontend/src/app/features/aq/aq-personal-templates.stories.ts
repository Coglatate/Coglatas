import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular-vite';
import { type Observable, NEVER, of, throwError } from 'rxjs';

import { AuthSessionFacade, DEFAULT_AUTH_SESSION } from '../../core/auth/auth-session.facade';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { WorkspaceSelectionFacade } from '../../core/workspace/workspace-selection.facade';
import { AqApi } from './aq-api';
import { AqPersonalTemplates } from './aq-personal-templates';

const meta: Meta<AqPersonalTemplates> = {
  title: 'Features/Forms/Personal Templates',
  component: AqPersonalTemplates,
  parameters: { layout: 'fullscreen' },
};
export default meta;

type Story = StoryObj<AqPersonalTemplates>;

const workspaceId = 'forms-workspace';
const catalogue = of({ items: [
  { id: 'my-template', scope: 'personal', title: 'Workshop registration', revision: 2, versionId: 'current' },
  { id: 'my-template-2', scope: 'personal', title: 'Research interview intake', revision: 1 },
] });
const access = of({ canOpenCatalogue: true });

function scenario(library: Observable<unknown>, decision: Observable<unknown> = access): Story {
  return { decorators: [applicationConfig({
    providers: [
      provideRouter([]),
      { provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ workspaceId })) } },
      { provide: AuthSessionFacade, useValue: {
        currentUser: () => DEFAULT_AUTH_SESSION.currentUser,
        currentTenant: () => DEFAULT_AUTH_SESSION.currentTenant,
      } },
      { provide: I18nService, useValue: { locale: () => 'en', localeTag: () => 'en' } },
      { provide: RealtimeFacade, useValue: { authorizationRevision: signal(0) } },
      { provide: WorkspaceSelectionFacade, useValue: {
        selection: signal({ status: 'selected', workspaceId }), transitionRevision: signal(0),
      } },
      { provide: AqApi, useValue: {
        read: (path: string) => {
          if (path === 'forms/workspace-access') return decision;
          if (path === 'survey-templates') return library;
          if (path.startsWith('survey-templates/')) return of({ items: [
            { id: 'current', title: 'Workshop registration', versionNo: 2 },
            { id: 'previous', title: 'First workshop draft', versionNo: 1 },
          ] });
          if (path === 'workspaces/forms-workspace/survey-forms')
            return of({ items: [{ id: 'source', title: 'Research interview feedback', state: 'published' }] });
          if (path.endsWith('/survey-forms/source')) return of({ id: 'source', title: 'Research interview feedback', state: 'published' });
          if (path === 'forms/source/versions') return of({ items: [{ id: 'version', versionNo: 1 }] });
          return of({ id: 'version', versionNo: 1, fields: [
            { fieldKey: 'question', label: 'What could we improve about the interview?', type: 'text', required: true },
          ] });
        },
        command: () => NEVER,
      } },
    ],
  })] };
}

export const Default = scenario(catalogue);
export const Empty = scenario(of({ items: [] }));
export const Loading = scenario(NEVER);
export const Unavailable = scenario(catalogue, of({ canOpenCatalogue: false }));
export const ErrorState = scenario(throwError(() => new HttpErrorResponse({ status: 503 })));
