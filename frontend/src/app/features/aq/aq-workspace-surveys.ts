import { Component, DestroyRef, type ElementRef, Injector, afterNextRender, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { map } from 'rxjs';
import { normalizeApiError } from '../../core/api/api-error.adapter';
import { AuthSessionFacade } from '../../core/auth/auth-session.facade';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { createCryptographicUuid } from '../../core/security/client-id';
import { WorkspaceSelectionFacade } from '../../core/workspace/workspace-selection.facade';
import { AQ_PRESENTATION_FEEDBACK_TEMPLATE, AqApi, type Page, aqSegment, surveyFormCreateBody } from './aq-api';
import { AqAppearanceSettings } from './aq-appearance-settings';
import { maximumAqDescriptionLength } from './aq-description';
import { AqFormHistory } from './aq-form-history';
import { type AqDraftRecovery, AqWorkspaceDraftEditor } from './aq-workspace-draft-editor';
import { AqWorkspacePublication } from './aq-workspace-publication';

interface CatalogueScope {
  readonly workspaceId: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly authorizationRevision: number;
}

interface SurveySummary {
  id: string;
  title: string;
  versionNo?: number;
  description?: string;
  canPublishFirstVersion?: boolean;
  canReadHistory?: boolean;
  canEditPublishedMetadata?: boolean;
}
type SurveyStateFilter = '' | 'draft' | 'published';
type TemplateScope = 'personal' | 'workspace' | 'tenant';
interface TemplateSummary {
  id: string;
  title: string;
  versionId: string;
  versionNo?: number;
  scope?: TemplateScope;
  revision?: number;
}
type PersonalTemplate = TemplateSummary & { scope: 'personal'; revision: number };
interface TemplateVersionSummary { id: string; title: string; versionNo: number }
interface TemplateHistory { template: TemplateSummary; page: Page<TemplateVersionSummary> | null }
interface TemplateSelection { templateId: string; templateVersionId: string; intentId: string }

function isTemplateAccessLost(error: unknown): boolean {
  const { httpStatus } = normalizeApiError(error);
  return httpStatus === 401 || httpStatus === 403 || httpStatus === 404;
}

const copy = {
  en: { back: 'Presentation event management', heading: 'Workspace survey forms', title: 'Survey title', description: 'Description (optional)',
    create: 'Create survey draft', template: 'Form template', blank: 'Blank form',
    standard: 'Standard templates', presentationFeedback: 'Presentation feedback', loading: 'Loading…', error: 'The survey drafts could not be loaded or changed.',
    browseTemplates: 'Browse template library', selectTemplate: 'Select template', templateEmpty: 'No templates in this scope.',
    templateError: 'Templates could not be loaded.',
    templateVersions: 'Versions', templateHistory: (title: string) => `Versions of ${title}`,
    templateVersion: (title: string, version: number) => `${title} (version ${version})`,
    templateVersionsEmpty: 'No template versions are available.',
    retire: 'Retire', retireTitle: (title: string) => `Retire ${title}`,
    retireRevision: (revision: number) => `Reviewed revision ${revision}`,
    retireHint: 'Retiring removes this template from the library. Existing survey drafts keep their questions.',
    confirmRetire: 'Confirm retirement', cancelRetire: 'Cancel retirement', retired: 'Template retired.',
    retireFailed: 'Could not confirm retirement. Check the current template list before trying again.',
    retireConflict: 'The template changed. Review the current revision before retiring it.',
    scopes: { personal: 'Personal', workspace: 'Workspace', tenant: 'Tenant' },
    editDetails: 'Edit draft details', saveDetails: 'Save draft details', savePublishedDetails: 'Save published details', editPublishedDetails: 'Edit published details', cancelDetails: 'Cancel',
    detailsConflict: 'The survey changed. Reload the catalogue to review its current details.',
    search: 'Search surveys', state: 'Publication status', allStates: 'All statuses', draft: 'Draft', publishedState: 'Published',
    apply: 'Apply filters', clear: 'Clear filters', noMatches: 'No survey forms match the filters.',
    publicSurvey: 'Public Survey',
    edit: 'Edit draft', empty: 'No survey forms in this workspace.', more: 'Load more', retry: 'Reload', created: 'Survey draft created.', published: 'Survey version published.' },
  ja: { back: '発表イベントの運営', heading: 'ワークスペースのアンケート', title: 'アンケート名', description: '説明（任意）',
    create: '下書きを作成', template: 'フォームのテンプレート', blank: '空のフォーム',
    standard: '標準テンプレート', presentationFeedback: '発表へのフィードバック', loading: '読み込み中…', error: 'アンケートを読み込めないか、変更できませんでした。',
    browseTemplates: 'テンプレートライブラリを開く', selectTemplate: 'テンプレートを選択', templateEmpty: 'この範囲にはテンプレートがありません。',
    templateError: 'テンプレートを読み込めませんでした。',
    templateVersions: '公開版', templateHistory: (title: string) => `${title}の公開版`,
    templateVersion: (title: string, version: number) => `${title}（第${version}版）`,
    templateVersionsEmpty: '利用できるテンプレートの公開版がありません。',
    retire: '利用を終了', retireTitle: (title: string) => `${title}の利用を終了`,
    retireRevision: (revision: number) => `確認したリビジョン ${revision}`,
    retireHint: 'テンプレートをライブラリから除外します。作成済みの下書きの設問は保持されます。',
    confirmRetire: '利用終了を確認', cancelRetire: 'キャンセル', retired: 'テンプレートの利用を終了しました。',
    retireFailed: '利用終了を確認できませんでした。最新の一覧を確認してから操作してください。',
    retireConflict: 'テンプレートが更新されました。現在のリビジョンを確認してください。',
    scopes: { personal: '個人', workspace: 'ワークスペース', tenant: 'テナント' },
    editDetails: '下書きの詳細を編集', saveDetails: '下書きの詳細を保存', savePublishedDetails: '公開済みアンケートの詳細を保存', editPublishedDetails: '公開済みアンケートの詳細を編集', cancelDetails: 'キャンセル',
    detailsConflict: 'アンケートが変更されました。カタログを再読み込みして、現在の詳細を確認してください。',
    search: 'アンケートを検索', state: '公開状態', allStates: 'すべての状態', draft: '下書き', publishedState: '公開済み',
    apply: '絞り込む', clear: '絞り込みを解除', noMatches: '条件に一致するアンケートがありません。',
    publicSurvey: '公開アンケート',
    edit: '下書きを編集', empty: 'このワークスペースにはアンケートがありません。', more: 'さらに表示', retry: '再読み込み', created: '下書きを作成しました。', published: 'アンケートの版を公開しました。' },
} as const;

@Component({
  imports: [RouterLink, AqWorkspaceDraftEditor, AqAppearanceSettings, AqFormHistory, AqWorkspacePublication],
  template: `
    <section class="aq-page" [attr.lang]="i18n.localeTag()">
      <a routerLink="/aq/manage">{{ labels().back }}</a>
      <h1>{{ labels().heading }}</h1>
      @if (busy()) { <p role="status">{{ labels().loading }}</p> }
      @if (failed()) {
        <p role="alert">{{ metadataConflict() ? labels().detailsConflict : labels().error }}</p>
        <button type="button" [disabled]="busy()" (click)="load()">{{ labels().retry }}</button>
      }
      @if (created()) { <p role="status">{{ labels().created }}</p> }
      @if (publishedVersion()) { <p role="status">{{ labels().published }}</p> }
      @for (workspace of appearanceContexts(); track workspace.key) {
        <app-aq-appearance-settings [workspaceId]="workspace.id" />
      }
      @if (editing(); as form) {
        <app-aq-workspace-draft-editor [formId]="form.id" [title]="form.title" [formVersionNo]="form.versionNo"
          [canPublishFirstVersion]="form.canPublishFirstVersion === true"
          [canPublishNextVersion]="form.canReadHistory === true"
          [recovery]="draftRecovery()" (recoveryConsumed)="draftRecovery.set(undefined)"
          (closed)="closeEditor()" (published)="publicationCompleted($event)" />
      } @else if (page(); as available) {
        <form (submit)="create($event)">
          <label>{{ labels().title }}
            <input type="text" required maxlength="200" [value]="title()" (input)="title.set($any($event.target).value)">
          </label>
          <label>{{ labels().description }}
            <textarea [maxLength]="descriptionLimit" [value]="description()" (input)="description.set($any($event.target).value)"></textarea>
          </label>
          <label>{{ labels().template }}
            <select #templateControl [value]="templateVersion()" [disabled]="busy()" (change)="selectStandardTemplate($any($event.target).value)">
              <option value="">{{ labels().blank }}</option>
              <optgroup [label]="labels().standard">
                <option [value]="presentationFeedbackTemplate">
                  {{ labels().presentationFeedback }}
                </option>
              </optgroup>
              @if (selectedTemplate(); as selected) {
                <option selected [value]="selected.versionId">
                  {{ selected.versionNo ? labels().templateVersion(selected.title, selected.versionNo) : selected.title }}
                </option>
              }
            </select>
          </label>
          <button #libraryToggle type="button" [disabled]="busy()" [attr.aria-expanded]="templateLibraryOpen()"
            (click)="toggleTemplateLibrary()">{{ labels().browseTemplates }}</button>
          @if (templateRetirementMessage(); as message) {
            <p [attr.role]="message === 'retired' ? 'status' : 'alert'">{{ labels()[message] }}</p>
          }
          @if (templateLibraryOpen()) {
            <div class="aq-actions">
              @for (kind of templateScopes; track kind) {
                <button type="button" [disabled]="busy()" [attr.aria-pressed]="templateScope() === kind"
                  (click)="loadTemplates(kind)">{{ labels().scopes[kind] }}</button>
              }
            </div>
            @if (templateLoading()) { <p role="status">{{ labels().loading }}</p> }
            @if (templateFailed()) { <p role="alert">{{ labels().templateError }}</p> }
            @if (templatePage(); as templates) {
              <ul class="aq-list">
                @for (template of templates.items; track template.id) {
                  <li class="aq-actions">
                    <button type="button" [disabled]="busy()" [attr.aria-label]="labels().selectTemplate + ' · ' + template.title"
                      (click)="selectLibraryTemplate(template)">{{ template.title }}</button>
                    <button type="button" [disabled]="busy()" [attr.aria-label]="labels().templateHistory(template.title)"
                      [attr.aria-expanded]="templateHistory()?.template.id === template.id"
                      (click)="loadTemplateVersions(template)">{{ labels().templateVersions }}</button>
                    @if (canRetirePersonalTemplate(template)) {
                      <button type="button" [disabled]="busy() || templateLoading()" [attr.aria-label]="labels().retireTitle(template.title)"
                        (click)="reviewTemplateRetirement(template)">{{ labels().retire }}</button>
                    }
                  </li>
                } @empty { <li>{{ labels().templateEmpty }}</li> }
              </ul>
              @if (templates.nextCursor; as cursor) {
                <button type="button" [disabled]="busy()" (click)="loadTemplates(templateScope(), cursor)">{{ labels().more }}</button>
              }
            }
            @if (templateRetirement(); as review) {
              <fieldset>
                <legend>{{ labels().retireTitle(review.title) }}</legend>
                <p>{{ labels().retireRevision(review.revision) }}</p>
                <p>{{ labels().retireHint }}</p>
                <button #cancelRetirementControl type="button" [disabled]="busy()" (click)="cancelTemplateRetirement()">{{ labels().cancelRetire }}</button>
                <button type="button" [disabled]="busy()" (click)="confirmTemplateRetirement()">{{ labels().confirmRetire }}</button>
              </fieldset>
            }
            @if (templateHistory(); as history) {
              <fieldset>
                <legend>{{ labels().templateHistory(history.template.title) }}</legend>
                @if (history.page; as versions) {
                  <ul class="aq-list">
                    @for (version of versions.items; track version.id) {
                      <li><button type="button" [disabled]="busy()" (click)="selectLibraryVersion(history.template, version)">
                        {{ labels().templateVersion(version.title, version.versionNo) }}
                      </button></li>
                    } @empty { <li>{{ labels().templateVersionsEmpty }}</li> }
                  </ul>
                  @if (versions.nextCursor; as cursor) {
                    <button type="button" [disabled]="busy() || templateLoading()" (click)="loadTemplateVersions(history.template, cursor)">
                      {{ labels().more }}
                    </button>
                  }
                }
              </fieldset>
            }
          }
          <button type="submit" [disabled]="busy()">{{ labels().create }}</button>
        </form>
        <form class="aq-actions" (submit)="applyCatalogueFilters($event)">
          <label>{{ labels().search }}
            <input type="search" maxlength="100" [value]="searchText()" (input)="searchText.set($any($event.target).value)">
          </label>
          <label>{{ labels().state }}
            <select [value]="selectedState()" (change)="selectedState.set($any($event.target).value)">
              <option value="">{{ labels().allStates }}</option>
              <option value="draft">{{ labels().draft }}</option>
              <option value="published">{{ labels().publishedState }}</option>
            </select>
          </label>
          <button type="submit" [disabled]="busy()">{{ labels().apply }}</button>
          @if (catalogueFiltered()) {
            <button type="button" [disabled]="busy()" (click)="clearCatalogueFilters()">{{ labels().clear }}</button>
          }
        </form>
        <ul class="aq-list">
          @for (form of available.items; track form.id) {
            <li class="aq-actions">
              <span>{{ form.title }}</span>
              <button type="button" [disabled]="busy()" [attr.aria-label]="labels().edit + ' · ' + form.title"
                (click)="editing.set(form)">{{ labels().edit }}</button>
              @if (editingMetadata() === form) {
                <form (submit)="saveMetadata($event, form, draftTitle.value, draftDescription.value)">
                  <label>{{ labels().title }}
                    <input #draftTitle required maxlength="200" [value]="form.title" [disabled]="busy()">
                  </label>
                  <label>{{ labels().description }}
                    <textarea #draftDescription [maxLength]="descriptionLimit"
                              [value]="form.description ?? ''" [disabled]="busy()"></textarea>
                  </label>
                  <button type="submit" [disabled]="busy()">{{ form.versionNo === 1 ? labels().saveDetails : labels().savePublishedDetails }}</button>
                  <button type="button" [disabled]="busy()" (click)="editingMetadata.set(null)">{{ labels().cancelDetails }}</button>
                </form>
              } @else if (form.versionNo === 1 || form.canEditPublishedMetadata === true) {
                @let label = form.versionNo === 1 ? labels().editDetails : labels().editPublishedDetails;
                <button type="button" [disabled]="busy()" [attr.aria-label]="label + ' · ' + form.title"
                  (click)="editingMetadata.set(form)">{{ label }}</button>
              }
              @if (form.canReadHistory) {
                <app-aq-form-history [formId]="form.id" [title]="form.title" />
                @if ((form.versionNo ?? 0) > 1) {
                  <button type="button" [attr.aria-expanded]="publicationForm() === form.id"
                    [attr.aria-label]="labels().publicSurvey + ' · ' + form.title" (click)="togglePublication(form.id)">
                    {{ labels().publicSurvey }}
                  </button>
                  @if (publicationForm() === form.id) { <app-aq-workspace-publication [formId]="form.id" /> }
                }
              }
              @if (form.description) { <p>{{ form.description }}</p> }
            </li>
          } @empty { <li>{{ catalogueFiltered() ? labels().noMatches : labels().empty }}</li> }
        </ul>
        @if (available.nextCursor) {
          <button type="button" [disabled]="busy()" (click)="load(available.nextCursor)">{{ labels().more }}</button>
        }
      }
    </section>
  `,
  styleUrl: './aq-page.css'
})
export class AqWorkspaceSurveys {
  protected readonly i18n = inject(I18nService);
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  private readonly api = inject(AqApi);
  private readonly auth = inject(AuthSessionFacade);
  private readonly destroy = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly draftEditor = viewChild(AqWorkspaceDraftEditor);
  private readonly templateControl = viewChild<ElementRef<HTMLSelectElement>>('templateControl');
  private readonly libraryToggle = viewChild<ElementRef<HTMLButtonElement>>('libraryToggle');
  private readonly cancelRetirementControl = viewChild<ElementRef<HTMLButtonElement>>('cancelRetirementControl');
  private readonly selection = inject(WorkspaceSelectionFacade).selection;
  private readonly routeWorkspace = toSignal(inject(ActivatedRoute).paramMap.pipe(
    map(params => params.get('workspaceId'))), { initialValue: null });
  private readonly realtime = inject(RealtimeFacade);
  private readonly routeScope = computed(() => {
    const workspaceId = this.routeWorkspace();
    const actorId = this.auth.currentUser()?.userId;
    const tenant = this.auth.currentTenant();
    if (!workspaceId || !actorId || !tenant?.isAvailable || tenant.isPlatformScope) return null;
    return { workspaceId, actorId, tenantId: tenant.tenantId };
  });
  private readonly scope = computed<CatalogueScope | null>(() => {
    const route = this.routeScope();
    if (!route || this.selection().workspaceId !== route.workspaceId) return null;
    return { ...route, authorizationRevision: this.realtime.authorizationRevision() };
  }, { equal: (a, b) => a?.workspaceId === b?.workspaceId && a?.tenantId === b?.tenantId &&
    a?.actorId === b?.actorId && a?.authorizationRevision === b?.authorizationRevision });
  protected readonly appearanceContexts = computed(() => {
    const scope = this.scope();
    return scope ? [{ id: scope.workspaceId,
      key: JSON.stringify([scope.workspaceId, scope.tenantId, scope.actorId, scope.authorizationRevision]) }] : [];
  });
  private revision = 0;
  protected readonly page = signal<Page<SurveySummary> | null>(null);
  protected readonly searchText = signal('');
  protected readonly selectedState = signal<SurveyStateFilter>('');
  private readonly catalogueFilters = signal<{ search: string; state: SurveyStateFilter }>({ search: '', state: '' });
  protected readonly catalogueFiltered = computed(() => {
    const { search, state } = this.catalogueFilters();
    return Boolean(search || state);
  });
  protected readonly title = signal('');
  protected readonly description = signal('');
  protected readonly descriptionLimit = maximumAqDescriptionLength;
  protected readonly presentationFeedbackTemplate = AQ_PRESENTATION_FEEDBACK_TEMPLATE;
  protected readonly templateVersion = signal('');
  protected readonly selectedTemplate = signal<TemplateSummary | null>(null);
  protected readonly templateLibraryOpen = signal(false);
  protected readonly templateScopes: readonly TemplateScope[] = ['personal', 'workspace', 'tenant'];
  protected readonly templateScope = signal<TemplateScope>('workspace');
  protected readonly templatePage = signal<Page<TemplateSummary> | null>(null);
  protected readonly templateHistory = signal<TemplateHistory | null>(null);
  protected readonly templateRetirement = signal<PersonalTemplate | null>(null);
  protected readonly templateRetirementMessage = signal<'retired' | 'retireConflict' | 'retireFailed' | null>(null);
  protected readonly templateLoading = signal(false);
  protected readonly templateFailed = signal(false);
  private templateGeneration = 0;
  private templateIntent?: { title: string; description: string; versionId: string; id: string };
  protected readonly editing = signal<SurveySummary | null>(null);
  protected readonly draftRecovery = signal<AqDraftRecovery | undefined>(undefined);
  protected readonly publicationForm = signal<string | null>(null);
  protected readonly editingMetadata = signal<SurveySummary | null>(null);
  protected readonly metadataConflict = signal(false);
  protected readonly busy = signal(false);
  protected readonly failed = signal(false);
  protected readonly created = signal(false);
  protected readonly publishedVersion = signal<number | null>(null);
  private draftToReopen?: string;
  private creationPending = false;

  constructor() {
    let previousScope: CatalogueScope | null = null;
    effect(() => {
      const scope = this.scope();
      const pendingScope = !scope && this.selection().status === 'loading' ? this.routeScope() : null;
      const route = scope ?? pendingScope;
      const sameScope = route && previousScope && route.workspaceId === previousScope.workspaceId &&
        route.tenantId === previousScope.tenantId && route.actorId === previousScope.actorId;
      // Preserve unsaved edits in memory while the same scope is reauthorized.
      this.draftToReopen = sameScope ? untracked(() => this.editing()?.id) ?? this.draftToReopen : undefined;
      if (sameScope) {
        const recovery = untracked(() => this.draftEditor()?.captureRecovery());
        if (recovery) this.draftRecovery.set(recovery);
      } else {
        this.draftRecovery.set(undefined);
      }
      previousScope = scope ?? (sameScope ? previousScope : null);
      this.revision++;
      this.page.set(null);
      this.editing.set(null);
      this.publicationForm.set(null);
      this.editingMetadata.set(null);
      this.metadataConflict.set(false);
      this.searchText.set('');
      this.selectedState.set('');
      this.catalogueFilters.set({ search: '', state: '' });
      // Locally authored details can survive a same-scope recheck until a create is sent.
      if (!sameScope || this.creationPending) {
        this.title.set('');
        this.description.set('');
      }
      this.creationPending = false;
      this.templateVersion.set('');
      this.selectedTemplate.set(null);
      this.templateLibraryOpen.set(false);
      this.templatePage.set(null);
      this.templateHistory.set(null);
      this.templateRetirement.set(null);
      this.templateRetirementMessage.set(null);
      this.templateLoading.set(false);
      this.templateFailed.set(false);
      this.templateIntent = undefined;
      this.templateGeneration++;
      this.failed.set(false);
      this.created.set(false);
      this.publishedVersion.set(null);
      this.busy.set(false);
      if (scope) untracked(() => this.load());
    });
  }

  protected publicationCompleted(versionNo: number): void {
    this.publishedVersion.set(versionNo);
    this.closeEditor();
  }

  protected closeEditor(): void {
    this.editing.set(null);
    this.draftRecovery.set(undefined);
    this.load();
  }

  protected togglePublication(formId: string): void {
    this.publicationForm.update(current => current === formId ? null : formId);
  }

  protected applyCatalogueFilters(event: Event): void {
    event.preventDefault();
    const search = this.searchText().trim();
    if (this.busy() || search.length > 100) return;
    this.catalogueFilters.set({ search, state: this.selectedState() });
    this.load();
  }

  protected clearCatalogueFilters(): void {
    if (this.busy()) return;
    this.searchText.set('');
    this.selectedState.set('');
    this.catalogueFilters.set({ search: '', state: '' });
    this.load();
  }

  protected load(cursor?: string): void {
    const scope = this.scope();
    if (!scope || this.busy()) return;
    this.editingMetadata.set(null);
    this.metadataConflict.set(false);
    const revision = ++this.revision;
    this.busy.set(true);
    this.failed.set(false);
    const { search, state } = this.catalogueFilters();
    const query = { ...(cursor ? { cursor } : {}), ...(search ? { search } : {}), ...(state ? { state } : {}) };
    this.api.read<Page<SurveySummary>>('workspaces/' + aqSegment(scope.workspaceId) + '/survey-forms', query)
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: value => {
          if (!this.current(scope, revision)) return;
          this.page.set(cursor ? { ...value, items: [...(this.page()?.items ?? []), ...value.items] } : value);
          if (this.draftToReopen) {
            const draft = value.items.find(item => item.id === this.draftToReopen) ?? null;
            if (!draft) this.draftRecovery.set(undefined);
            this.editing.set(draft);
            this.draftToReopen = undefined;
          }
          this.busy.set(false);
        },
        error: () => this.fail(scope, revision),
      });
  }

  protected saveMetadata(event: Event, form: SurveySummary, rawTitle: string, rawDescription: string): void {
    event.preventDefault();
    const scope = this.scope();
    const title = rawTitle.trim();
    const description = rawDescription.trim() || null;
    if (!scope || this.busy() || this.editingMetadata() !== form ||
        (form.versionNo !== 1 && form.canEditPublishedMetadata !== true) ||
        !title || title.length > 200 || (description?.length ?? 0) > this.descriptionLimit) return;

    const revision = ++this.revision;
    this.busy.set(true);
    this.failed.set(false);
    this.api.command<SurveySummary>('PATCH', 'forms/' + aqSegment(form.id) + '/metadata', {
      expectedTitle: form.title, expectedDescription: form.description ?? null, title, description,
      ...(form.versionNo !== 1 ? { expectedVersionNo: form.versionNo } : {}),
    }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: response => {
        if (!this.current(scope, revision)) return;
        if (response?.id !== form.id) {
          this.fail(scope, revision);
          return;
        }
        this.busy.set(false);
        this.load();
      },
      error: error => {
        if (!this.current(scope, revision)) return;
        this.metadataConflict.set(normalizeApiError(error).httpStatus === 409);
        this.fail(scope, revision);
      },
    });
  }

  protected create(event: Event): void {
    event.preventDefault();
    const scope = this.scope();
    const title = this.title().trim();
    const description = this.description().trim();
    if (!scope || !title || description.length > this.descriptionLimit || !this.page() || this.busy()) return;
    const revision = ++this.revision;
    this.busy.set(true);
    this.failed.set(false);
    this.created.set(false);
    const selected = this.selectedTemplate();
    let body: ReturnType<typeof surveyFormCreateBody> & { template?: TemplateSelection } =
      surveyFormCreateBody('workspace', scope.workspaceId, title, selected ? '' : this.templateVersion(), description);
    if (selected) {
      if (this.templateIntent?.title !== title || this.templateIntent.description !== description ||
          this.templateIntent.versionId !== selected.versionId)
        this.templateIntent = { title, description, versionId: selected.versionId, id: createCryptographicUuid() };
      body = { ...body, template: { templateId: selected.id, templateVersionId: selected.versionId, intentId: this.templateIntent.id } };
    }
    this.creationPending = true;
    this.api.command<{ id: string; versionNo: number }>('POST', 'forms', body)
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: () => {
          if (!this.current(scope, revision)) return;
          this.creationPending = false;
          this.title.set('');
          this.description.set('');
          this.templateVersion.set('');
          this.selectedTemplate.set(null);
          this.templateIntent = undefined;
          this.closeTemplateLibrary();
          this.created.set(true);
          this.busy.set(false);
          this.load();
        },
        error: () => this.fail(scope, revision),
      });
  }

  protected selectStandardTemplate(version: string): void {
    if (version !== this.selectedTemplate()?.versionId) this.selectedTemplate.set(null);
    this.templateVersion.set(version);
  }

  protected selectLibraryTemplate(template: TemplateSummary): void {
    this.selectedTemplate.set(template);
    this.templateVersion.set(template.versionId);
    this.closeTemplateLibrary();
    const generation = this.templateGeneration;
    afterNextRender(() => {
      if (this.templateGeneration === generation) this.templateControl()?.nativeElement.focus();
    }, { injector: this.injector });
  }

  protected selectLibraryVersion(template: TemplateSummary, version: TemplateVersionSummary): void {
    const history = this.templateHistory();
    if (history?.template.id !== template.id || !history.page?.items.some(item => item.id === version.id)) return;
    this.selectLibraryTemplate({ id: template.id, title: version.title, versionId: version.id, versionNo: version.versionNo });
  }

  protected canRetirePersonalTemplate(template: TemplateSummary): template is PersonalTemplate {
    return this.templateScope() === 'personal' && template.scope === 'personal'
      && typeof template.revision === 'number' && Number.isSafeInteger(template.revision) && template.revision > 0;
  }

  protected reviewTemplateRetirement(template: TemplateSummary): void {
    if (this.busy() || this.templateLoading() || !this.canRetirePersonalTemplate(template)) return;
    this.templateRetirementMessage.set(null);
    this.templateHistory.set(null);
    this.templateRetirement.set(template);
    afterNextRender(() => {
      if (this.templateRetirement() === template) this.cancelRetirementControl()?.nativeElement.focus();
    }, { injector: this.injector });
  }

  protected cancelTemplateRetirement(): void {
    if (this.busy()) return;
    this.templateRetirement.set(null);
    this.libraryToggle()?.nativeElement.focus();
  }

  protected confirmTemplateRetirement(): void {
    const review = this.templateRetirement();
    const workspace = this.scope();
    if (!review || !workspace || this.busy()) return;
    const current = this.templatePage()?.items.find(item => item.id === review.id && item.revision === review.revision);
    if (!current || !this.canRetirePersonalTemplate(current)) return;

    const revision = ++this.revision;
    const isCurrent = () => this.current(workspace, revision);
    const complete = (message: 'retired' | 'retireConflict' | 'retireFailed', clearSelection: boolean) => {
      if (!isCurrent()) return;
      if (clearSelection) this.clearTemplateSelection(review.id);
      this.templateRetirementMessage.set(message);
      this.busy.set(false);
      this.loadTemplates('personal');
      afterNextRender(() => {
        if (isCurrent()) this.libraryToggle()?.nativeElement.focus();
      }, { injector: this.injector });
    };
    this.busy.set(true);
    this.api.command<TemplateSummary>('POST', 'survey-templates/' + aqSegment(review.id) + '/retire',
      { expectedRevision: review.revision })
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: () => complete('retired', true),
        error: error => complete(normalizeApiError(error).httpStatus === 409 ? 'retireConflict' : 'retireFailed',
          isTemplateAccessLost(error)),
      });
  }

  private clearTemplateSelection(templateId: string): void {
    if (this.selectedTemplate()?.id !== templateId) return;
    this.selectedTemplate.set(null);
    this.templateVersion.set('');
    this.templateIntent = undefined;
  }

  private closeTemplateLibrary(): void {
    this.templateLibraryOpen.set(false);
    this.templateHistory.set(null);
    this.templateRetirement.set(null);
    this.templateGeneration++;
  }

  protected toggleTemplateLibrary(): void {
    if (this.templateLibraryOpen()) this.closeTemplateLibrary();
    else {
      this.templateLibraryOpen.set(true);
      this.loadTemplates(this.templateScope());
    }
  }

  protected loadTemplateVersions(template: TemplateSummary, cursor?: string): void {
    const workspace = this.scope();
    if (this.busy() || !workspace || (cursor && this.templateLoading())
      || !this.templatePage()?.items.some(item => item.id === template.id)) return;
    const generation = ++this.templateGeneration;
    const previous = this.templateHistory();
    this.templateRetirement.set(null);
    if (!cursor && previous?.template.id === template.id) {
      this.templateHistory.set(null);
      this.templateLoading.set(false);
      return;
    }
    this.templateHistory.set({ template, page: cursor ? previous?.page ?? null : null });
    this.templateFailed.set(false);
    this.templateLoading.set(true);
    this.api.read<Page<TemplateVersionSummary>>('survey-templates/' + aqSegment(template.id) + '/versions', cursor ? { cursor } : {})
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: result => {
          if (generation !== this.templateGeneration || workspace !== this.scope()) return;
          this.templateLoading.set(false);
          this.templateHistory.set({ template, page: cursor
            ? { ...result, items: [...(this.templateHistory()?.page?.items ?? []), ...result.items] } : result });
        },
        error: error => {
          if (generation !== this.templateGeneration || workspace !== this.scope()) return;
          this.templateLoading.set(false);
          this.templateHistory.set(null);
          this.templateFailed.set(true);
          if (isTemplateAccessLost(error)) {
            this.templatePage.update(page => page && ({ ...page, items: page.items.filter(item => item.id !== template.id) }));
            this.clearTemplateSelection(template.id);
          }
        },
      });
  }

  protected loadTemplates(kind: TemplateScope, cursor?: string): void {
    const workspace = this.scope();
    const scopeId = kind === 'workspace' ? workspace?.workspaceId :
      kind === 'personal' ? workspace?.actorId : workspace?.tenantId;
    const generation = ++this.templateGeneration;
    this.templateScope.set(kind);
    this.templateHistory.set(null);
    this.templateRetirement.set(null);
    this.templateFailed.set(false);
    this.templateLoading.set(Boolean(scopeId));
    if (!cursor) this.templatePage.set(null);
    if (!scopeId) {
      this.templateFailed.set(true);
      return;
    }
    this.api.read<Page<TemplateSummary>>('survey-templates', { scopeType: kind, scopeId, ...(cursor ? { cursor } : {}) })
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: result => {
          if (generation !== this.templateGeneration || workspace !== this.scope()) return;
          this.templateLoading.set(false);
          this.templatePage.set(cursor ? { ...result, items: [...(this.templatePage()?.items ?? []), ...result.items] } : result);
        },
        error: () => {
          if (generation !== this.templateGeneration || workspace !== this.scope()) return;
          this.templateLoading.set(false);
          this.templateFailed.set(true);
        },
      });
  }

  private current(scope: CatalogueScope, revision: number): boolean {
    return this.scope() === scope && this.revision === revision;
  }

  private fail(scope: CatalogueScope, revision: number): void {
    if (!this.current(scope, revision)) return;
    this.draftToReopen = undefined;
    this.draftRecovery.set(undefined);
    this.creationPending = false;
    this.page.set(null);
    this.failed.set(true);
    this.busy.set(false);
  }
}
