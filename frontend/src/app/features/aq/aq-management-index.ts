import { Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { AuthSessionFacade } from '../../core/auth/auth-session.facade';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { WorkspaceSelectionFacade } from '../../core/workspace/workspace-selection.facade';
import { AqApi, type ManageableEventCandidate } from './aq-api';
import { AqEventCreatePanel } from './aq-event-create-panel';
import { AqWorkspaceAccessPanel } from './aq-workspace-access-panel';

const copy = {
  en: {
    forms: 'Forms home', feedback: 'Presentation feedback', title: 'Presentation events',
    active: 'Current events', archived: 'Archived events',
    events: 'Project presentation events', loading: 'Loading events…', error: 'Could not load this page of events.',
    unavailable: 'Select a tenant to see its presentation events.', retry: 'Retry this page',
    empty: 'No presentation events found on this page.', previous: 'Previous page', next: 'Next page',
    pagination: 'Event pages', page: (value: number) => `Page ${value}`,
  },
  ja: {
    forms: 'フォームのホーム', feedback: '発表一覧へ', title: '発表イベント',
    active: '現在のイベント', archived: 'アーカイブ済みイベント',
    events: 'プロジェクトの発表イベント', loading: '読み込み中…', error: 'イベント一覧を読み込めませんでした。',
    unavailable: '発表イベントを表示するにはテナントを選択してください。', retry: '再読み込み',
    empty: 'このページに対象のイベントはありません。', previous: '前のページ', next: '次のページ',
    pagination: 'イベント一覧のページ', page: (value: number) => `${value}ページ目`,
  },
} as const;

@Component({
  imports: [RouterLink, AqWorkspaceAccessPanel, AqEventCreatePanel],
  styleUrls: ['./aq-page.css', './aq-management-index.css'],
  templateUrl: './aq-management-index.html',
})
export class AqManagementIndex {
  protected readonly i18n = inject(I18nService);
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  protected readonly workspaceSelection = inject(WorkspaceSelectionFacade).selection;
  protected readonly dateOptions = { dateStyle: 'medium', timeStyle: 'short' } as const;
  private readonly api = inject(AqApi);
  private readonly auth = inject(AuthSessionFacade);
  private readonly realtime = inject(RealtimeFacade);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly scope = computed(() => {
    const account = this.auth.currentUser()?.userId;
    const tenant = this.auth.currentTenant();
    if (!account || !tenant?.isAvailable || tenant.isPlatformScope) return null;
    return JSON.stringify([account, tenant.tenantId, this.realtime.authorizationRevision()]);
  });
  protected readonly operatorContexts = computed(() => [{ key: this.scope() }]);
  private readonly result = signal<{ scope: string; page: number; items: ManageableEventCandidate[]; next: boolean } | null>(null);
  protected readonly current = computed(() => {
    const result = this.result();
    return result?.scope === this.scope() ? result : null;
  });
  private requestId = 0;
  protected readonly archived = signal(false);
  protected readonly pending = signal(false);
  protected readonly failedPage = signal<number | null>(null);

  constructor() {
    effect(() => {
      const scope = this.scope();
      this.archived();
      this.requestId++;
      this.result.set(null);
      this.pending.set(false);
      this.failedPage.set(null);
      if (scope) untracked(() => this.load(1));
    });
  }

  protected load(page: number): void {
    const scope = this.scope();
    if (!scope || page < 1 || this.pending()) return;
    const requestId = ++this.requestId;
    this.pending.set(true);
    this.failedPage.set(null);
    const request = this.archived() ? this.api.events(page, true) : this.api.events(page);
    request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: response => {
        if (this.requestId !== requestId || scope !== this.scope()) return;
        this.result.set({
          scope, page, items: response.items.filter(event => !!event.relatedScope.projectId),
          next: page * 25 < response.totalCount,
        });
        this.pending.set(false);
      },
      error: () => {
        if (this.requestId !== requestId || scope !== this.scope()) return;
        this.result.set(null);
        this.failedPage.set(page);
        this.pending.set(false);
      },
    });
  }
}
