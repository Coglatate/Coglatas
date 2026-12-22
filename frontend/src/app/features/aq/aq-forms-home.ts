import { afterNextRender, Component, DestroyRef, Injector, computed, effect, inject, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { LucideCalendarDays, LucideEllipsis, LucideFileText, LucideLayoutGrid, LucideLibraryBig, LucideList, LucidePlus } from '@lucide/angular';
import { Subscription } from 'rxjs';

import { normalizeApiError } from '../../core/api/api-error.adapter';
import { AuthSessionFacade } from '../../core/auth/auth-session.facade';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { createLocalOpaqueId } from '../../core/security/client-id';
import { COGLATAS_WORKSPACE_PREFERENCE_STORAGE } from '../../core/workspace/workspace-preference.service';
import { WorkspaceSelectionFacade } from '../../core/workspace/workspace-selection.facade';
import { WorkspacesFacade } from '../workspaces/workspaces.facade';
import { AqApi, Page, aqSegment } from './aq-api';
import { AqFormHistory } from './aq-form-history';

type FormState = 'draft' | 'published' | 'archived';
type PublicState = 'awaitingLink' | 'open' | 'manualStop' | 'notStarted' | 'windowExpired';
type Layout = 'cards' | 'list';
type Sort = '' | 'title-asc' | 'title-desc' | 'recently-edited';
const recentPageSize = '3';
const layoutKey = 'coglatas.aq.forms.layout';
interface FormSummary {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly state: FormState;
  readonly versionNo?: number;
  readonly createdByCurrentActor?: boolean;
  readonly canReadHistory?: boolean;
  readonly canReadWorkspaceResponses?: boolean;
  readonly workspaceSubmittedResponseCount?: number;
  readonly workspacePublicationState?: PublicState;
  readonly createdAtUtc?: string;
  readonly lastEditedAtUtc?: string;
  readonly lifecycleRevision?: string;
}

interface Filters {
  readonly search: string;
  readonly state: FormState | '';
  readonly createdByMe: boolean;
  readonly reception: PublicState | '';
}

interface CatalogueState {
  readonly scope: string;
  readonly status: 'loading' | 'ready' | 'denied' | 'error';
  readonly page?: Page<FormSummary>;
}

const emptyFilters: Filters = { search: '', state: '', createdByMe: false, reception: '' };
const copy = {
  en: {
    archive: 'Archive form', restore: 'Restore form', cancel: 'Cancel',
    archivePrompt: 'Archiving removes this form from the active catalogue and closes response reception, including any linked Event campaigns.',
    restorePrompt: 'Restoring returns this form to the active catalogue with response reception closed.',
    archiveDone: 'Form archived.', restoreDone: 'Form restored.',
    lifecycleFailed: 'The form could not be updated. Refresh the catalogue before trying again.',
    heading: 'Forms', summary: 'Create surveys and manage the forms in your workspace.',
    scopedSurveys: 'Project and Group surveys',
    workspace: 'Workspace', select: 'Select a workspace', choose: 'Choose a workspace to see its forms.',
    workspaces: 'Open Workspaces', events: 'Presentation events', feedback: 'Presentation feedback',
    permissions: 'Operator access', recent: 'Recent forms', catalogue: 'Workspace forms', openCatalogue: 'Manage forms', create: 'New survey',
    creator: 'Creator', allCreators: 'Anyone', createdByMe: 'Created by me', createdOn: 'Created', editedOn: 'Last edited',
    search: 'Search by title or description', state: 'Form status', all: 'All active statuses',
    draft: 'Draft', published: 'Questions published', archived: 'Archived', apply: 'Apply filters', clear: 'Clear filters',
    layout: 'Catalogue layout', cards: 'Cards', list: 'List', loading: 'Loading forms…',
    workspaceLoading: 'Loading workspaces…', noWorkspace: 'No workspace is available.',
    workspaceError: 'Workspaces could not be loaded.',
    denied: 'You don’t have permission to open forms in this workspace.',
    error: 'The forms catalogue could not be loaded.', retry: 'Try again',
    empty: 'This workspace has no forms yet.', noMatches: 'No forms match your filters.',
    more: 'Load more forms', templates: 'Browse templates', personalTemplates: 'Manage templates', duplicate: 'Duplicate', responses: 'Responses', analytics: 'Analytics', preview: 'Preview', revision: 'Form revision',
    actions: 'Form actions', settings: 'Settings', publication: 'Publication', receptionFilter: 'Reception status', allReception: 'All reception statuses', reception: {
      awaitingLink: 'Response link pending', open: 'Accepting responses', manualStop: 'Reception closed',
      notStarted: 'Reception scheduled', windowExpired: 'Reception ended',
    },
    sort: 'Sort forms', defaultSort: 'Catalogue order', az: 'Title ascending', za: 'Title descending', recentlyEdited: 'Recently edited',
    shown: (count: string) => `${count} loaded`,
    submitted: (count: string) => `${count} submitted`,
  },
  ja: {
    archive: 'フォームをアーカイブ', restore: 'フォームを復元', cancel: 'キャンセル',
    archivePrompt: 'フォームを通常の一覧から除外し、関連するイベントキャンペーンを含めて回答受付を停止します。',
    restorePrompt: 'フォームを通常の一覧に戻します。回答受付は停止したままです。',
    archiveDone: 'フォームをアーカイブしました。', restoreDone: 'フォームを復元しました。',
    lifecycleFailed: 'フォームを更新できませんでした。一覧を読み込み直してから再試行してください。',
    heading: 'フォーム', summary: 'アンケートを作成し、ワークスペースのフォームを管理します。',
    scopedSurveys: 'プロジェクト・グループのアンケート',
    workspace: 'ワークスペース', select: 'ワークスペースを選択', choose: 'フォームを表示するワークスペースを選択してください。',
    workspaces: 'ワークスペースを開く', events: '発表イベント', feedback: '発表へのフィードバック',
    permissions: '運営者の権限設定', recent: '最近のフォーム', catalogue: 'ワークスペースのフォーム', openCatalogue: 'フォームを管理', create: '新しいアンケート',
    creator: '作成者', allCreators: 'すべての作成者', createdByMe: '自分が作成', createdOn: '作成日', editedOn: '最終編集日',
    search: '名前または説明で検索', state: 'フォームの状態', all: 'アーカイブされていないフォーム',
    draft: '下書き', published: '設問を公開済み', archived: 'アーカイブ済み', apply: '絞り込む', clear: '絞り込みを解除',
    layout: '一覧の表示形式', cards: 'カード', list: 'リスト', loading: 'フォームを読み込み中…',
    workspaceLoading: 'ワークスペースを読み込み中…', noWorkspace: '利用できるワークスペースがありません。',
    workspaceError: 'ワークスペースを読み込めませんでした。',
    denied: 'このワークスペースのフォームを開く権限がありません。',
    error: 'フォームの一覧を読み込めませんでした。', retry: '再試行',
    empty: 'このワークスペースにはまだフォームがありません。', noMatches: '条件に一致するフォームがありません。',
    more: 'さらに表示', templates: 'テンプレートを見る', personalTemplates: 'テンプレートを管理', duplicate: '複製', responses: '回答', analytics: '分析', preview: 'プレビュー', revision: 'フォームのリビジョン',
    actions: 'フォームの操作', settings: '設定', publication: '公開管理', receptionFilter: '回答受付状態', allReception: 'すべての受付状態', reception: {
      awaitingLink: '回答リンク未発行', open: '回答受付中', manualStop: '回答受付終了',
      notStarted: '回答受付予定', windowExpired: '回答受付期間終了',
    },
    sort: 'フォームの並べ替え', defaultSort: '一覧順', az: 'タイトルの昇順', za: 'タイトルの降順', recentlyEdited: '最近編集した順',
    submitted: (count: string) => "回答受付済み " + count + " 件",
    shown: (count: string) => `${count} 件を表示`,
  },
} as const;

@Component({
  imports: [RouterLink, AqFormHistory, LucideCalendarDays, LucideEllipsis, LucideFileText, LucideLayoutGrid, LucideLibraryBig, LucideList, LucidePlus],
  templateUrl: './aq-forms-home.html',
  styleUrl: './aq-forms-home.css',
})
export class AqFormsHome {
  protected readonly i18n = inject(I18nService);
  private readonly api = inject(AqApi);
  private readonly workspaces = inject(WorkspacesFacade);
  private readonly auth = inject(AuthSessionFacade);
  private readonly selection = inject(WorkspaceSelectionFacade);
  private readonly realtime = inject(RealtimeFacade);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly storage = inject(COGLATAS_WORKSPACE_PREFERENCE_STORAGE);

  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  protected readonly dashboard = this.workspaces.dashboard;
  protected readonly workspaceOptions = computed(() => {
    const dashboard = this.dashboard();
    return dashboard.status === 'ready'
      ? dashboard.workspaces.filter(workspace => workspace.capabilities.includes('openWorkspace'))
      : [];
  });
  protected readonly workspace = computed(() =>
    this.workspaceOptions().find(workspace => workspace.id === this.selection.selection().workspaceId));
  protected readonly workspaceLoading = computed(() =>
    this.dashboard().status === 'loading' || this.selection.selection().status === 'loading');

  private readonly scope = computed(() => {
    const workspace = this.workspace();
    const actor = this.auth.currentUser();
    const tenant = this.auth.currentTenant();
    if (!workspace || !actor || !tenant?.isAvailable || tenant.isPlatformScope) return null;
    return JSON.stringify([
      tenant.tenantId, actor.userId, workspace.id, this.selection.transitionRevision(), this.realtime.authorizationRevision(),
    ]);
  });
  private readonly state = signal<CatalogueState | null>(null);
  protected readonly view = computed(() => {
    const state = this.state();
    return state?.scope === this.scope() ? state : null;
  });
  protected readonly search = signal('');
  protected readonly publication = signal<FormState | ''>('');
  protected readonly createdByMe = signal(false);
  protected readonly reception = signal<PublicState | ''>('');
  protected readonly canFilterReception = signal(false);
  protected readonly layout = signal<Layout>(this.readLayout());
  protected readonly sort = signal<Sort>('');
  protected readonly filters = signal<Filters>(emptyFilters);
  protected readonly hasFilters = computed(() => {
    const { search, state, createdByMe, reception } = this.filters();
    return !!(search || state || createdByMe || reception);
  });
  private readonly dateFormatter = computed(() => new Intl.DateTimeFormat(this.i18n.localeTag(), { dateStyle: 'medium' }));
  protected readonly canOpenCatalogue = computed(() => !!this.view()?.page);
  private readonly fullAuthoringScope = signal<string | null>(null);
  protected readonly canUseFullAuthoring = computed(() =>
    this.canOpenCatalogue() && this.fullAuthoringScope() === this.scope());
  private activeRequest?: Subscription;
  private recentRequest?: Subscription;
  private readonly recent = signal<{ scope: string; items: readonly FormSummary[] } | null>(null);
  protected readonly recentForms = computed(() => {
    const recent = this.recent();
    return recent?.scope === this.scope() && this.view()?.status !== 'denied' ? recent.items : [];
  });
  private failedCursor?: string;
  private lifecycleRequest?: Subscription;
  private lifecycleDialog?: HTMLDialogElement;
  protected readonly lifecycleForm = signal<FormSummary | null>(null);
  protected readonly changingLifecycle = signal(false);
  protected readonly lifecycleStatus = signal<'archiveDone' | 'restoreDone' | 'lifecycleFailed' | null>(null);

  constructor() {
    const owner = createLocalOpaqueId('aq-survey-catalogue');
    effect(onCleanup => {
      const workspaceId = this.scope() ? this.workspace()?.id : null;
      if (workspaceId) {
        onCleanup(untracked(() => this.realtime.registerSubscription(owner,
          { subscriptionType: 'workspace', resourceId: workspaceId }, () => this.refreshCatalogue())));
      }
    });
    this.destroyRef.onDestroy(this.realtime.registerCatchUp(owner, () => this.refreshCatalogue()));
    this.realtime.durableEvents$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(event => {
      if (event.eventType === 'Forms.SurveyCatalogueInvalidated.v1' && event.aggregateType === 'Workspace' &&
          event.aggregateId === this.workspace()?.id) this.refreshCatalogue();
    });
    effect(onCleanup => {
      const scope = this.scope();
      this.clearLifecycleReview();
      this.changingLifecycle.set(false);
      this.lifecycleStatus.set(null);
      this.search.set('');
      this.publication.set('');
      this.createdByMe.set(false);
      this.reception.set('');
      this.canFilterReception.set(false);
      this.filters.set(emptyFilters);
      this.state.set(null);
      this.recent.set(null);
      this.fullAuthoringScope.set(null);
      const workspace = untracked(this.workspace);
      let accessRequest: Subscription | undefined;
      if (scope && workspace) untracked(() => {
        accessRequest = this.api.read<{ canOpenCatalogue: boolean; onlyOwnAuthoring?: boolean }>(
          'forms/workspace-access', { workspaceId: workspace.id },
        ).subscribe({
          next: access => {
            if (scope === this.scope() && access?.canOpenCatalogue === true &&
                (access.onlyOwnAuthoring === undefined || access.onlyOwnAuthoring === false)) {
              this.fullAuthoringScope.set(scope);
            }
          },
          error: () => {
            if (scope === this.scope()) this.fullAuthoringScope.set(null);
          },
        });
        this.loadRecent(scope);
        this.load();
      });
      onCleanup(() => {
        accessRequest?.unsubscribe();
        this.activeRequest?.unsubscribe();
        this.recentRequest?.unsubscribe();
        this.lifecycleRequest?.unsubscribe();
      });
    });
  }

  private refreshCatalogue(): void {
    const scope = this.scope();
    if (!scope) return;
    this.loadRecent(scope);
    this.load(undefined, true);
  }

  private clearLifecycleReview(): void {
    this.lifecycleDialog?.close();
    this.lifecycleDialog = undefined;
    this.lifecycleForm.set(null);
  }

  protected reviewLifecycle(form: FormSummary, dialog: HTMLDialogElement): void {
    const scope = this.scope();
    if (!scope || !form.lifecycleRevision || this.changingLifecycle()) return;
    this.lifecycleStatus.set(null);
    this.lifecycleForm.set(form);
    this.lifecycleDialog = dialog;
    afterNextRender({ write: () => {
      if (this.scope() === scope && this.lifecycleForm() === form && this.lifecycleDialog === dialog && !dialog.open) {
        dialog.showModal();
      }
    } }, { injector: this.injector });
  }

  protected confirmLifecycle(dialog: HTMLDialogElement, heading: HTMLElement): void {
    const scope = this.scope();
    const workspace = this.workspace();
    const form = this.lifecycleForm();
    if (!scope || !workspace || !form?.lifecycleRevision || this.changingLifecycle()) return;

    const restoring = form.state === 'archived';
    const path = 'workspaces/' + aqSegment(workspace.id) + '/survey-forms/' + aqSegment(form.id) + '/lifecycle';
    this.changingLifecycle.set(true);
    this.lifecycleRequest = this.api.command<boolean>('PATCH', path, {
      state: restoring ? 'active' : 'archived',
      expectedRevision: form.lifecycleRevision,
    }).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        if (this.scope() !== scope) return;
        this.changingLifecycle.set(false);
        this.lifecycleStatus.set(restoring ? 'restoreDone' : 'archiveDone');
        dialog.close();
        heading.focus();
        this.loadRecent(scope);
        this.load();
      },
      error: () => {
        if (this.scope() !== scope) return;
        this.changingLifecycle.set(false);
        this.lifecycleStatus.set('lifecycleFailed');
        dialog.close();
        heading.focus();
        this.loadRecent(scope);
        this.load();
      },
    });
  }

  protected countLabel(count: number): string {
    return this.labels().shown(new Intl.NumberFormat(this.i18n.localeTag()).format(count));
  }

  protected responseCountLabel(count: number): string {
    return this.labels().submitted(new Intl.NumberFormat(this.i18n.localeTag()).format(count));
  }

  protected formatDate(value: string): string | null {
    const time = Date.parse(value);
    return Number.isNaN(time) ? null : this.dateFormatter().format(time);
  }

  protected setSort(value: string): void {
    const sort = value === 'title-asc' || value === 'title-desc' || value === 'recently-edited' ? value : '';
    if (sort === this.sort()) return;
    this.sort.set(sort);
    this.load();
  }

  protected setLayout(layout: Layout): void {
    this.layout.set(layout);
    try {
      this.storage?.setItem(layoutKey, layout);
    } catch {
      // The current layout remains available when browser storage is blocked.
    }
  }

  private readLayout(): Layout {
    try {
      return this.storage?.getItem(layoutKey) === 'list' ? 'list' : 'cards';
    } catch {
      return 'cards';
    }
  }

  protected selectWorkspace(select: HTMLSelectElement): void {
    void this.selection.selectWorkspace(select.value);
  }

  protected reloadWorkspaces(): void {
    void this.workspaces.loadWorkspaces();
  }

  protected applyFilters(event: Event): void {
    event.preventDefault();
    this.filters.set({
      search: this.search().trim(), state: this.publication(), createdByMe: this.createdByMe(), reception: this.reception(),
    });
    this.load();
  }

  protected clearFilters(): void {
    this.search.set('');
    this.publication.set('');
    this.createdByMe.set(false);
    this.reception.set('');
    this.filters.set(emptyFilters);
    this.load();
  }

  protected setPublication(value: string): void {
    this.publication.set(value === 'draft' || value === 'published' || value === 'archived' ? value : '');
    if (value === 'archived') this.reception.set('');
  }

  protected setReception(value: string): void {
    this.reception.set(Object.hasOwn(this.labels().reception, value) ? value as PublicState : '');
  }

  protected closeActions(event: Event, details: HTMLDetailsElement, trigger: HTMLElement): void {
    if (!details.open) return;
    event.preventDefault();
    event.stopPropagation();
    details.open = false;
    trigger.focus();
  }

  protected retry(): void {
    this.load(this.failedCursor);
  }

  private loadRecent(scope: string): void {
    const workspace = this.workspace();
    if (!workspace) return;
    this.recentRequest = this.api.read<Page<FormSummary>>(
      'workspaces/' + aqSegment(workspace.id) + '/survey-forms', { pageSize: recentPageSize, sort: 'recently-edited' },
    ).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: page => {
        if (scope === this.scope()) this.recent.set({ scope, items: page.items });
      },
      error: () => {
        if (scope === this.scope()) this.recent.set(null);
      },
    });
  }

  protected load(cursor?: string, preserveCurrentPage = false): void {
    const scope = this.scope();
    const workspace = this.workspace();
    if (!scope || !workspace) return;

    this.activeRequest?.unsubscribe();
    this.failedCursor = undefined;
    const previous = this.view()?.page;
    const { search, state, createdByMe, reception } = this.filters();
    const query: Record<string, string> = {};
    if (search) query['search'] = search;
    if (state) query['state'] = state;
    if (createdByMe) query['createdByMe'] = 'true';
    if (reception) query['reception'] = reception;
    if (this.sort()) query['sort'] = this.sort();
    if (cursor) query['cursor'] = cursor;
    this.state.set({ scope, status: 'loading', page: cursor || preserveCurrentPage ? previous : undefined });
    this.activeRequest = this.api.read<Page<FormSummary>>(
      'workspaces/' + aqSegment(workspace.id) + '/survey-forms', query,
    ).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: page => {
        if (this.scope() !== scope) return;
        const reviewed = this.lifecycleForm();
        if (this.lifecycleDialog?.open && reviewed && !this.changingLifecycle() &&
            !page.items.some(form => form.id === reviewed.id && form.lifecycleRevision === reviewed.lifecycleRevision &&
              form.state === reviewed.state && form.title === reviewed.title)) this.clearLifecycleReview();
        if (page.items.length) this.canFilterReception.set(page.items.some(form => form.canReadHistory === true));
        const combined = cursor && previous ? { ...page, items: [...previous.items, ...page.items.filter(item => !previous.items.some(row => row.id === item.id))] } : page;
        this.state.set({ scope, status: 'ready', page: combined });
      },
      error: error => {
        if (this.scope() !== scope) return;
        const { httpStatus } = normalizeApiError(error);
        if (httpStatus === 401 || httpStatus === 403 || httpStatus === 404) {
          this.clearLifecycleReview();
          this.recentRequest?.unsubscribe();
          this.recent.set(null);
          this.state.set({ scope, status: 'denied' });
          return;
        }
        if (!this.changingLifecycle()) this.clearLifecycleReview();
        this.failedCursor = cursor;
        this.state.set({ scope, status: 'error', page: cursor ? previous : undefined });
      },
    });
  }
}
