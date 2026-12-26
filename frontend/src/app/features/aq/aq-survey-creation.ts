import { Component, DestroyRef, ElementRef, afterNextRender, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { LucideArrowLeft, LucideCheck, LucideCopy, LucideFilePlus, LucideFileText, LucideLibraryBig } from '@lucide/angular';

import { normalizeApiError } from '../../core/api/api-error.adapter';
import { AuthSessionFacade } from '../../core/auth/auth-session.facade';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { createCryptographicUuid } from '../../core/security/client-id';
import { ActiveWorkspaceFacade } from '../../core/workspace/active-workspace.facade';
import { WorkspaceSelectionFacade } from '../../core/workspace/workspace-selection.facade';
import { AQ_PRESENTATION_FEEDBACK_TEMPLATE, AqApi, Page, SurveyField, aqSegment, surveyFormCreateBody } from './aq-api';
import { maximumAqDescriptionLength } from './aq-description';
import { AqSurveyCopyPicker, type SurveyCopySource } from './aq-survey-copy-picker';

type LibraryScope = 'workspace' | 'personal' | 'tenant';
type LibraryFilter = LibraryScope | 'all';
type Source = 'default' | 'blank' | 'standard' | 'library' | 'copy';
type DefaultTemplateMode = 'disabled' | 'default' | 'required';
interface CreationAccess {
  canOpenCatalogue: boolean;
  onlyOwnAuthoring?: boolean;
  defaultTemplateMode?: DefaultTemplateMode;
  defaultTemplateAvailable?: boolean;
  canSkipDefaultTemplate?: boolean;
}
interface CopyFrom { formId: string; versionId: string }
type CreateBody = ReturnType<typeof surveyFormCreateBody> & {
  template?: { templateId: string; templateVersionId: string; intentId: string };
  copyFrom?: CopyFrom;
  skipDefaultTemplate?: boolean;
  creationIntentId?: string;
};
type Phase = 'loading' | 'ready' | 'denied' | 'error' | 'saving' | 'uncertain' | 'created';
interface Template { id: string; title: string; versionId: string; scope?: LibraryScope }
interface Version { id: string; title: string; versionNo: number }
interface TemplateChoice { template: Template; version?: Version }

const labels = {
  en: {
    home: 'Forms', heading: 'New survey', destination: 'Create in', source: 'Start from',
    schoolDefault: 'School default template', schoolDefaultInfo: 'Start with the questions configured by your school.',
    schoolRequired: 'Your school requires this starting template. You can edit its questions after creating the draft.',
    defaultUnavailable: 'Your school’s starting template is unavailable. Check again or contact your administrator.',
    defaultChanged: 'The default template setting changed. Check the current setting before creating your draft.',
    blank: 'Blank form', blankInfo: 'Build a survey one question at a time.',
    standard: 'Presentation feedback', standardInfo: 'Start with two questions for presentation feedback.',
    library: 'Browse template library', libraryInfo: 'Use a template from your workspace, personal library, or tenant.',
    duplicate: 'Duplicate published survey', duplicateInfo: 'Start with questions from a published survey version.',
    copyVersions: 'Choose a published version', copyUnavailable: 'This source survey is unavailable in this workspace.',
    copyError: 'Could not load this survey or version.',
    standardQuestions: ['What stood out from the presentation?', 'What would you suggest for the presentation?'],
    scopes: { all: 'All libraries', workspace: 'Workspace', personal: 'Personal', tenant: 'Tenant' },
    search: 'Search template titles', searchAction: 'Search', empty: 'No templates in this library.', noMatches: 'No templates match your search.',
    select: 'Select template', versions: 'Versions', latest: 'Latest version', version: 'Version', noVersions: 'No versions available.',
    more: 'Load more', preview: 'Starting point', required: 'Required', optional: 'Optional',
    details: 'Survey details', title: 'Survey title', description: 'Description (optional)', defaultTitle: 'Untitled survey',
    create: 'Create survey draft', loading: 'Loading…', saving: 'Creating survey…',
    denied: 'Survey creation is unavailable in this workspace.', error: 'Could not check creation access.',
    libraryError: 'Could not load templates or versions.', retry: 'Try again',
    saveError: 'The survey could not be created. Review your inputs and try again.',
    uncertain: 'Creation could not be confirmed. Check Workspace surveys before starting another draft.',
    retryIntent: 'Retry the same creation', catalogue: 'Workspace surveys',
    created: 'Survey draft created.', editor: 'Open survey editor',
  },
  ja: {
    home: 'フォーム', heading: '新しいアンケート', destination: '作成先', source: '作成方法',
    schoolDefault: '学校指定テンプレート', schoolDefaultInfo: '学校が指定した設問から始めます。',
    schoolRequired: '学校指定テンプレートを使用します。下書きの作成後は設問を編集できます。',
    defaultUnavailable: '学校指定テンプレートを利用できません。再確認するか、管理者に連絡してください。',
    defaultChanged: '既定のテンプレート設定が変更されました。最新の設定を確認してから下書きを作成してください。',
    blank: '空のフォーム', blankInfo: '設問を追加してアンケートを作成します。',
    standard: '発表へのフィードバック', standardInfo: '発表へのフィードバックを集める2つの設問から始めます。',
    library: 'テンプレートライブラリを開く', libraryInfo: 'ワークスペース、個人、組織のテンプレートを利用できます。',
    duplicate: '公開済みアンケートを複製', duplicateInfo: '公開された版の設問からアンケートを作成します。',
    copyVersions: '公開版を選択', copyUnavailable: 'このワークスペースでは複製元のアンケートを利用できません。',
    copyError: 'アンケートまたは公開版を読み込めませんでした。',
    standardQuestions: ['発表で印象に残ったことは何ですか？', '発表への提案があればお書きください。'],
    scopes: { all: 'すべてのライブラリ', workspace: 'ワークスペース', personal: '個人', tenant: 'テナント' },
    search: 'テンプレート名を検索', searchAction: '検索', empty: 'この範囲にはテンプレートがありません。', noMatches: '検索条件に一致するテンプレートがありません。',
    select: 'テンプレートを選択', versions: '公開版', latest: '最新版', version: '版', noVersions: '利用できる公開版がありません。',
    more: 'さらに表示', preview: '作成内容', required: '必須', optional: '任意',
    details: 'アンケートの詳細', title: 'アンケート名', description: '説明（任意）', defaultTitle: '無題のアンケート',
    create: '下書きを作成', loading: '読み込み中…', saving: 'アンケートを作成中…',
    denied: 'このワークスペースではアンケートを作成できません。', error: '作成権限を確認できませんでした。',
    libraryError: 'テンプレートまたは公開版を読み込めませんでした。', retry: '再試行',
    saveError: 'アンケートを作成できませんでした。入力内容を確認して再試行してください。',
    uncertain: '作成を確認できませんでした。新しく作成する前にワークスペースのアンケートを確認してください。',
    retryIntent: '同じ条件で作成を再試行', catalogue: 'ワークスペースのアンケート',
    created: '下書きを作成しました。', editor: 'アンケート編集を開く',
  },
} as const;

@Component({
  imports: [RouterLink, LucideArrowLeft, LucideCheck, LucideCopy, LucideFilePlus, LucideFileText, LucideLibraryBig, AqSurveyCopyPicker],
  templateUrl: './aq-survey-creation.html',
  styleUrl: './aq-survey-creation.css',
})
export class AqSurveyCreation {
  private readonly api = inject(AqApi);
  private readonly auth = inject(AuthSessionFacade);
  private readonly activeWorkspace = inject(ActiveWorkspaceFacade);
  private readonly selection = inject(WorkspaceSelectionFacade);
  private readonly realtime = inject(RealtimeFacade);
  private readonly destroyRef = inject(DestroyRef);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly heading = viewChild<ElementRef<HTMLHeadingElement>>('heading');
  private readonly params = toSignal(this.route.paramMap);
  private readonly queryParams = toSignal(this.route.queryParamMap);
  protected readonly i18n = inject(I18nService);

  protected readonly text = computed(() => labels[this.i18n.locale()]);
  protected readonly workspaceId = computed(() => this.params()?.get('workspaceId') ?? null);
  protected readonly duplicateId = computed(() => this.queryParams()?.get('from') || null);
  protected readonly workspaceLabel = computed(() => {
    const workspace = this.activeWorkspace.activeWorkspace();
    return workspace?.id === this.workspaceId() ? workspace?.label : null;
  });
  private readonly draftIdentity = computed(() => {
    const workspaceId = this.workspaceId();
    const actorId = this.auth.currentUser()?.userId;
    const tenant = this.auth.currentTenant();
    const selection = this.selection.selection();
    if (!workspaceId || !actorId || !tenant?.isAvailable || tenant.isPlatformScope ||
        (selection.status !== 'loading' && selection.workspaceId !== workspaceId)) return null;
    return JSON.stringify([tenant.tenantId, actorId, workspaceId, this.duplicateId()]);
  });
  private readonly scope = computed(() => {
    const workspaceId = this.workspaceId();
    const duplicateId = this.duplicateId();
    const actorId = this.auth.currentUser()?.userId;
    const tenant = this.auth.currentTenant();
    const revision = [this.selection.transitionRevision(), this.realtime.authorizationRevision()];
    if (!workspaceId || this.selection.selection().workspaceId !== workspaceId || !actorId ||
        !tenant?.isAvailable || tenant.isPlatformScope) return null;
    return { workspaceId, actorId, tenantId: tenant.tenantId, revision, duplicateId };
  }, { equal: (a, b) => a?.workspaceId === b?.workspaceId && a?.actorId === b?.actorId &&
    a?.duplicateId === b?.duplicateId && a?.tenantId === b?.tenantId && a?.revision[0] === b?.revision[0] && a?.revision[1] === b?.revision[1] });
  private readonly phase = signal<Phase>('loading');
  private readonly confirmedScope = signal<ReturnType<typeof this.scope>>(null);
  protected readonly state = computed(() => {
    const scope = this.scope();
    if (!scope) return this.selection.selection().status === 'loading' ? 'loading' : 'denied';
    return scope === this.confirmedScope() && this.realtime.initialSynchronizationSettled()
      ? this.phase() : 'loading';
  });
  protected readonly source = signal<Source>('blank');
  protected readonly onlyOwnAuthoring = signal(false);
  protected readonly defaultMode = signal<DefaultTemplateMode>('disabled');
  private readonly defaultAvailable = signal(true);
  private readonly canSkipDefault = signal(false);
  protected readonly hasDefault = computed(() => this.defaultMode() !== 'disabled');
  protected readonly defaultUnavailable = computed(() => this.hasDefault() && !this.defaultAvailable());
  protected readonly canChooseBlank = computed(() => !this.hasDefault() ||
    (!this.onlyOwnAuthoring() && this.defaultMode() === 'default' && this.canSkipDefault() && this.defaultAvailable()));
  protected readonly canChooseAlternative = computed(() => !this.onlyOwnAuthoring() && this.canChooseBlank());
  protected readonly defaultPolicyError = signal<'defaultUnavailable' | 'defaultChanged' | null>(null);
  protected readonly copySelection = signal<SurveyCopySource | null>(null);
  protected readonly title = signal('');
  protected readonly description = signal('');
  protected readonly descriptionLimit = maximumAqDescriptionLength;
  protected readonly saveError = signal(false);
  protected readonly createdId = signal<string | null>(null);
  protected readonly libraryScopes: readonly LibraryFilter[] = ['all', 'workspace', 'personal', 'tenant'];
  protected readonly libraryScope = signal<LibraryFilter>('workspace');
  protected readonly search = signal('');
  protected readonly appliedSearch = signal('');
  protected readonly templatePage = signal<Page<Template> | null>(null);
  protected readonly versions = signal<{ template: Template; page: Page<Version> | null } | null>(null);
  protected readonly selectedTemplate = signal<TemplateChoice | null>(null);
  protected readonly templatePreview = signal<{ versionNo: number; fields: SurveyField[] } | null>(null);
  protected readonly templatePreviewLoading = signal(false);
  protected readonly templatePreviewFailed = signal(false);
  protected readonly libraryLoading = signal(false);
  protected readonly libraryError = signal(false);
  private request = 0;
  private libraryRequest = 0;
  protected readonly suggestedTitle = computed(() => {
    const selected = this.selectedTemplate();
    return this.copySelection()?.form.title ?? selected?.version?.title ?? selected?.template.title ?? this.text().defaultTitle;
  });
  private retryableAttempt: CreateBody | null = null;
  private creationNeedsConfirmation = false;
  private previousDraftIdentity: string | null = null;

  constructor() {
    afterNextRender(() => this.heading()?.nativeElement.focus());
    effect(() => {
      const scope = this.scope();
      const draftIdentity = this.draftIdentity();
      const sameDraft = draftIdentity !== null && draftIdentity === this.previousDraftIdentity;
      this.previousDraftIdentity = draftIdentity;
      this.request++;
      this.libraryRequest++;
      this.confirmedScope.set(null);
      this.source.set('blank');
      this.defaultMode.set('disabled');
      this.defaultAvailable.set(true);
      this.canSkipDefault.set(false);
      this.defaultPolicyError.set(null);
      this.copySelection.set(null);
      if (!sameDraft) {
        this.title.set('');
        this.description.set('');
        this.creationNeedsConfirmation = false;
      }
      this.clearTemplateChoice();
      this.templatePage.set(null);
      this.versions.set(null);
      this.libraryScope.set('workspace');
      this.search.set('');
      this.appliedSearch.set('');
      this.libraryLoading.set(false);
      this.libraryError.set(false);
      this.saveError.set(false);
      this.createdId.set(null);
      if (!this.creationNeedsConfirmation) this.retryableAttempt = null;
      if (scope) untracked(() => this.checkAccess());
    });
  }

  protected checkAccess(): void {
    const scope = this.scope();
    if (!scope) return;
    this.confirmedScope.set(scope);
    this.phase.set('loading');
    this.defaultPolicyError.set(null);
    const request = ++this.request;
    this.api.read<CreationAccess>('forms/workspace-access', { workspaceId: scope.workspaceId })
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: access => {
          if (scope === this.scope() && request === this.request) {
            if (access?.canOpenCatalogue !== true) {
              this.phase.set('denied');
              return;
            }
            this.onlyOwnAuthoring.set(access.onlyOwnAuthoring === true);
            this.defaultMode.set(access.defaultTemplateMode ?? 'disabled');
            this.defaultAvailable.set(access.defaultTemplateAvailable === true);
            this.canSkipDefault.set(access.canSkipDefaultTemplate === true);
            if (this.creationNeedsConfirmation) {
              this.phase.set('uncertain');
              return;
            }
            this.phase.set('ready');
            this.source.set(this.hasDefault() ? 'default' : 'blank');
            if (this.canChooseAlternative() && scope.duplicateId) this.chooseSource('copy');
            else if (this.canChooseAlternative() && this.route.snapshot.fragment === 'templates') this.chooseSource('library');
          }
        },
        error: error => {
          if (scope === this.scope() && request === this.request)
            this.phase.set(isAccessLost(error) ? 'denied' : 'error');
        },
      });
  }

  protected chooseSource(source: Source): void {
    if (this.state() !== 'ready' || source === this.source() || !this.isAllowedSource(source)) return;
    this.source.set(source);
    this.copySelection.set(null);
    this.clearTemplateChoice();
    this.saveError.set(false);
    if (source === 'library') this.loadTemplates(this.libraryScope());
    else {
      this.libraryRequest++;
      this.libraryLoading.set(false);
    }
  }

  private isAllowedSource(source: Source): boolean {
    if (source === 'default') return this.hasDefault();
    if (source === 'blank') return this.canChooseBlank();
    return this.canChooseAlternative() && (source !== 'copy' || Boolean(this.duplicateId()));
  }

  protected searchTemplates(event?: Event): void {
    event?.preventDefault();
    if (this.state() !== 'ready' || this.source() !== 'library') return;
    this.appliedSearch.set(this.search().trim());
    this.loadTemplates(this.libraryScope());
  }

  protected loadTemplates(kind: LibraryFilter, cursor?: string): void {
    const scope = this.scope();
    if (!scope || this.state() !== 'ready' || this.source() !== 'library') return;
    const request = ++this.libraryRequest;
    if (!cursor) this.clearTemplateChoice();
    this.libraryScope.set(kind);
    this.versions.set(null);
    this.libraryError.set(false);
    this.libraryLoading.set(true);
    if (!cursor) this.templatePage.set(null);
    const scopeId = { all: scope.workspaceId, workspace: scope.workspaceId, personal: scope.actorId, tenant: scope.tenantId }[kind];
    const search = this.appliedSearch();
    this.api.read<Page<Template>>('survey-templates', {
      scopeType: kind, scopeId, ...(search ? { search } : {}), ...(cursor ? { cursor } : {}),
    })
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: page => {
          if (scope !== this.scope() || request !== this.libraryRequest) return;
          this.templatePage.set(appendPage(page, cursor ? this.templatePage() : null));
          this.libraryLoading.set(false);
        },
        error: () => this.failLibrary(scope, request),
      });
  }

  protected loadVersions(template: Template, cursor?: string): void {
    const scope = this.scope();
    if (!scope || this.state() !== 'ready' || !this.templatePage()?.items.includes(template)) return;
    const request = ++this.libraryRequest;
    const current = this.versions();
    if (!cursor && current?.template === template && !this.libraryError()) {
      this.versions.set(null);
      this.libraryLoading.set(false);
      return;
    }
    this.versions.set({ template, page: cursor ? current?.page ?? null : null });
    this.libraryError.set(false);
    this.libraryLoading.set(true);
    this.api.read<Page<Version>>('survey-templates/' + aqSegment(template.id) + '/versions', cursor ? { cursor } : {})
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: page => {
          if (scope !== this.scope() || request !== this.libraryRequest) return;
          this.versions.set({ template, page: appendPage(page, cursor ? current?.page : null) });
          this.libraryLoading.set(false);
        },
        error: error => {
          if (scope !== this.scope() || request !== this.libraryRequest) return;
          if (isAccessLost(error)) {
            this.versions.set(null);
            this.templatePage.update(page => page && ({ ...page, items: page.items.filter(item => item !== template) }));
            if (this.selectedTemplate()?.template === template) this.clearTemplateChoice();
          }
          this.failLibrary(scope, request);
        },
      });
  }

  protected pickTemplate(template: Template, version?: Version): void {
    if (this.state() !== 'ready' || !this.templatePage()?.items.includes(template)) return;
    if (version && !this.versions()?.page?.items.includes(version)) return;
    const choice = { template, version };
    this.clearTemplateChoice();
    this.selectedTemplate.set(choice);
    this.saveError.set(false);
    this.loadTemplatePreview();
  }

  protected loadTemplatePreview(): void {
    const scope = this.scope();
    const choice = this.selectedTemplate();
    if (!scope || !choice || this.templatePreviewLoading()) return;
    const versionId = choice.version?.id ?? choice.template.versionId;
    this.templatePreview.set(null);
    this.templatePreviewFailed.set(false);
    this.templatePreviewLoading.set(true);
    const current = () => scope === this.scope() && this.selectedTemplate() === choice;
    const path = 'survey-templates/' + aqSegment(choice.template.id) + '/versions/' + aqSegment(versionId);
    this.api.read<{ id: string; versionNo: number; fields: SurveyField[] }>(path)
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: preview => {
          if (!current()) return;
          this.templatePreviewLoading.set(false);
          if (preview?.id === versionId && Array.isArray(preview.fields)) this.templatePreview.set(preview);
          else this.templatePreviewFailed.set(true);
        },
        error: error => {
          if (!current()) return;
          this.templatePreviewLoading.set(false);
          if (isAccessLost(error)) {
            this.clearTemplateChoice();
            this.libraryError.set(true);
          } else {
            this.templatePreviewFailed.set(true);
          }
        },
      });
  }

  private clearTemplateChoice(): void {
    this.selectedTemplate.set(null);
    this.templatePreview.set(null);
    this.templatePreviewLoading.set(false);
    this.templatePreviewFailed.set(false);
  }

  protected submit(event: Event, rawTitle: string, rawDescription: string): void {
    event.preventDefault();
    const scope = this.scope();
    if (!scope || this.state() !== 'ready' || this.defaultUnavailable() || this.defaultPolicyError() ||
      !this.isAllowedSource(this.source())) return;
    const selected = this.selectedTemplate();
    const copied = this.copySelection();
    if ((this.source() === 'library' && !selected) ||
        (this.source() === 'copy' && (!copied || copied.form.id !== scope.duplicateId))) return;
    const title = rawTitle.trim() || this.suggestedTitle();
    const description = rawDescription.trim();
    if (title.length > 200 || description.length > this.descriptionLimit) return;
    const body = surveyFormCreateBody('workspace', scope.workspaceId, title,
      this.source() === 'standard' ? AQ_PRESENTATION_FEEDBACK_TEMPLATE : '', description);
    if (this.source() === 'default') {
      this.retryableAttempt = { ...body, creationIntentId: createCryptographicUuid() };
      this.persist(this.retryableAttempt);
    } else if (selected) {
      this.retryableAttempt = { ...body, template: {
        templateId: selected.template.id, templateVersionId: selected.version?.id ?? selected.template.versionId,
        intentId: createCryptographicUuid(),
      } };
      this.persist(this.retryableAttempt);
    } else if (copied) {
      this.persist({ ...body, copyFrom: { formId: copied.form.id, versionId: copied.version.id } });
    } else {
      this.persist(this.source() === 'blank' && this.hasDefault() ? { ...body, skipDefaultTemplate: true } : body);
    }
  }

  protected canRetry = computed(() => this.state() === 'uncertain' && this.retryableAttempt !== null);

  protected retryCreation(): void {
    if (this.canRetry() && this.retryableAttempt) this.persist(this.retryableAttempt);
  }

  private persist(body: CreateBody): void {
    const scope = this.scope();
    if (!scope) return;
    const request = ++this.request;
    this.creationNeedsConfirmation = true;
    this.phase.set('saving');
    this.saveError.set(false);
    this.api.command<{ id: string }>('POST', 'forms', body).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: result => {
        if (scope !== this.scope() || request !== this.request) return;
        if (!result?.id) {
          this.phase.set('uncertain');
          return;
        }
        this.creationNeedsConfirmation = false;
        this.createdId.set(result.id);
        this.phase.set('created');
        void this.router.navigate(['/workspaces', scope.workspaceId, 'survey-forms', result.id, 'edit'], { replaceUrl: true });
      },
      error: error => {
        if (scope !== this.scope() || request !== this.request) return;
        const { code, httpStatus } = normalizeApiError(error);
        if (code === 'DefaultTemplateRequired' || code === 'DefaultTemplateUnavailable') {
          this.creationNeedsConfirmation = false;
          this.retryableAttempt = null;
          this.phase.set('ready');
          this.defaultPolicyError.set(code === 'DefaultTemplateUnavailable' ? 'defaultUnavailable' : 'defaultChanged');
        } else if (isAccessLost(error)) {
          this.creationNeedsConfirmation = false;
          this.phase.set('denied');
        } else if (!httpStatus || httpStatus >= 500) {
          this.phase.set('uncertain');
        } else {
          this.creationNeedsConfirmation = false;
          this.phase.set('ready');
          this.retryableAttempt = null;
          this.saveError.set(true);
        }
      },
    });
  }

  private failLibrary(scope: ReturnType<typeof this.scope>, request: number): void {
    if (scope !== this.scope() || request !== this.libraryRequest) return;
    this.libraryLoading.set(false);
    this.libraryError.set(true);
  }
}

function isAccessLost(error: unknown): boolean {
  const { httpStatus } = normalizeApiError(error);
  return httpStatus === 401 || httpStatus === 403 || httpStatus === 404;
}

function appendPage<T extends { id: string }>(page: Page<T>, previous?: Page<T> | null): Page<T> {
  if (!previous) return page;
  return { ...page, items: [...previous.items, ...page.items.filter(item => !previous.items.some(row => row.id === item.id))] };
}
