import type { AqPublicBranchSnapshot } from './aq-public-branch-path';
import type { AqSurveyTheme } from './aq-survey-theme';
import { HttpBackend, HttpClient, HttpErrorResponse } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { Observable, catchError, map, switchMap, throwError } from 'rxjs';
import { CsrfTokenService } from '../../core/auth/csrf-token.service';
import type { AppLocale } from '../../core/i18n/i18n.service';

export type AnswerValue = string | number | boolean | string[];
export type SurveyLabelTranslations = Partial<Record<AppLocale, string>>;
export interface WorkspaceSurveyContentSettings {
  defaultLanguage: AppLocale;
  instructionsJa?: string | null;
  instructionsEn?: string | null;
}
export interface WorkspaceSurveyLocalizedContent extends WorkspaceSurveyContentSettings {
  defaultInstructions?: string | null;
}
export interface SurveySection {
  sectionKey: string;
  label: string;
  labelTranslations?: SurveyLabelTranslations;
}

export interface SurveyField {
  fieldKey: string;
  label: string;
  type: 'text' | 'number' | 'scale' | 'date' | 'boolean' | 'singleChoice' | 'multipleChoice';
  required: boolean;
  options?: { optionKey: string; label: string; labelTranslations?: SurveyLabelTranslations }[];
  constraints?: {
    minLength?: number;
    maxLength?: number;
    minimum?: number;
    maximum?: number;
    step?: number;
    minimumDate?: string;
    maximumDate?: string;
    minChoices?: number;
    maxChoices?: number;
    choiceOrderVersion?: number;
    section?: SurveySection;
    labelTranslations?: SurveyLabelTranslations;
  };
}
export type ReceptionReason = 'responseCapacityExhausted' | 'notStarted' | 'windowExpired' | 'manualStop' | 'deactivated';

export interface PublicSurveyAttempt {
  reference: string;
  orderAlgorithmVersion: number;
  orderSeed: string;
  expiresAtUtc: string;
}
export interface PublicSurvey {
  branchSnapshot?: AqPublicBranchSnapshot;
  headerImage?: {
    id: string;
    isDecorative: boolean;
    alternativeText?: string | null;
    placement: 'start' | 'center' | 'end';
  } | null;
  attempt?: PublicSurveyAttempt;
  title: string;
  versionRef: string;
  schemaDigest: string;
  fields: SurveyField[];
  nameMode: 'anonymous' | 'optionalName' | 'requiredName';
  accountOptInAvailable: boolean;
  receptionState: 'open' | 'closed';
  receptionReason?: ReceptionReason;
  requiresConfirmation?: boolean;
  localMarkerKey: string;
  notice: string;
  descriptionMarkdown?: string;
  contentLocalization?: WorkspaceSurveyLocalizedContent;
  theme?: AqSurveyTheme;
}
export interface ProgramEntry {
  surveyEntryRef: string;
  title?: string;
  startAt?: string;
  endAt?: string;
  venue?: string;
  presenterDisplayNames?: string[];
}
export interface ProgramFilters {
  search?: string;
  venue?: string;
  from?: string;
  until?: string;
}

export interface Program {
  filters?: ('search' | 'venue' | 'time')[];
  title?: string;
  timeZone?: string;
  presentations: ProgramEntry[];
  nextCursor?: string;
}
export interface PublicSurveyReceipt {
  accepted: true;
  confirmationMessage?: string | null;
}

export interface Submission {
  attemptReference?: string;
  versionRef: string;
  schemaDigest: string;
  answers: { fieldKey: string; value: AnswerValue }[];
  name?: string;
  accountOptIn?: boolean;
}
export interface Page<T> { items: T[]; nextCursor?: string }

export const AQ_FEEDBACK_WORKSPACES_PAGE_SIZE = '100';
export interface AqFeedbackWorkspaceRef {
  presentation: { id: string; eventId: string; title: string };
  capabilities?: { exportAggregate: boolean; exportDetail: boolean };
}
interface Envelope<T> { data: T }
export interface AqEventScope {
  relatedScope?: { workspaceId?: string };
  id?: string;
  projectId?: string;
  status?: string | number;
  canManage?: boolean;
  title?: string;
  description?: string | null;
  location?: string | null;
  startsAt?: string;
  endsAt?: string;
}

export type AqEventDetailsPatch = Partial<Pick<AqEventScope, 'title' | 'description' | 'location' | 'startsAt' | 'endsAt'>>;

export interface ManageableEventCandidate {
  id: string;
  title: string;
  startsAt: string;
  relatedScope: { projectId?: string };
}
export interface EventListPage { items: ManageableEventCandidate[]; totalCount: number }

export function aqSegment(value: string): string {
  return encodeURIComponent(value);
}

export const AQ_PRESENTATION_FEEDBACK_TEMPLATE = 'presentation-feedback-v1';

export function surveyFormCreateBody(scopeType: 'workspace' | 'project' | 'group', scopeId: string, title: string,
  standardTemplateVersion?: string, description?: string) {
  return { owner: { scopeType, scopeId }, purpose: 'survey', title,
    ...(standardTemplateVersion ? { standardTemplateVersion } : {}),
    ...(description ? { description } : {}) };
}

@Injectable({ providedIn: 'root' })
export class AqApi {
  private readonly http = inject(HttpClient);
  private readonly publicHttp = new HttpClient(inject(HttpBackend));
  private readonly csrf = inject(CsrfTokenService);

  program(code: string, cursor?: string, filters?: ProgramFilters): Observable<Program> {
    return this.publicHttp.get<Envelope<Program>>(
      '/api/v1/public/events/' + aqSegment(code) + '/presentations',
      { withCredentials: true, params: { ...filters, ...(cursor ? { cursor } : {}) } },
    ).pipe(map(response => response.data));
  }

  form(code: string, requestAttempt = false): Observable<PublicSurvey> {
    return this.publicHttp.get<Envelope<PublicSurvey>>('/api/v1/public/surveys/' + aqSegment(code), {
      withCredentials: true,
      ...(requestAttempt ? { params: { attemptProtocol: '1' } } : {}),
    }).pipe(map(response => response.data));
  }

  submit(code: string, body: Submission, key: string): Observable<PublicSurveyReceipt> {
    const url = '/api/v1/public/surveys/' + aqSegment(code) + '/submissions';
    const post = () => this.csrf.ensureToken('aq-public').pipe(
      switchMap(csrf => this.publicHttp.post<Envelope<PublicSurveyReceipt>>(url, body, {
        withCredentials: true,
        headers: { [csrf.headerName]: csrf.token, 'Idempotency-Key': key },
      })),
    );
    // A guest POST follows its own session policy. A definitive CSRF rejection can refresh
    // once, keeping the original body and key and avoiding the signed-in redirect interceptor.
    return post().pipe(
      catchError((error: unknown) => {
        if (error instanceof HttpErrorResponse && error.status === 403 && error.error?.error?.code === 'CsrfRejected') {
          this.csrf.clearToken();
          return post();
        }
        return throwError(() => error);
      }),
      map(response => {
        if (response.data?.accepted !== true) throw new Error('Invalid AQ submission receipt');
        return response.data;
      }),
    );
  }

  events(page: number, archived = false): Observable<EventListPage> {
    return this.http.get<EventListPage>('/api/events', {
      params: { page, pageSize: 25, ...(archived ? { status: 'Archived' } : {}) },
    });
  }

  eventScope(id: string): Observable<AqEventScope> {
    return this.http.get<AqEventScope>('/api/events/' + aqSegment(id));
  }

  updateEventDetails(id: string, body: AqEventDetailsPatch): Observable<AqEventScope> {
    return this.http.patch<AqEventScope>('/api/events/' + aqSegment(id), body).pipe(map(receipt => {
      if (receipt?.id !== id) throw new Error('The Event update receipt did not match the request.');
      return receipt;
    }));
  }

  publishDraftEvent(id: string, projectId: string): Observable<void> {
    return this.command<{ id: string; projectId: string; status: string }>('POST',
      'events/' + aqSegment(id) + '/publish', {}).pipe(map(receipt => {
      if (receipt?.id !== id || receipt.projectId !== projectId || receipt.status !== 'published')
        throw new Error('The Event publication receipt did not match the request.');
    }));
  }

  projectWorkspaceMembers(projectId: string): Observable<{ userId: string; displayName: string }[]> {
    return this.http.get<{ workspaceId: string }>('/api/projects/' + aqSegment(projectId)).pipe(
      switchMap(project => this.http.get<{ userId: string; displayName: string }[]>(
        '/api/workspaces/' + aqSegment(project.workspaceId) + '/members',
      )),
    );
  }

  read<T>(path: string, params: Record<string, string> = {}): Observable<T> {
    return this.http.get<Envelope<T>>('/api/v1/core/' + path, { params }).pipe(map(response => response.data));
  }

  command<T>(method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body: unknown, key?: string): Observable<T> {
    return this.http.request<Envelope<T>>(method, '/api/v1/core/' + path, {
      body,
      headers: key ? { 'Idempotency-Key': key } : {},
    }).pipe(map(response => response.data));
  }

  download(path: string, params: Record<string, string | readonly string[]> = {}): Observable<Blob> {
    return this.http.get('/api/v1/core/' + path, { params, responseType: 'blob' });
  }
}
