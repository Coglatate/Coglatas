import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular-vite';
import { NEVER, of, throwError } from 'rxjs';

import { AuthSessionFacade, DEFAULT_AUTH_SESSION } from '../../core/auth/auth-session.facade';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { WorkspaceSelectionFacade } from '../../core/workspace/workspace-selection.facade';
import { WorkspacesFacade } from '../workspaces/workspaces.facade';
import { AqApi } from './aq-api';
import { AqFormsHome } from './aq-forms-home';

const meta: Meta<AqFormsHome> = {
  title: 'Features/Forms/Home',
  component: AqFormsHome,
  parameters: { layout: 'fullscreen' },
};
export default meta;

type Story = StoryObj<AqFormsHome>;
const samplePage = {
  items: [
    { id: 'course-feedback', title: 'End-of-course feedback', description: 'Collect suggestions for the next course.', state: 'published' },
    { id: 'research-intake', title: 'Research interview intake', description: 'Ask potential interviewees about availability.', state: 'draft' },
    { id: 'workshop-signup', title: 'Spring workshop registration', state: 'published' },
  ],
};
const japanesePage = { items: [{
  id: 'community-survey',
  title: '学校内の研究および地域との共同プロジェクトについてのアンケート',
  description: '共同プロジェクトの振り返りを行い、次回の企画や参加方法についての意見を集めます。',
  state: 'draft',
}] };

function scenario(receipt = of(samplePage), locale: 'en' | 'ja' = 'en'): Story {
  return { decorators: [applicationConfig({
    providers: [
      provideRouter([]),
      { provide: AuthSessionFacade, useValue: {
        currentUser: () => DEFAULT_AUTH_SESSION.currentUser,
        currentTenant: () => DEFAULT_AUTH_SESSION.currentTenant,
      } },
      { provide: I18nService, useValue: { locale: () => locale, localeTag: () => locale } },
      { provide: RealtimeFacade, useValue: { authorizationRevision: signal(0) } },
      { provide: WorkspaceSelectionFacade, useValue: {
        selection: signal({ status: 'selected', workspaceId: 'forms-workspace' }),
        transitionRevision: signal(0),
      } },
      { provide: WorkspacesFacade, useValue: { dashboard: signal({ status: 'ready', workspaces: [{
        id: 'forms-workspace',
        displayName: locale === 'ja' ? '共同研究の企画と運営ワークスペース' : 'Research and workshops',
        capabilities: ['openWorkspace'],
      }] }) } },
      { provide: AqApi, useValue: { read: () => receipt } },
    ],
  })] };
}

export const Default = scenario();
export const Loading = scenario(NEVER);
export const Empty = scenario(of({ items: [] }));
export const ErrorState = scenario(throwError(() => new HttpErrorResponse({ status: 503 })));
export const Unauthorized = scenario(throwError(() => new HttpErrorResponse({ status: 404 })));
export const Japanese = scenario(of(japanesePage), 'ja');
