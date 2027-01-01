import { provideHttpClient } from '@angular/common/http';
import { signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular-vite';
import { NEVER, of, throwError, type Observable } from 'rxjs';
import { AuthSessionFacade, DEFAULT_AUTH_SESSION } from '../../core/auth/auth-session.facade';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { WorkspaceSelectionFacade } from '../../core/workspace/workspace-selection.facade';
import { WorkspacesFacade } from '../workspaces/workspaces.facade';
import { AqApi, type EventListPage } from './aq-api';
import { AqManagementIndex } from './aq-management-index';

const meta: Meta<AqManagementIndex> = {
  title: 'Features/Forms/Presentation events',
  component: AqManagementIndex,
  parameters: { layout: 'fullscreen' },
};
export default meta;
type Story = StoryObj<AqManagementIndex>;

function scenario(events: Observable<EventListPage>): Story {
  return {
    decorators: [applicationConfig({ providers: [
      provideRouter([]), provideHttpClient(),
      { provide: AqApi, useValue: { events: () => events } },
      { provide: AuthSessionFacade, useValue: {
        session: () => DEFAULT_AUTH_SESSION,
        currentUser: () => DEFAULT_AUTH_SESSION.currentUser,
        currentTenant: () => DEFAULT_AUTH_SESSION.currentTenant,
      } },
      { provide: RealtimeFacade, useValue: { authorizationRevision: signal(0) } },
      { provide: WorkspaceSelectionFacade, useValue: {
        selection: signal({ status: 'none', workspaceId: null }), transitionRevision: signal(0),
      } },
      { provide: WorkspacesFacade, useValue: { dashboard: signal({ status: 'ready', workspaces: [] }) } },
    ] })],
  };
}

const items = [
  { id: 'fair', title: 'Student research fair', startsAt: '2026-12-18T05:00:00Z', relatedScope: { projectId: 'research' } },
  { id: 'debate', title: 'Community debate showcase', startsAt: '2027-01-10T04:30:00Z', relatedScope: { projectId: 'debate' } },
];

export const Directory = scenario(of({ items, totalCount: items.length }));
export const Empty = scenario(of({ items: [], totalCount: 0 }));
export const Loading = scenario(NEVER);
export const ErrorState = scenario(throwError(() => new Error('Could not load events.')));
