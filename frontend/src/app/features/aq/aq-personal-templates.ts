import { Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { LucideArrowLeft, LucideLibraryBig, LucidePlus } from '@lucide/angular';
import { of, switchMap } from 'rxjs';

import { normalizeApiError } from '../../core/api/api-error.adapter';
import { AuthSessionFacade } from '../../core/auth/auth-session.facade';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { WorkspaceSelectionFacade } from '../../core/workspace/workspace-selection.facade';
import { AqApi, Page, aqSegment } from './aq-api';
import { AqDefaultTemplateSettings } from './aq-default-template-settings';
import { AqPersonalTemplateHistory } from './aq-personal-template-history';
import { AqSurveyCopyPicker, type SurveyCopySource } from './aq-survey-copy-picker';

type TemplateScope = 'personal' | 'workspace' | 'tenant';
type TemplateOrder = '' | 'title-asc' | 'title-desc';
interface TemplateAccess {
  canOpenCatalogue: boolean;
  canManageWorkspaceTemplates?: boolean;
  canManageTenantTemplates?: boolean;
}
interface PersonalTemplate { id: string; title: string; scope: string; revision: number; versionId?: string }
interface SourceForm { id: string; title: string; state: string }
interface Draft { template: PersonalTemplate | null }
type Message = 'published' | 'retired' | 'conflict' | 'uncertain' | 'error';
type Phase = 'loading' | 'denied' | 'error' | 'ready';

const copy = {
  en: {
    back: 'Forms', heading: 'Personal templates', library: 'Browse templates', new: 'New personal template',
    scope: 'Template scope', scopes: { personal: 'Personal', workspace: 'Workspace', tenant: 'Tenant' },
    scopeHeading: { workspace: 'Workspace templates', tenant: 'Tenant templates' },
    defaultSettings: 'Default survey template settings',
    newScoped: 'New template', sharedEmpty: 'This template library is empty.',
    readOnly: 'You can view templates and version history here.',
    history: 'Version history', current: 'Current', historyFailed: 'Version history could not be loaded.',
    historyUnavailable: 'This template is unavailable.',
    source: 'Published survey', sourceSearch: 'Find a source survey', choose: 'Choose a survey', search: 'Search',
    templateSearch: 'Search template titles', templateSearchAction: 'Filter templates',
    noMatchingTemplates: 'No templates match this search.',
    templateOrder: 'Order', defaultOrder: 'Default order', ascendingOrder: 'Title A–Z', descendingOrder: 'Title Z–A',
    update: 'Publish new version', revision: 'Revision', retire: 'Retire', confirmRetire: 'Confirm retirement',
    retireHint: 'This removes the template from your library. Forms already created from it retain their questions.',
    newHeading: 'Publish a template', updateHeading: 'Publish a template version', title: 'Template title', publish: 'Publish template',
    empty: 'Your personal library is empty.', none: 'No published surveys match this search.',
    denied: 'Personal templates are unavailable from this workspace.', loading: 'Loading…', retry: 'Try again',
    loadError: 'The template library could not be loaded.', sourceError: 'Published surveys could not be loaded.',
    published: 'Template published.', retired: 'Template retired.',
    conflict: 'The template changed. Review the current revision before trying again.',
    uncertain: 'The change could not be confirmed. Check the refreshed library before trying again.',
    error: 'The change was rejected. Review the current library before trying again.',
    saving: 'Saving template…', cancel: 'Cancel', more: 'Load more', version: 'Version', required: 'Required',
    copyVersions: 'Review a published version', copyUnavailable: 'The source survey is unavailable.',
    copyError: 'The source questions could not be loaded.', noVersions: 'No published versions are available.',
  },
  ja: {
    back: 'フォーム', heading: '個人テンプレート', library: 'テンプレートを見る', new: '個人テンプレートを作成',
    scope: 'テンプレートの範囲', scopes: { personal: '個人', workspace: 'ワークスペース', tenant: 'テナント' },
    scopeHeading: { workspace: 'ワークスペースのテンプレート', tenant: 'テナントのテンプレート' },
    defaultSettings: '既定のアンケートテンプレート設定',
    newScoped: 'テンプレートを作成', sharedEmpty: 'この範囲にはテンプレートがありません。',
    readOnly: 'テンプレートと公開履歴を確認できます。',
    history: '公開履歴', current: '現在の版', historyFailed: '公開履歴を読み込めませんでした。',
    historyUnavailable: 'このテンプレートは利用できません。',
    source: '公開済みアンケート', sourceSearch: '元のアンケートを探す', choose: 'アンケートを選択', search: '検索',
    templateSearch: 'テンプレート名で検索', templateSearchAction: 'テンプレートを絞り込む',
    noMatchingTemplates: '一致するテンプレートがありません。',
    templateOrder: '並び順', defaultOrder: '既定の順序', ascendingOrder: '名前の昇順', descendingOrder: '名前の降順',
    update: '新しい版を公開', revision: 'リビジョン', retire: '利用を終了', confirmRetire: '利用終了を確認',
    retireHint: 'ライブラリから削除されます。このテンプレートから作成済みのフォームには設問が残ります。',
    newHeading: 'テンプレートを公開', updateHeading: 'テンプレートの新しい版を公開', title: 'テンプレート名', publish: 'テンプレートを公開',
    empty: '個人テンプレートはまだありません。', none: '一致する公開済みアンケートがありません。',
    denied: 'このワークスペースでは個人テンプレートを利用できません。', loading: '読み込み中…', retry: '再試行',
    loadError: 'テンプレートを読み込めませんでした。', sourceError: '公開済みアンケートを読み込めませんでした。',
    published: 'テンプレートを公開しました。', retired: 'テンプレートの利用を終了しました。',
    conflict: 'テンプレートが変更されました。現在のリビジョンを確認してください。',
    uncertain: '変更を確認できませんでした。再試行する前に最新の一覧を確認してください。',
    error: '変更できませんでした。再試行する前に最新の一覧を確認してください。',
    saving: 'テンプレートを保存中…', cancel: 'キャンセル', more: 'さらに表示', version: '版', required: '必須',
    copyVersions: '公開版を確認', copyUnavailable: '元のアンケートを利用できません。',
    copyError: '元の設問を読み込めませんでした。', noVersions: '利用できる公開版がありません。',
  },
} as const;

@Component({
  imports: [RouterLink, LucideArrowLeft, LucideLibraryBig, LucidePlus, AqDefaultTemplateSettings,
    AqSurveyCopyPicker, AqPersonalTemplateHistory],
  templateUrl: './aq-personal-templates.html',
  styleUrl: './aq-personal-templates.css',
})
export class AqPersonalTemplates {
  private readonly api = inject(AqApi);
  private readonly auth = inject(AuthSessionFacade);
  private readonly selection = inject(WorkspaceSelectionFacade);
  private readonly realtime = inject(RealtimeFacade);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly reviewHeading = viewChild<ElementRef<HTMLElement>>('reviewHeading');
  private readonly pageHeading = viewChild<ElementRef<HTMLElement>>('pageHeading');
  private returnFocus?: HTMLElement;
  private readonly params = toSignal(inject(ActivatedRoute).paramMap);
  protected readonly i18n = inject(I18nService);
  protected readonly text = computed(() => copy[this.i18n.locale()]);
  protected readonly workspaceId = computed(() => this.params()?.get('workspaceId') ?? null);
  private readonly scope = computed(() => {
    const workspaceId = this.workspaceId();
    const actorId = this.auth.currentUser()?.userId;
    const tenant = this.auth.currentTenant();
    if (!workspaceId || this.selection.selection().workspaceId !== workspaceId || !actorId ||
        !tenant?.isAvailable || tenant.isPlatformScope) return null;
    const key = JSON.stringify([workspaceId, actorId, tenant.tenantId,
      this.selection.transitionRevision(), this.realtime.authorizationRevision()]);
    return { actorId, workspaceId, tenantId: tenant.tenantId, key };
  }, { equal: (a, b) => a?.key === b?.key });

  protected readonly libraryScope = signal<TemplateScope>('personal');
  protected readonly settingsOpen = signal(false);
  protected readonly libraryScopes: readonly TemplateScope[] = ['personal', 'workspace', 'tenant'];
  private readonly access = signal<TemplateAccess | null>(null);
  protected readonly canManage = computed(() => {
    const access = this.access();
    switch (this.libraryScope()) {
      case 'workspace': return access?.canManageWorkspaceTemplates === true;
      case 'tenant': return access?.canManageTenantTemplates === true;
      default: return access?.canOpenCatalogue === true;
    }
  });
  private readonly phase = signal<Phase>('loading');
  private readonly confirmedScope = signal<ReturnType<typeof this.scope>>(null);
  protected readonly visiblePhase = computed(() => {
    const scope = this.scope();
    if (!scope) return this.selection.selection().status === 'loading' ? 'loading' : 'denied';
    return scope === this.confirmedScope() ? this.phase() : 'loading';
  });
  protected readonly page = signal<Page<PersonalTemplate> | null>(null);
  protected readonly templateSearch = signal('');
  protected readonly templateOrder = signal<TemplateOrder>('');
  protected readonly showTemplateSearch = computed(() => this.access()?.canOpenCatalogue === true &&
    this.visiblePhase() !== 'denied');
  protected readonly historyId = signal<string | null>(null);
  protected readonly morePending = signal(false);
  protected readonly moreFailed = signal(false);
  protected readonly draft = signal<Draft | null>(null);
  protected readonly retirement = signal<PersonalTemplate | null>(null);
  protected readonly notice = signal<Message | null>(null);
  protected readonly saving = signal(false);

  protected readonly sourcePage = signal<Page<SourceForm> | null>(null);
  protected readonly sourceSearch = signal('');
  protected readonly sourceLoading = signal(false);
  protected readonly sourceFailed = signal(false);
  protected readonly sourceForm = signal<SourceForm | null>(null);
  protected readonly reviewed = signal<SurveyCopySource | null>(null);
  protected readonly title = signal('');
  private appliedQuery = '';
  private readGeneration = 0;
  private sourceGeneration = 0;

  constructor() {
    effect(() => {
      const scope = this.scope();
      this.readGeneration++;
      this.sourceGeneration++;
      this.confirmedScope.set(null);
      this.access.set(null);
      this.settingsOpen.set(false);
      this.returnFocus = undefined;
      this.page.set(null);
      this.templateSearch.set('');
      this.templateOrder.set('');
      this.historyId.set(null);
      this.morePending.set(false);
      this.moreFailed.set(false);
      this.saving.set(false);
      this.notice.set(null);
      this.retirement.set(null);
      this.draft.set(null);
      this.resetSource();
      if (scope) untracked(() => this.load());
    });
  }

  protected chooseScope(kind: TemplateScope): void {
    if (!this.scope() || this.saving() || kind === this.libraryScope()) return;
    this.libraryScope.set(kind);
    this.settingsOpen.set(false);
    this.historyId.set(null);
    this.cancel();
    this.notice.set(null);
    this.morePending.set(false);
    this.load();
  }

  private scopeId(scope: NonNullable<ReturnType<typeof this.scope>>, kind: TemplateScope): string {
    return kind === 'workspace' ? scope.workspaceId : kind === 'tenant' ? scope.tenantId : scope.actorId;
  }

  protected applyTemplateSearch(event: Event, value: string): void {
    event.preventDefault();
    if (this.visiblePhase() !== 'ready' || this.saving() || this.morePending()) return;
    const query = value.trim();
    if (query === this.templateSearch()) return;
    this.templateSearch.set(query);
    this.historyId.set(null);
    this.load();
  }

  protected applyTemplateOrder(value: string): void {
    if (this.visiblePhase() !== 'ready' || this.saving() || this.morePending()) return;
    if ((value !== '' && value !== 'title-asc' && value !== 'title-desc') || value === this.templateOrder()) return;
    this.templateOrder.set(value);
    this.historyId.set(null);
    this.load();
  }

  protected load(cursor?: string): void {
    const scope = this.scope();
    if (!scope || this.saving() || this.morePending()) return;
    const read = ++this.readGeneration;
    const kind = this.libraryScope();
    const search = this.templateSearch();
    const sort = this.templateOrder();
    this.moreFailed.set(false);
    this.confirmedScope.set(scope);
    if (cursor) this.morePending.set(true);
    else {
      this.phase.set('loading');
      this.page.set(null);
    }
    const access = cursor ? of(this.access()) :
      this.api.read<TemplateAccess>('forms/workspace-access', { workspaceId: scope.workspaceId, templateManagement: 'true' });
    access.pipe(
      switchMap(access => {
        if (scope !== this.scope() || read !== this.readGeneration || access?.canOpenCatalogue !== true) return of(null);
        this.access.set(access);
        return this.api.read<Page<PersonalTemplate>>('survey-templates', {
          scopeType: kind, scopeId: this.scopeId(scope, kind),
          ...(search ? { search } : {}), ...(sort ? { sort } : {}), ...(cursor ? { cursor } : {}),
        });
      }),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe({
      next: page => {
        if (scope !== this.scope() || read !== this.readGeneration) return;
        this.morePending.set(false);
        if (!page) {
          this.phase.set('denied');
          return;
        }
        const scoped = { ...page, items: page.items.filter(template =>
          template.scope === kind && Number.isSafeInteger(template.revision) && template.revision > 0) };
        this.page.set(append(scoped, cursor ? this.page() : null));
        this.phase.set('ready');
      },
      error: error => {
        if (scope !== this.scope() || read !== this.readGeneration) return;
        this.morePending.set(false);
        if (accessLost(error)) {
          this.page.set(null);
          this.phase.set('denied');
        } else if (cursor) this.moreFailed.set(true);
        else this.phase.set('error');
      },
    });
  }

  protected toggleHistory(template: PersonalTemplate): void {
    if (this.canReview(template)) this.historyId.update(id => id === template.id ? null : template.id);
  }

  protected prepare(template: PersonalTemplate | null, trigger: HTMLElement): void {
    if (!this.canManage() || !this.canReview(template)) return;
    this.resetSource();
    this.historyId.set(null);
    this.retirement.set(null);
    this.notice.set(null);
    this.draft.set({ template });
    this.title.set(template?.title ?? '');
    this.loadSources();
    this.focusReview(trigger);
  }

  protected reviewRetirement(template: PersonalTemplate, trigger: HTMLElement): void {
    if (!this.canManage() || !this.canReview(template)) return;
    this.draft.set(null);
    this.historyId.set(null);
    this.resetSource();
    this.notice.set(null);
    this.retirement.set(template);
    this.focusReview(trigger);
  }

  protected cancel(): void {
    if (this.saving()) return;
    this.draft.set(null);
    this.retirement.set(null);
    this.resetSource();
    this.returnFocus?.focus();
    this.returnFocus = undefined;
  }

  protected applySourceSearch(event: Event): void {
    event.preventDefault();
    if (this.saving()) return;
    this.appliedQuery = this.sourceSearch().trim();
    this.loadSources();
  }

  protected loadSources(cursor?: string): void {
    const scope = this.scope();
    const draft = this.draft();
    if (!scope || !draft || this.saving() || this.appliedQuery.length > 100) return;
    const read = ++this.sourceGeneration;
    this.sourceLoading.set(true);
    this.sourceFailed.set(false);
    if (!cursor) {
      this.sourcePage.set(null);
      this.sourceForm.set(null);
      this.reviewed.set(null);
    }
    const query = { state: 'published', ...(cursor ? { cursor } : {}), ...(this.appliedQuery ? { search: this.appliedQuery } : {}) };
    this.api.read<Page<SourceForm>>('workspaces/' + aqSegment(scope.workspaceId) + '/survey-forms', query)
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: page => {
          if (scope !== this.scope() || read !== this.sourceGeneration) return;
          const published = { ...page, items: page.items.filter(item => item.state === 'published') };
          this.sourcePage.set(append(published, cursor ? this.sourcePage() : null));
          this.sourceLoading.set(false);
        },
        error: error => {
          if (scope !== this.scope() || read !== this.sourceGeneration) return;
          this.sourceLoading.set(false);
          if (accessLost(error)) {
            this.cancel();
            this.page.set(null);
            this.phase.set('denied');
          } else this.sourceFailed.set(true);
        },
      });
  }

  protected selectSource(id: string): void {
    if (this.sourceLoading() || this.saving()) return;
    this.sourceForm.set(this.sourcePage()?.items.find(source => source.id === id) ?? null);
    this.reviewed.set(null);
  }

  protected publish(event: Event): void {
    event.preventDefault();
    const scope = this.scope();
    const draft = this.draft();
    const source = this.reviewed();
    const title = this.title().trim();
    if (!scope || !draft || !source || source.form.id !== this.sourceForm()?.id ||
        !title || title.length > 200 || !this.canManage() || !this.canReview(draft.template)) return;
    const template = draft.template;
    this.mutate(template ? 'survey-templates/' + aqSegment(template.id) + '/versions' : 'survey-templates', {
      expectedRevision: template?.revision ?? 0,
      source: { formId: source.form.id, versionId: source.version.id },
      title,
      ...(template ? {} : { owner: { scopeType: this.libraryScope(), scopeId: this.scopeId(scope, this.libraryScope()) } }),
    }, 'published', template?.id);
  }

  protected retire(): void {
    const template = this.retirement();
    if (!template || !this.canManage() || !this.canReview(template)) return;
    this.mutate('survey-templates/' + aqSegment(template.id) + '/retire',
      { expectedRevision: template.revision }, 'retired', template.id);
  }

  private mutate(path: string, payload: object, success: 'published' | 'retired', expectedId?: string): void {
    const scope = this.scope();
    if (!scope) return;
    const kind = this.libraryScope();
    this.saving.set(true);
    this.notice.set(null);
    const finish = (message: Message) => {
      if (scope !== this.scope()) return;
      this.saving.set(false);
      this.returnFocus = undefined;
      this.cancel();
      this.notice.set(message);
      this.load();
      afterNextRender(() => {
        if (scope === this.scope()) this.pageHeading()?.nativeElement.focus();
      }, { injector: this.injector });
    };
    this.api.command<PersonalTemplate>('POST', path, payload).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: result => finish(result?.scope === kind && result.id && (!expectedId || result.id === expectedId)
        ? success : 'uncertain'),
      error: error => {
        const { httpStatus } = normalizeApiError(error);
        finish(httpStatus === 409 ? 'conflict' : !httpStatus || httpStatus >= 500 ? 'uncertain' : 'error');
      },
    });
  }

  private canReview(template: PersonalTemplate | null): boolean {
    return this.visiblePhase() === 'ready' && !this.saving() && !this.morePending() &&
      (!template || this.page()?.items.some(item => item.id === template.id && item.revision === template.revision) === true);
  }

  private focusReview(trigger: HTMLElement): void {
    this.returnFocus = trigger;
    afterNextRender(() => {
      if (trigger === this.returnFocus) this.reviewHeading()?.nativeElement.focus();
    }, { injector: this.injector });
  }

  private resetSource(): void {
    this.sourceGeneration++;
    this.sourcePage.set(null);
    this.sourceSearch.set('');
    this.appliedQuery = '';
    this.sourceLoading.set(false);
    this.sourceFailed.set(false);
    this.sourceForm.set(null);
    this.reviewed.set(null);
  }
}

function accessLost(error: unknown): boolean {
  const { httpStatus } = normalizeApiError(error);
  return httpStatus === 401 || httpStatus === 403 || httpStatus === 404;
}

function append<T extends { id: string }>(page: Page<T>, previous: Page<T> | null): Page<T> {
  return previous ? { ...page, items: [...previous.items, ...page.items.filter(item =>
    !previous.items.some(row => row.id === item.id))] } : page;
}
