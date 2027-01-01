import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular-vite';
import { type Observable, NEVER, of, throwError } from 'rxjs';

import { AuthSessionFacade, DEFAULT_AUTH_SESSION } from '../../core/auth/auth-session.facade';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { ActiveWorkspaceFacade } from '../../core/workspace/active-workspace.facade';
import { WorkspaceSelectionFacade } from '../../core/workspace/workspace-selection.facade';
import { AqApi } from './aq-api';
import { AqSurveyCreation } from './aq-survey-creation';

const meta: Meta<AqSurveyCreation> = {
  title: 'Features/Forms/Creation',
  component: AqSurveyCreation,
  parameters: { layout: 'fullscreen' },
};
export default meta;

type Story = StoryObj<AqSurveyCreation>;

const workspace = { id: 'research-workspace', label: 'Research and workshops' };
const access = of({ canOpenCatalogue: true });
const library = of({ items: [
  { id: 'workshop-signup', title: 'Workshop registration and accessibility requirements', versionId: 'workshop-current' },
  { id: 'research-intake', title: 'Research interview intake', versionId: 'intake-current' },
  { id: 'course-feedback', title: 'End-of-course feedback', versionId: 'course-current' },
] });

function scenario(receipt: Observable<unknown>, libraryPage: Observable<unknown> | null = null, from = ''): Story {
  return { decorators: [applicationConfig({
    providers: [
      provideRouter([]),
      { provide: ActivatedRoute, useValue: {
        queryParamMap: of(convertToParamMap({ from })), paramMap: of(convertToParamMap({ workspaceId: workspace.id })),
        snapshot: { fragment: libraryPage ? 'templates' : null },
      } },
      { provide: AuthSessionFacade, useValue: {
        currentUser: () => DEFAULT_AUTH_SESSION.currentUser,
        currentTenant: () => DEFAULT_AUTH_SESSION.currentTenant,
      } },
      { provide: I18nService, useValue: { locale: () => 'en', localeTag: () => 'en' } },
      { provide: RealtimeFacade, useValue: { authorizationRevision: signal(0), initialSynchronizationSettled: signal(true) } },
      { provide: ActiveWorkspaceFacade, useValue: { activeWorkspace: signal(workspace) } },
      { provide: WorkspaceSelectionFacade, useValue: {
        selection: signal({ status: 'selected', workspaceId: workspace.id }), transitionRevision: signal(0),
      } },
      { provide: AqApi, useValue: {
        read: (path: string) => {
          if (path === 'forms/workspace-access') return receipt;
          if (path === 'forms/example-source/versions') return of({ items: [{ id: 'example-version', versionNo: 3 }] });
          if (path === 'forms/example-source/versions/example-version') return of({
            id: 'example-version', versionNo: 3, fields: [
              { fieldKey: 'ideas', label: 'What would you change about this workshop?', type: 'text', required: true },
            ],
          });
          if (path.endsWith('/survey-forms/example-source')) return of({ id: 'example-source', title: 'Example workshop', state: 'published' });
          return libraryPage;
        },
        command: () => NEVER,
      } },
    ],
  })] };
}

export const Default = scenario(access);
export const Templates = scenario(access, library);
export const EmptyLibrary = scenario(access, of({ items: [] }));
export const Loading = scenario(NEVER);
export const Unauthorized = scenario(of({ canOpenCatalogue: false }));
export const ErrorState = scenario(throwError(() => new HttpErrorResponse({ status: 503 })));

export const DuplicatePublishedSurvey = scenario(access, null, 'example-source');
