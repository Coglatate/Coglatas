import { Component, computed, DestroyRef, effect, inject, input, output, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type { Observable } from 'rxjs';
import { AuthSessionFacade } from '../../core/auth/auth-session.facade';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { createLocalOpaqueId } from '../../core/security/client-id';
import { AqApi, aqSegment, Page, SurveyField } from './aq-api';

type Scope = 'personal' | 'workspace' | 'tenant';
type Library = Scope | 'all';
const allLibraries: readonly Library[] = ['all', 'personal', 'workspace', 'tenant'];
interface Template { id: string; title: string; scope: Scope }
interface Version { id: string; title: string; versionNo: number }
interface Preview extends Version { fields: SurveyField[] }
export interface AqEventTemplateChoice { templateId: string; templateVersionId: string }

const labels = {
  en: {
    library: 'Template library scope', all: 'All libraries',
    search: 'Search template titles', searchAction: 'Search templates',
    template: 'Library template', version: 'Published template version', choose: 'Select a template',
    chooseVersion: 'Select a version', more: 'Load more templates', moreVersions: 'Load more versions',
    loading: 'Loading templates…', failed: 'Could not load the template library or version.',
    retry: 'Try again', empty: 'No templates match this search.', noVersions: 'No published versions are available.', preview: 'Template preview',
    scopes: { personal: 'Personal', workspace: 'Workspace', tenant: 'Tenant' },
  },
  ja: {
    library: 'ライブラリの範囲', all: 'すべてのライブラリ',
    search: 'テンプレート名を検索', searchAction: 'テンプレートを検索',
    template: 'ライブラリのテンプレート', version: 'テンプレートの公開版', choose: 'テンプレートを選択',
    chooseVersion: '版を選択', more: 'さらにテンプレートを表示', moreVersions: 'さらに版を表示',
    loading: 'テンプレートを読み込み中…', failed: 'テンプレートライブラリまたは版を読み込めませんでした。',
    retry: '再試行', empty: '条件に一致するテンプレートはありません。', noVersions: '利用できる公開版はありません。', preview: 'テンプレートのプレビュー',
    scopes: { personal: '個人', workspace: 'ワークスペース', tenant: 'テナント' },
  },
} as const;

@Component({
  selector: 'app-aq-event-template-picker',
  styles: [`
    :host { display: grid; gap: .75rem; min-inline-size: 0; }
    .search { display: flex; align-items: end; gap: .6rem; flex-wrap: wrap; }
    .search label { flex: 1 1 12rem; }
    label, input, select { display: block; min-inline-size: 0; }
    input, select {
      box-sizing: border-box;
      inline-size: 100%;
      min-block-size: 2.75rem;
      font: inherit;
      color: inherit;
      background: var(--coglatas-color-bg-control);
      border: 1px solid var(--coglatas-color-border-strong);
      border-radius: .4rem;
      padding: .4rem .6rem;
    }
    button { justify-self: start; font: inherit; min-block-size: 2.75rem; padding: .4rem .9rem; }
    :focus-visible { outline: 2px solid var(--coglatas-color-focus); outline-offset: 3px; }
    p { margin-block: 0; overflow-wrap: anywhere; }
    [role=alert] {
      border-inline-start: 3px solid var(--coglatas-color-danger);
      background: var(--coglatas-color-danger-subtle);
      padding: .7rem;
    }
  `],
  template: `
    <label>{{ text().library }}
      <select [disabled]="disabled()" (change)="selectLibrary($any($event.target).value)">
        @for (scope of libraries(); track scope) {
          <option [value]="scope" [disabled]="!scopeIds()[scope]" [selected]="library() === scope">
            {{ scope === 'all' ? text().all : text().scopes[scope] }}
          </option>
        }
      </select>
    </label>
    <div class="search">
      <label>{{ text().search }}
        <input #queryInput type="search" maxlength="100" [disabled]="disabled()" [value]="query()"
          (keydown.enter)="$event.preventDefault(); search(queryInput.value)">
      </label>
      <button type="button" [disabled]="disabled()" (click)="search(queryInput.value)">{{ text().searchAction }}</button>
    </div>
    @if (templates(); as page) {
      <label>{{ text().template }}
        <select [disabled]="disabled()" [value]="selectedTemplate()?.id ?? ''"
          (change)="selectTemplate($any($event.target).value)">
          <option value="">{{ text().choose }}</option>
          @for (template of page.items; track template.id) {
            <option [value]="template.id">{{ template.title }} · {{ text().scopes[template.scope] }}</option>
          }
        </select>
      </label>
      @if (!page.items.length && !loading()) { <p>{{ text().empty }}</p> }
      @if (page.nextCursor; as cursor) {
        <button type="button" [disabled]="disabled() || loading()" (click)="loadTemplates(cursor)">{{ text().more }}</button>
      }
    }
    @if (versions(); as page) {
      @if (!page.items.length && !loading()) { <p>{{ text().noVersions }}</p> }
      <label>{{ text().version }}
        <select [disabled]="disabled()" [value]="selectedVersionId()" (change)="selectVersion($any($event.target).value)">
          <option value="">{{ text().chooseVersion }}</option>
          @for (version of page.items; track version.id) {
            <option [value]="version.id">{{ version.versionNo }} · {{ version.title }}</option>
          }
        </select>
      </label>
      @if (page.nextCursor; as cursor) {
        <button type="button" [disabled]="disabled() || loading()" (click)="loadVersions(cursor)">{{ text().moreVersions }}</button>
      }
    }
    @if (loading()) { <p role="status">{{ text().loading }}</p> }
    @if (failed()) {
      <p role="alert">{{ text().failed }}</p>
      <button type="button" [disabled]="disabled()" (click)="retry()">{{ text().retry }}</button>
    }
    @if (preview(); as item) {
      <details open>
        <summary>{{ text().preview }}</summary>
        <p>{{ item.versionNo }} · {{ item.title }}</p>
        <ol>@for (field of item.fields; track field.fieldKey) { <li>{{ field.label }}</li> }</ol>
      </details>
    }
  `,
})
export class AqEventTemplatePicker {
  readonly workspaceId = input.required<string>();
  readonly disabled = input(false);
  readonly libraries = input<readonly Library[]>(allLibraries);
  readonly selection = output<AqEventTemplateChoice | null>();

  private readonly api = inject(AqApi);
  private readonly destroy = inject(DestroyRef);
  private readonly i18n = inject(I18nService);
  private readonly auth = inject(AuthSessionFacade);
  protected readonly library = signal<Library>('all');
  protected readonly scopeIds = computed(() => {
    const tenant = this.auth.currentTenant();
    return {
      all: this.workspaceId(),
      workspace: this.workspaceId(),
      personal: this.auth.currentUser()?.userId,
      tenant: tenant?.isAvailable && !tenant.isPlatformScope ? tenant.tenantId : undefined,
    };
  });
  protected readonly text = computed(() => labels[this.i18n.locale()]);
  protected readonly templates = signal<Page<Template> | null>(null);
  protected readonly versions = signal<Page<Version> | null>(null);
  protected readonly selectedTemplate = signal<Template | null>(null);
  protected readonly selectedVersionId = signal('');
  protected readonly preview = signal<Preview | null>(null);
  protected readonly loading = signal(false);
  protected readonly failed = signal(false);
  protected readonly query = signal('');
  private generation = 0;
  private retryRead: () => void = () => this.loadTemplates();

  constructor() {
    const realtime = inject(RealtimeFacade);
    const owner = createLocalOpaqueId('aq-event-template-picker');
    let reloadAfterReauthorization = false;
    this.destroy.onDestroy(realtime.registerProtectedStateClearer(owner, reason => {
      reloadAfterReauthorization = reason === 'authorization';
      this.generation++;
      this.query.set('');
      this.loading.set(false);
      this.failed.set(false);
      this.templates.set(null);
      this.resetVersions();
      this.retryRead = () => this.loadTemplates();
    }));
    this.destroy.onDestroy(realtime.registerCatchUp(owner, () => {
      if (!reloadAfterReauthorization) return;
      reloadAfterReauthorization = false;
      if (!this.templates() && !this.loading() && !this.failed()) this.loadTemplates();
    }));
    effect(() => {
      this.scopeIds();
      const libraries = this.libraries();
      untracked(() => {
        if (!libraries.includes(this.library()) && libraries.length) this.library.set(libraries[0]);
        this.loadTemplates();
      });
    });
  }

  protected selectLibrary(library: Library): void {
    if (!this.libraries().includes(library) || !this.scopeIds()[library]) return;
    this.library.set(library);
    this.loadTemplates();
  }

  protected search(query: string): void {
    this.query.set(query.trim());
    this.loadTemplates();
  }

  protected loadTemplates(cursor?: string): void {
    this.retryRead = () => this.loadTemplates(cursor);
    if (!cursor) {
      this.templates.set(null);
      this.resetVersions();
    }
    const scopeType = this.library();
    const scopeId = this.scopeIds()[scopeType];
    if (!scopeId || !this.libraries().includes(scopeType)) return;
    const query = this.query();
    this.read(this.api.read<Page<Template>>('survey-templates', {
      scopeType, scopeId,
      ...(query ? { search: query } : {}), ...(cursor ? { cursor } : {}),
    }), page => this.templates.set(append(page, cursor, this.templates())));
  }

  protected selectTemplate(id: string): void {
    this.generation++;
    this.loading.set(false);
    this.failed.set(false);
    this.resetVersions();
    const template = this.templates()?.items.find(item => item.id === id);
    if (!template) return;
    this.selectedTemplate.set(template);
    this.loadVersions();
  }

  protected loadVersions(cursor?: string): void {
    const template = this.selectedTemplate();
    if (!template) return;
    this.retryRead = () => this.loadVersions(cursor);
    this.read(this.api.read<Page<Version>>('survey-templates/' + aqSegment(template.id) + '/versions',
      cursor ? { cursor } : {}), page => this.versions.set(append(page, cursor, this.versions())));
  }

  protected selectVersion(id: string): void {
    this.generation++;
    this.loading.set(false);
    this.failed.set(false);
    this.clearPreview();
    const template = this.selectedTemplate();
    if (!template || !this.versions()?.items.some(item => item.id === id)) return;
    this.selectedVersionId.set(id);
    this.retryRead = () => this.selectVersion(id);
    this.read(this.api.read<Preview>('survey-templates/' + aqSegment(template.id) + '/versions/' + aqSegment(id)), preview => {
      if (preview?.id !== id || !Array.isArray(preview.fields)) {
        this.failed.set(true);
        return;
      }
      this.preview.set(preview);
      this.selection.emit({ templateId: template.id, templateVersionId: id });
    });
  }

  protected retry(): void {
    this.retryRead();
  }

  private read<T>(operation: Observable<T>, receive: (item: T) => void): void {
    const generation = ++this.generation;
    this.loading.set(true);
    this.failed.set(false);
    operation.pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: result => {
        if (generation !== this.generation) return;
        this.loading.set(false);
        receive(result);
      },
      error: () => {
        if (generation !== this.generation) return;
        this.loading.set(false);
        this.failed.set(true);
      },
    });
  }

  private resetVersions(): void {
    this.selectedTemplate.set(null);
    this.versions.set(null);
    this.clearPreview();
  }

  private clearPreview(): void {
    this.selectedVersionId.set('');
    this.preview.set(null);
    this.selection.emit(null);
  }
}

function append<T extends { id: string }>(page: Page<T>, cursor?: string, previous?: Page<T> | null): Page<T> {
  const rows = new Map((cursor ? previous?.items ?? [] : []).map(item => [item.id, item]));
  for (const item of page.items) rows.set(item.id, item);
  return { items: Array.from(rows.values()), nextCursor: page.nextCursor === cursor ? undefined : page.nextCursor };
}
