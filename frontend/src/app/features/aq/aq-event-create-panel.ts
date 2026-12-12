import { HttpClient } from '@angular/common/http';
import { Component, DestroyRef, computed, inject, linkedSignal, signal } from '@angular/core';
import { takeUntilDestroyed, toObservable, toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { catchError, finalize, map, of, startWith, switchMap } from 'rxjs';

import { AuthSessionFacade } from '../../core/auth/auth-session.facade';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { WorkspaceSelectionFacade } from '../../core/workspace/workspace-selection.facade';
import { AqApi, aqSegment } from './aq-api';

const pageSize = 25;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

interface Scope { key: string; workspaceId: string }
interface ProjectChoice { id: string; title: string }
interface ProjectPage {
  key: string;
  items: ProjectChoice[];
  totalCount: number;
  state: 'loading' | 'ready' | 'error';
}
interface AccessQuery { key: string; workspaceId: string; projectId: string }
interface AccessResult { key: string; allowed: boolean | null; loading: boolean }
interface CreateResult { key: string; state: 'invalid' | 'uncertain' | 'created'; eventId?: string }

const copy = {
  en: {
    heading: 'Create a presentation event', open: 'New draft event', close: 'Close',
    workspace: 'Select a workspace first.', projects: 'Open Projects',
    loading: 'Checking projects and permissions…', error: 'Projects or permissions could not be verified.',
    empty: 'No accessible projects on this page.', choose: 'Select a project', project: 'Project',
    previous: 'Previous projects', next: 'More projects', retry: 'Reload projects and permissions',
    denied: 'Event creation or AQ management is not available in this project.',
    hint: 'Creates a private draft only. Set up the survey and reception separately. Times use your browser time zone.',
    title: 'Event title', start: 'Start', end: 'End', create: 'Create draft event',
    invalid: 'Enter a title of at most 240 characters and a valid time range.',
    uncertain: 'Creation was not confirmed. Check existing events before attempting another create.',
    created: 'Draft event created.', manage: 'Open event management',
  },
  ja: {
    heading: '発表イベントを作成', open: '新しいイベントの下書き', close: '閉じる',
    workspace: '先にワークスペースを選択してください。', projects: 'プロジェクトを開く',
    loading: 'プロジェクトと権限を確認しています…', error: 'プロジェクトまたは権限を確認できませんでした。',
    empty: 'このページにアクセス可能なプロジェクトがありません。', choose: 'プロジェクトを選択', project: 'プロジェクト',
    previous: '前のプロジェクト', next: '次のプロジェクト', retry: 'プロジェクトと権限を再読み込み',
    denied: 'このプロジェクトでイベントを作成する権限またはAQ管理権限がありません。',
    hint: '非公開の下書きのみを作成します。アンケートと受付は別途設定します。日時はブラウザのタイムゾーンです。',
    title: 'イベント名', start: '開始日時', end: '終了日時', create: 'イベントの下書きを作成',
    invalid: '240文字以内のイベント名と正しい日時を入力してください。',
    uncertain: '作成結果を確認できませんでした。再作成する前に既存イベントを確認してください。',
    created: 'イベントの下書きを作成しました。', manage: 'イベント管理を開く',
  },
};

@Component({
  selector: 'app-aq-event-create-panel',
  imports: [RouterLink],
  styleUrl: './aq-page.css',
  template: `
    <section class="aq-page aq-panel" [attr.lang]="i18n.localeTag()">
      <h2>{{ labels().heading }}</h2>
      <button type="button" data-testid="aq-event-create-toggle" [attr.aria-expanded]="open()"
              [disabled]="pending()" (click)="open.set(!open())">
        {{ open() ? labels().close : labels().open }}
      </button>
      @if (open()) {
        @if (!scope()) {
          <p>{{ labels().workspace }}</p>
          <a routerLink="/workspaces">{{ labels().workspace }}</a>
        } @else if (projects()?.state === 'error') {
          <p role="alert">{{ labels().error }}</p>
          <button type="button" (click)="refresh()">{{ labels().retry }}</button>
        } @else if (projects()?.state !== 'ready') {
          <p role="status">{{ labels().loading }}</p>
        } @else if (projects(); as current) {
          <p>{{ labels().hint }}</p>
          @if (!current.items.length) {
            <p>{{ labels().empty }}</p>
            <a routerLink="/projects">{{ labels().projects }}</a>
          } @else {
            <label>{{ labels().project }}
              <select data-testid="aq-event-project" [disabled]="pending()" (change)="choose($event)">
                <option value="" disabled [selected]="!chosen()">{{ labels().choose }}</option>
                @for (project of current.items; track project.id) {
                  <option [value]="project.id" [selected]="chosen()?.projectId === project.id">{{ project.title }}</option>
                }
              </select>
            </label>
          }
          <div class="aq-actions">
            @if (page() > 1) {
              <button type="button" [disabled]="pending()" (click)="setPage(page() - 1)">{{ labels().previous }}</button>
            }
            @if (page() * pageLimit < current.totalCount) {
              <button type="button" [disabled]="pending()" (click)="setPage(page() + 1)">{{ labels().next }}</button>
            }
          </div>
          @if (chosen()) {
            @if (access()?.loading !== false) {
              <p role="status">{{ labels().loading }}</p>
            } @else if (access()?.allowed === false) {
              <p role="alert">{{ labels().denied }}</p>
            } @else if (access()?.allowed !== true) {
              <p role="alert">{{ labels().error }}</p>
            } @else {
              <form (submit)="create($event, title.value, start.value, end.value)">
                <label>{{ labels().title }}<input #title data-testid="aq-event-title" maxlength="240" required [disabled]="pending()" /></label>
                <label>{{ labels().start }}<input #start data-testid="aq-event-start" type="datetime-local" required [disabled]="pending()" /></label>
                <label>{{ labels().end }}<input #end data-testid="aq-event-end" type="datetime-local" required [disabled]="pending()" /></label>
                <button class="aq-primary" type="submit" data-testid="aq-event-create"
                        [disabled]="pending() || result()?.state === 'uncertain' || result()?.state === 'created'">{{ labels().create }}</button>
              </form>
            }
            @if (result(); as outcome) {
              @if (outcome.state === 'invalid') { <p role="alert">{{ labels().invalid }}</p> }
              @if (outcome.state === 'uncertain') { <p role="alert">{{ labels().uncertain }}</p> }
              @if (outcome.state === 'created' && access()?.allowed === true) {
                <p role="status">{{ labels().created }}</p>
                <a data-testid="aq-created-event" [routerLink]="['/aq/manage', outcome.eventId]">{{ labels().manage }}</a>
              }
            }
          }
          <button type="button" [disabled]="pending()" (click)="refresh()">{{ labels().retry }}</button>
        }
      }
    </section>
  `,
})
export class AqEventCreatePanel {
  protected readonly i18n = inject(I18nService);
  private readonly auth = inject(AuthSessionFacade);
  private readonly selection = inject(WorkspaceSelectionFacade);
  private readonly realtime = inject(RealtimeFacade);
  private readonly http = inject(HttpClient);
  private readonly api = inject(AqApi);
  private readonly destroy = inject(DestroyRef);
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  protected readonly open = signal(false);
  protected readonly pending = signal(false);
  protected readonly pageLimit = pageSize;
  private readonly revision = signal(0);
  protected readonly scope = computed<Scope | null>(() => {
    const session = this.auth.session();
    const tenant = session.currentTenant;
    const user = session.currentUser;
    const selected = this.selection.selection();
    const workspaceId = selected.workspaceId;
    if (!session.isAuthenticated || !user || !tenant?.isAvailable || tenant.isPlatformScope ||
        selected.status !== 'selected' || !workspaceId) return null;
    return { workspaceId, key: JSON.stringify([tenant.tenantId, user.userId, workspaceId,
      this.selection.transitionRevision(), this.realtime.authorizationRevision(), this.revision()]) };
  }, { equal: (previous, next) => previous?.key === next?.key });
  protected readonly page = linkedSignal(() => {
    this.scope();
    return 1;
  });
  private readonly query = computed(() => {
    const scope = this.scope();
    return this.open() && scope ? { ...scope, page: this.page(), key: scope.key + ':' + this.page() } : null;
  });
  private readonly projectState = toSignal(toObservable(this.query).pipe(
    switchMap(query => {
      if (!query) return of(null);
      return this.http.get<unknown>('/api/projects', { params: {
        workspaceId: query.workspaceId, page: query.page, pageSize,
      } }).pipe(
        map(body => readProjectPage(body, query.workspaceId, query.key)),
        catchError(() => of<ProjectPage>({ key: query.key, items: [], totalCount: 0, state: 'error' })),
        startWith<ProjectPage>({ key: query.key, items: [], totalCount: 0, state: 'loading' }),
      );
    }),
  ), { initialValue: null });
  protected readonly projects = computed(() => {
    const state = this.projectState();
    return state?.key === this.query()?.key ? state : null;
  });
  private readonly choice = signal<{ key: string; id: string } | null>(null);
  protected readonly chosen = computed<AccessQuery | null>(() => {
    const choice = this.choice();
    const query = this.query();
    const projects = this.projects();
    return choice && query && projects?.state === 'ready' && choice.key === query.key &&
      projects.items.some(project => project.id === choice.id)
      ? { workspaceId: query.workspaceId, projectId: choice.id, key: query.key + ':' + choice.id } : null;
  }, { equal: (previous, next) => previous?.key === next?.key });
  private readonly accessState = toSignal(toObservable(this.chosen).pipe(
    switchMap(query => query ? this.api.read<{ canCreateEvent: boolean }>(
      'projects/' + aqSegment(query.projectId) + '/aq-event-creation-access', { workspaceId: query.workspaceId },
    ).pipe(
      map(response => ({ key: query.key, allowed: typeof response?.canCreateEvent === 'boolean' ? response.canCreateEvent : null, loading: false })),
      catchError(() => of<AccessResult>({ key: query.key, allowed: null, loading: false })),
      startWith<AccessResult>({ key: query.key, allowed: null, loading: true }),
    ) : of(null)),
  ), { initialValue: null });
  protected readonly access = computed(() => {
    const state = this.accessState();
    return state?.key === this.chosen()?.key ? state : null;
  });
  private readonly outcome = signal<CreateResult | null>(null);
  protected readonly result = computed(() => {
    const outcome = this.outcome();
    return outcome?.key === this.chosen()?.key ? outcome : null;
  });

  protected refresh(): void {
    if (this.pending()) return;
    this.choice.set(null);
    this.revision.update(value => value + 1);
  }

  protected setPage(page: number): void {
    if (this.pending()) return;
    this.choice.set(null);
    this.page.set(page);
  }

  protected choose(event: Event): void {
    const query = this.query();
    if (this.pending() || !query) return;
    const id = (event.target as HTMLSelectElement).value;
    if (this.projects()?.items.some(item => item.id === id)) this.choice.set({ id, key: query.key });
  }

  protected create(event: Event, rawTitle: string, rawStart: string, rawEnd: string): void {
    event.preventDefault();
    const query = this.chosen();
    if (!query || this.pending() || this.access()?.allowed !== true ||
        this.result()?.state === 'created' || this.result()?.state === 'uncertain') return;
    const title = rawTitle.trim();
    const start = new Date(rawStart);
    const end = new Date(rawEnd);
    if (!title || title.length > 240 || !Number.isFinite(start.getTime()) ||
        !Number.isFinite(end.getTime()) || start >= end) {
      this.outcome.set({ key: query.key, state: 'invalid' });
      return;
    }
    this.pending.set(true);
    this.outcome.set(null);
    // Legacy event creation is not idempotent. Never replay an ambiguous
    // command automatically. Existing server authorization and CSRF own writes.
    this.http.post<unknown>('/api/events', {
      projectId: query.projectId, title, startsAt: start.toISOString(), endsAt: end.toISOString(), status: 0,
    }).pipe(
      map(value => readCreatedEvent(value, query.projectId)),
      takeUntilDestroyed(this.destroy),
      finalize(() => this.pending.set(false)),
    ).subscribe({
      next: eventId => {
        if (this.chosen()?.key === query.key)
          this.outcome.set({ key: query.key, state: 'created', eventId });
      },
      error: () => {
        if (this.chosen()?.key === query.key) this.outcome.set({ key: query.key, state: 'uncertain' });
      },
    });
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

function readProjectPage(value: unknown, workspaceId: string, key: string): ProjectPage {
  const page = record(value);
  if (!page || !Array.isArray(page['items']) || page['items'].length > pageSize ||
      typeof page['totalCount'] !== 'number' || !Number.isSafeInteger(page['totalCount']) ||
      page['totalCount'] < page['items'].length) throw new Error('Invalid project page');
  const items: ProjectChoice[] = [];
  for (const value of page['items']) {
    const row = record(value);
    if (!row || row['workspaceId'] !== workspaceId || typeof row['id'] !== 'string' ||
        !uuid.test(row['id']) || typeof row['title'] !== 'string' ||
        items.some(item => item.id === row['id'])) throw new Error('Invalid scoped project');
    items.push({ id: row['id'], title: row['title'] });
  }
  return { key, items, totalCount: page['totalCount'], state: 'ready' };
}

function readCreatedEvent(value: unknown, projectId: string): string {
  const row = record(value);
  if (!row || row['projectId'] !== projectId || row['workspaceId'] != null || row['groupId'] != null ||
      typeof row['id'] !== 'string' || !uuid.test(row['id']) ||
      (row['status'] !== 0 && row['status'] !== 'Draft'))
    throw new Error('Invalid draft event receipt');
  return row['id'];
}
