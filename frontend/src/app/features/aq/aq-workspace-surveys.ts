import { afterNextRender, Component, DestroyRef, ElementRef, Injector, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { map } from 'rxjs';
import { normalizeApiError } from '../../core/api/api-error.adapter';
import { AuthSessionFacade } from '../../core/auth/auth-session.facade';
import { I18nService } from '../../core/i18n/i18n.service';
import { createCryptographicUuid } from '../../core/security/client-id';
import { WorkspaceSelectionFacade } from '../../core/workspace/workspace-selection.facade';
import { AQ_PRESENTATION_FEEDBACK_TEMPLATE, AqApi, Page, aqSegment, surveyFormCreateBody } from './aq-api';
import { AqAppearanceSettings } from './aq-appearance-settings';
import { AqWorkspaceDraftEditor } from './aq-workspace-draft-editor';

interface SurveySummary { id: string; title: string; versionNo?: number; canPublishFirstVersion?: boolean }
type TemplateScope = 'personal' | 'workspace' | 'tenant';
interface TemplateSummary { id: string; title: string; versionId: string; versionNo?: number }
interface TemplateVersionSummary { id: string; title: string; versionNo: number }
interface TemplateHistory { template: TemplateSummary; page: Page<TemplateVersionSummary> | null }
interface TemplateSelection { templateId: string; templateVersionId: string; intentId: string }

function isTemplateAccessLost(error: unknown): boolean {
  const { httpStatus } = normalizeApiError(error);
  return httpStatus === 401 || httpStatus === 403 || httpStatus === 404;
}

const copy = {
  en: { back: 'Presentation event management', heading: 'Workspace survey forms', title: 'Survey title',
    create: 'Create survey draft', template: 'Form template', blank: 'Blank form',
    standard: 'Standard templates', presentationFeedback: 'Presentation feedback', loading: 'Loading…', error: 'The survey drafts could not be loaded or changed.',
    browseTemplates: 'Browse template library', selectTemplate: 'Select template', templateEmpty: 'No templates in this scope.',
    templateError: 'Templates could not be loaded.',
    templateVersions: 'Versions', templateHistory: (title: string) => `Versions of ${title}`,
    templateVersion: (title: string, version: number) => `${title} (version ${version})`,
    templateVersionsEmpty: 'No template versions are available.', scopes: { personal: 'Personal', workspace: 'Workspace', tenant: 'Tenant' },
    edit: 'Edit draft', empty: 'No survey forms in this workspace.', more: 'Load more', retry: 'Reload', created: 'Survey draft created.', published: 'Survey version published.' },
  ja: { back: '発表イベントの運営', heading: 'ワークスペースのアンケート', title: 'アンケート名',
    create: '下書きを作成', template: 'フォームのテンプレート', blank: '空のフォーム',
    standard: '標準テンプレート', presentationFeedback: '発表へのフィードバック', loading: '読み込み中…', error: 'アンケートを読み込めないか、変更できませんでした。',
    browseTemplates: 'テンプレートライブラリを開く', selectTemplate: 'テンプレートを選択', templateEmpty: 'この範囲にはテンプレートがありません。',
    templateError: 'テンプレートを読み込めませんでした。',
    templateVersions: '公開版', templateHistory: (title: string) => `${title}の公開版`,
    templateVersion: (title: string, version: number) => `${title}（第${version}版）`,
    templateVersionsEmpty: '利用できるテンプレートの公開版がありません。', scopes: { personal: '個人', workspace: 'ワークスペース', tenant: 'テナント' },
    edit: '下書きを編集', empty: 'このワークスペースにはアンケートがありません。', more: 'さらに表示', retry: '再読み込み', created: '下書きを作成しました。', published: 'アンケートの版を公開しました。' },
} as const;

@Component({
  imports: [RouterLink, AqWorkspaceDraftEditor, AqAppearanceSettings],
  styleUrl: './aq-page.css',
  template: `
    <section class="aq-page" [attr.lang]="i18n.localeTag()">
      <a routerLink="/aq/manage">{{ labels().back }}</a>
      <h1>{{ labels().heading }}</h1>
      @if (busy()) { <p role="status">{{ labels().loading }}</p> }
      @if (failed()) {
        <p role="alert">{{ labels().error }}</p>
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
          (closed)="closeEditor()" (published)="publicationCompleted($event)" />
      } @else if (page(); as available) {
        <form (submit)="create($event)">
          <label>{{ labels().title }}
            <input type="text" required maxlength="200" [value]="title()" (input)="title.set($any($event.target).value)">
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
                <option [value]="selected.versionId" selected>
                  {{ selected.versionNo ? labels().templateVersion(selected.title, selected.versionNo) : selected.title }}
                </option>
              }
            </select>
          </label>
          <button type="button" [attr.aria-expanded]="templateLibraryOpen()" (click)="toggleTemplateLibrary()">{{ labels().browseTemplates }}</button>
          @if (templateLibraryOpen()) {
            <div class="aq-actions">
              @for (kind of templateScopes; track kind) {
                <button type="button" [attr.aria-pressed]="templateScope() === kind"
                  (click)="loadTemplates(kind)">{{ labels().scopes[kind] }}</button>
              }
            </div>
            @if (templateLoading()) { <p role="status">{{ labels().loading }}</p> }
            @if (templateFailed()) { <p role="alert">{{ labels().templateError }}</p> }
            @if (templatePage(); as templates) {
              <ul class="aq-list">
                @for (template of templates.items; track template.id) {
                  <li class="aq-actions">
                    <button type="button" [attr.aria-label]="labels().selectTemplate + ' · ' + template.title"
                      (click)="selectLibraryTemplate(template)">{{ template.title }}</button>
                    <button type="button" [attr.aria-label]="labels().templateHistory(template.title)"
                      [attr.aria-expanded]="templateHistory()?.template.id === template.id"
                      (click)="loadTemplateVersions(template)">{{ labels().templateVersions }}</button>
                  </li>
                } @empty { <li>{{ labels().templateEmpty }}</li> }
              </ul>
              @if (templates.nextCursor; as cursor) {
                <button type="button" (click)="loadTemplates(templateScope(), cursor)">{{ labels().more }}</button>
              }
            }
            @if (templateHistory(); as history) {
              <fieldset>
                <legend>{{ labels().templateHistory(history.template.title) }}</legend>
                @if (history.page; as versions) {
                  <ul class="aq-list">
                    @for (version of versions.items; track version.id) {
                      <li><button type="button" (click)="selectLibraryVersion(history.template, version)">
                        {{ labels().templateVersion(version.title, version.versionNo) }}
                      </button></li>
                    } @empty { <li>{{ labels().templateVersionsEmpty }}</li> }
                  </ul>
                  @if (versions.nextCursor; as cursor) {
                    <button type="button" [disabled]="templateLoading()" (click)="loadTemplateVersions(history.template, cursor)">
                      {{ labels().more }}
                    </button>
                  }
                }
              </fieldset>
            }
          }
          <button type="submit" [disabled]="busy()">{{ labels().create }}</button>
        </form>
        <ul class="aq-list">
          @for (form of available.items; track form.id) {
            <li class="aq-actions">
              <span>{{ form.title }}</span>
              <button type="button" [disabled]="busy()" [attr.aria-label]="labels().edit + ' · ' + form.title"
                (click)="editing.set(form)">{{ labels().edit }}</button>
            </li>
          } @empty { <li>{{ labels().empty }}</li> }
        </ul>
        @if (available.nextCursor) {
          <button type="button" [disabled]="busy()" (click)="load(available.nextCursor)">{{ labels().more }}</button>
        }
      }
    </section>
  `,
})
export class AqWorkspaceSurveys {
  protected readonly i18n = inject(I18nService);
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  private readonly api = inject(AqApi);
  private readonly auth = inject(AuthSessionFacade);
  private readonly destroy = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly templateControl = viewChild<ElementRef<HTMLSelectElement>>('templateControl');
  private readonly selection = inject(WorkspaceSelectionFacade).selection;
  private readonly routeWorkspace = toSignal(inject(ActivatedRoute).paramMap.pipe(
    map(params => params.get('workspaceId'))), { initialValue: null });
  private readonly scope = computed(() => {
    const workspaceId = this.routeWorkspace();
    return workspaceId && this.selection().workspaceId === workspaceId ? workspaceId : null;
  });
  protected readonly appearanceContexts = computed(() => {
    const id = this.scope();
    const actor = this.auth.currentUser();
    const tenant = this.auth.currentTenant();
    return id && actor && tenant ? [{ id, key: id + ':' + tenant.tenantId + ':' + actor.userId }] : [];
  });
  private revision = 0;
  protected readonly page = signal<Page<SurveySummary> | null>(null);
  protected readonly title = signal('');
  protected readonly presentationFeedbackTemplate = AQ_PRESENTATION_FEEDBACK_TEMPLATE;
  protected readonly templateVersion = signal('');
  protected readonly selectedTemplate = signal<TemplateSummary | null>(null);
  protected readonly templateLibraryOpen = signal(false);
  protected readonly templateScopes: readonly TemplateScope[] = ['personal', 'workspace', 'tenant'];
  protected readonly templateScope = signal<TemplateScope>('workspace');
  protected readonly templatePage = signal<Page<TemplateSummary> | null>(null);
  protected readonly templateHistory = signal<TemplateHistory | null>(null);
  protected readonly templateLoading = signal(false);
  protected readonly templateFailed = signal(false);
  private templateGeneration = 0;
  private templateIntent?: { title: string; versionId: string; id: string };
  protected readonly editing = signal<SurveySummary | null>(null);
  protected readonly busy = signal(false);
  protected readonly failed = signal(false);
  protected readonly created = signal(false);
  protected readonly publishedVersion = signal<number | null>(null);

  constructor() {
    effect(() => {
      const scope = this.scope();
      const actor = this.auth.currentUser();
      const tenant = this.auth.currentTenant();
      this.revision++;
      this.page.set(null);
      this.editing.set(null);
      this.title.set('');
      this.templateVersion.set('');
      this.selectedTemplate.set(null);
      this.templateLibraryOpen.set(false);
      this.templatePage.set(null);
      this.templateHistory.set(null);
      this.templateLoading.set(false);
      this.templateFailed.set(false);
      this.templateIntent = undefined;
      this.templateGeneration++;
      this.failed.set(false);
      this.created.set(false);
      this.publishedVersion.set(null);
      this.busy.set(false);
      if (scope && actor && tenant) untracked(() => this.load());
    });
  }

  protected publicationCompleted(versionNo: number): void {
    this.publishedVersion.set(versionNo);
    this.closeEditor();
  }

  protected closeEditor(): void {
    this.editing.set(null);
    this.load();
  }

  protected load(cursor?: string): void {
    const scope = this.scope();
    if (!scope || this.busy()) return;
    const revision = ++this.revision;
    this.busy.set(true);
    this.failed.set(false);
    this.api.read<Page<SurveySummary>>('workspaces/' + aqSegment(scope) + '/survey-forms', cursor ? { cursor } : {})
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: value => {
          if (!this.current(scope, revision)) return;
          this.page.set(cursor ? { ...value, items: [...(this.page()?.items ?? []), ...value.items] } : value);
          this.busy.set(false);
        },
        error: () => this.fail(scope, revision),
      });
  }

  protected create(event: Event): void {
    event.preventDefault();
    const scope = this.scope();
    const title = this.title().trim();
    if (!scope || !title || !this.page() || this.busy()) return;
    const revision = ++this.revision;
    this.busy.set(true);
    this.failed.set(false);
    this.created.set(false);
    const selected = this.selectedTemplate();
    let body: ReturnType<typeof surveyFormCreateBody> & { template?: TemplateSelection } =
      surveyFormCreateBody('workspace', scope, title, selected ? '' : this.templateVersion());
    if (selected) {
      if (this.templateIntent?.title !== title || this.templateIntent.versionId !== selected.versionId)
        this.templateIntent = { title, versionId: selected.versionId, id: createCryptographicUuid() };
      body = { ...body, template: { templateId: selected.id, templateVersionId: selected.versionId, intentId: this.templateIntent.id } };
    }
    this.api.command<{ id: string; versionNo: number }>('POST', 'forms', body)
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: () => {
          if (!this.current(scope, revision)) return;
          this.title.set('');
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

  private closeTemplateLibrary(): void {
    this.templateLibraryOpen.set(false);
    this.templateHistory.set(null);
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
    if (!workspace || (cursor && this.templateLoading())
      || !this.templatePage()?.items.some(item => item.id === template.id)) return;
    const generation = ++this.templateGeneration;
    const previous = this.templateHistory();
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
            if (this.selectedTemplate()?.id === template.id) {
              this.selectedTemplate.set(null);
              this.templateVersion.set('');
              this.templateIntent = undefined;
            }
          }
        },
      });
  }

  protected loadTemplates(kind: TemplateScope, cursor?: string): void {
    const workspace = this.scope();
    const scopeId = kind === 'workspace' ? workspace : kind === 'personal'
      ? this.auth.currentUser()?.userId : this.auth.currentTenant()?.tenantId;
    const generation = ++this.templateGeneration;
    this.templateScope.set(kind);
    this.templateHistory.set(null);
    this.templateFailed.set(false);
    this.templateLoading.set(!!scopeId);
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

  private current(scope: string, revision: number): boolean {
    return this.scope() === scope && this.revision === revision;
  }

  private fail(scope: string, revision: number): void {
    if (!this.current(scope, revision)) return;
    this.page.set(null);
    this.failed.set(true);
    this.busy.set(false);
  }
}
