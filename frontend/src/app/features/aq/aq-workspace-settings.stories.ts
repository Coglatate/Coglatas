import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { ActivatedRoute, convertToParamMap, provideRouter, withDisabledInitialNavigation } from '@angular/router';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular-vite';
import { expect, userEvent, within } from 'storybook/test';
import { NEVER, of, throwError } from 'rxjs';
import { AuthSessionFacade } from '../../core/auth/auth-session.facade';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { WorkspaceSelectionFacade } from '../../core/workspace/workspace-selection.facade';
import { AqApi } from './aq-api';
import { AqWorkspaceSurveys } from './aq-workspace-surveys';

const workspaceId = 'workshop';
const formId = 'workshop-feedback';
const form = {
  id: formId, title: 'Workshop feedback', description: 'Tell us what would make the next workshop more useful.',
  versionNo: 1, canPublishFirstVersion: true, canReadHistory: true,
};
const updatedTitle = 'Workshop follow-up feedback';
const entries = { items: [
  { id: 'draft-save', recordedAtUtc: '2026-01-10T12:30:00Z', kind: 'draft-saved', draftRevision: 3 },
  { id: 'created', recordedAtUtc: '2026-01-10T12:00:00Z', kind: 'created' },
] };
const draft = {
  revision: 3, questions: [{ field: { fieldKey: 'improvement', label: 'What would you change?', type: 'text', required: false } }],
};
type Scenario = 'ready' | 'loading' | 'saving' | 'confirmed' | 'failed' | 'conflict' | 'readOnly' | 'revoked';

function dependencies(scenario: Scenario, view: 'edit' | 'catalogue' = 'edit', locale: 'en' | 'ja' = 'en') {
  const projection = scenario === 'readOnly'
    ? { ...form, versionNo: 2, canPublishFirstVersion: false, canReadHistory: false, canEditPublishedMetadata: false }
    : form;
  return applicationConfig({
    providers: [
      provideRouter([], withDisabledInitialNavigation()),
      { provide: ActivatedRoute, useValue: {
        snapshot: { data: { surveyWorkspaceView: view } },
        queryParamMap: of(convertToParamMap({})),
        paramMap: of(convertToParamMap(view === 'catalogue' ? { workspaceId } : { workspaceId, formId })),
      } },
      { provide: AuthSessionFacade, useValue: {
        currentUser: () => ({ userId: 'operator' }),
        currentTenant: () => ({ tenantId: 'story-tenant', isAvailable: true, isPlatformScope: false }),
      } },
      { provide: RealtimeFacade, useValue: { authorizationRevision: signal(0), initialSynchronizationSettled: signal(true) } },
      { provide: WorkspaceSelectionFacade, useValue: { selection: signal({ workspaceId }) } },
      { provide: I18nService, useValue: {
        locale: () => locale, localeTag: () => locale,
        formatDateTime: (value: string, options: Intl.DateTimeFormatOptions) =>
          new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(new Date(value)),
      } },
      { provide: AqApi, useValue: {
        read: (path: string) => {
          switch (path) {
            case 'forms/workspace-access': return of({ canOpenCatalogue: true, defaultTemplateMode: 'required' });
            case 'workspaces/' + workspaceId + '/survey-forms': return of({ items: [
              form, { ...form, id: 'extended-feedback', title: 'Research workshop feedback and follow-up discussion — 研究発表会アンケート',
                description: 'Review the sessions, share suggestions, and help plan the next workshop.' },
            ] });
            case 'workspaces/' + workspaceId + '/survey-forms/' + formId:
              return scenario === 'loading' ? NEVER : of(projection);
            case 'forms/' + formId + '/question-draft': return of(draft);
            case 'forms/' + formId + '/history': return of(entries);
            default: return throwError(() => new HttpErrorResponse({ status: 404 }));
          }
        },
        command: (method: string, path: string) => {
          if (method !== 'PATCH' || path !== 'forms/' + formId + '/metadata') {
            return throwError(() => new HttpErrorResponse({ status: 404 }));
          }
          if (scenario === 'saving') return NEVER;
          if (scenario === 'failed') return throwError(() => new HttpErrorResponse({ status: 503 }));
          if (scenario === 'conflict') return throwError(() => new HttpErrorResponse({ status: 409 }));
          if (scenario === 'revoked') return throwError(() => new HttpErrorResponse({ status: 403 }));
          return of({ ...form, title: updatedTitle });
        },
      } },
    ],
  });
}

const meta: Meta<AqWorkspaceSurveys> = {
  title: 'Features/Forms/Workspace Settings',
  component: AqWorkspaceSurveys,
  parameters: { layout: 'fullscreen' },
};

export default meta;
type Story = StoryObj<AqWorkspaceSurveys>;

function story(scenario: Scenario): Story {
  return {
    decorators: [dependencies(scenario)],
    play: async ({ canvasElement }) => {
      const canvas = within(canvasElement);
      if (scenario === 'loading') {
        await expect(await canvas.findByRole('status')).toHaveTextContent('Loading…');
        return;
      }
      await userEvent.click(await canvas.findByRole('button', { name: /^Settings$/ }));
      const settings = within(await canvas.findByRole('region', { name: 'General' }));
      if (scenario === 'ready') {
        await userEvent.click(await canvas.findByRole('button', { name: 'Form history · ' + form.title }));
        await expect(await canvas.findByText(/Draft saved/)).toBeVisible();
        return;
      }
      if (scenario === 'readOnly') {
        await expect(settings.queryByRole('button', { name: /Edit .*details/ })).toBeNull();
        await expect(canvas.queryByRole('button', { name: /Form history/ })).toBeNull();
        return;
      }
      await userEvent.click(await settings.findByRole('button', { name: 'Edit draft details · ' + form.title }));
      const title = await settings.findByRole('textbox', { name: 'Survey title' });
      await userEvent.clear(title);
      await userEvent.type(title, updatedTitle);
      await userEvent.click(settings.getByRole('button', { name: 'Save draft details' }));
      switch (scenario) {
        case 'saving':
          await expect(title).toBeDisabled();
          break;
        case 'confirmed':
          await expect(await settings.findByText('Form details saved.', { exact: true })).toBeVisible();
          break;
        case 'failed':
          await expect(await canvas.findByRole('alert')).toHaveTextContent('The survey drafts could not be loaded or changed.');
          await expect(title).toHaveValue(updatedTitle);
          break;
        case 'conflict':
          await expect(await canvas.findByRole('alert')).toHaveTextContent('The survey changed.');
          await expect(title).toHaveValue(updatedTitle);
          break;
        case 'revoked':
          await expect(await canvas.findByRole('alert')).toHaveTextContent('This survey workspace or draft is unavailable.');
          await expect(canvas.queryByRole('region', { name: 'General' })).toBeNull();
          break;
      }
    },
  };
}

export const Ready = story('ready');
export const Loading = story('loading');
export const Saving = story('saving');
export const Confirmed = story('confirmed');
export const SaveFailed = story('failed');
export const Conflict = story('conflict');
export const ReadOnly = story('readOnly');
export const PermissionRevoked = story('revoked');

export const Catalogue: Story = { decorators: [dependencies('ready', 'catalogue')] };
export const CatalogueJapanese: Story = { decorators: [dependencies('ready', 'catalogue', 'ja')] };
