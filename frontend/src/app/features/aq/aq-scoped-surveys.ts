import { DOCUMENT } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, effect, inject, linkedSignal, signal, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed, toObservable, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { catchError, map, of, startWith, switchMap, type Observable } from 'rxjs';
import { normalizeApiError } from '../../core/api/api-error.adapter';
import { AuthSessionFacade } from '../../core/auth/auth-session.facade';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { AqApi, aqSegment } from './aq-api';
import { confirmAqDraftDiscard } from './aq-draft-exit.guard';
import { AqFormHistory } from './aq-form-history';
import { AqWorkspaceDraftEditor } from './aq-workspace-draft-editor';

type OwnerType = 'project' | 'group';
interface Owner { id: string; name: string }
interface OwnersPage { items: Owner[]; totalCount: number }
interface ProjectsPage { items: { id: string; title: string }[]; totalCount: number }
interface FormRow {
  id: string;
  title: string;
  state: 'draft' | 'published' | 'archived';
  versionNo: number;
  description?: string;
  canReadHistory?: boolean;
  lifecycleRevision?: string;
}
interface CataloguePage { items: FormRow[]; nextCursor?: string }
type ReadResult<T> = { key: string; state: 'loading' | 'error' | 'unavailable' }
  | { key: string; state: 'ready'; data: T };
type CatalogueResult = ReadResult<CataloguePage> | { key: string; state: 'refreshing'; data: CataloguePage };

const pageSize = 25;
const scopeIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const copy = {
  en: {
    home: 'Forms Home', heading: 'Project and Group surveys', project: 'Project', group: 'Group',
    projectHeading: 'Project surveys', groupHeading: 'Group surveys',
    ownerType: 'Survey owner type', owner: 'Survey owner', choose: 'Select an owner',
    noOwners: 'No owners are available on this page.', loading: 'Loading…', error: 'Could not load surveys.',
    ownersError: 'Could not load survey owners.', unavailable: 'Survey management is unavailable for this owner.',
    retry: 'Retry', previous: 'Previous', next: 'Next', newForm: 'Create draft survey',
    title: 'Title', description: 'Description', createError: 'Could not create the survey. Check the catalogue before trying again.',
    empty: 'This owner has no surveys in this view.', edit: 'Open editor',
    openState: 'Catalogue status', active: 'Active', archived: 'Archived', draft: 'Draft', published: 'Published',
    archive: 'Archive survey', restore: 'Restore survey', cancel: 'Cancel',
    archivePrompt: 'Archive this survey? Linked campaigns will close, and saved responses and history will be retained.',
    restorePrompt: 'Restore this survey? Linked campaigns will stay closed.',
    archiveDone: 'Survey archived.', restoreDone: 'Survey restored.',
    lifecycleFailed: 'Could not change the survey status. Review the refreshed catalogue and try again.',
  },
  ja: {
    home: 'フォームホーム', heading: 'プロジェクト・グループのアンケート', project: 'プロジェクト', group: 'グループ',
    projectHeading: 'プロジェクトのアンケート', groupHeading: 'グループのアンケート',
    ownerType: 'アンケートの所有範囲', owner: 'アンケートの所有者', choose: '所有者を選択',
    noOwners: 'このページに利用できる所有者がありません。', loading: '読み込み中…', error: 'アンケートを読み込めませんでした。',
    ownersError: 'アンケートの所有者を読み込めませんでした。', unavailable: 'この所有者のアンケートを管理できません。',
    retry: '再試行', previous: '前へ', next: '次へ', newForm: 'アンケートの下書きを作成',
    title: 'タイトル', description: '説明', createError: 'アンケートを作成できませんでした。再試行する前に一覧を確認してください。',
    empty: 'この表示に該当するアンケートはありません。', edit: 'エディターを開く',
    openState: '表示するステータス', active: '有効', archived: 'アーカイブ済み', draft: '下書き', published: '公開済み',
    archive: 'アンケートをアーカイブ', restore: 'アンケートを復元', cancel: 'キャンセル',
    archivePrompt: 'このアンケートをアーカイブしますか？関連キャンペーンは停止し、保存済みの回答と履歴は保持されます。',
    restorePrompt: 'このアンケートを復元しますか？関連キャンペーンは停止したままです。',
    archiveDone: 'アンケートをアーカイブしました。', restoreDone: 'アンケートを復元しました。',
    lifecycleFailed: 'アンケートの状態を変更できませんでした。一覧を確認してから再試行してください。',
  },
} as const;

@Component({
  selector: 'app-aq-scoped-surveys',
  imports: [RouterLink, AqWorkspaceDraftEditor, AqFormHistory],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './aq-page.css',
  styles: `dialog.aq-panel { margin: auto; max-inline-size: min(32rem, calc(100% - 2rem)); color: inherit; }`,
  template: `
    <main class="aq-page" [attr.lang]="i18n.localeTag()">
      @let text = labels();
      <a routerLink="/aq/forms">{{ text.home }}</a>
      <h1 #heading tabindex="-1">
        {{ contextOwner()?.type === 'project' ? text.projectHeading : contextOwner()?.type === 'group' ? text.groupHeading : text.heading }}
      </h1>
      <dialog #lifecycleDialog class="aq-panel" aria-labelledby="aq-scoped-lifecycle-title" aria-describedby="aq-scoped-lifecycle-prompt"
        (cancel)="pending() ? $event.preventDefault() : undefined">
        @if (reviewedForm(); as selected) {
          @let restoring = selected.state === 'archived';
          @let action = restoring ? text.restore : text.archive;
          <h2 id="aq-scoped-lifecycle-title">{{ action }} · {{ selected.title }}</h2>
          <p id="aq-scoped-lifecycle-prompt">{{ restoring ? text.restorePrompt : text.archivePrompt }}</p>
          <div class="aq-actions">
            <button type="button" autofocus [disabled]="pending()" (click)="lifecycleDialog.close()">{{ text.cancel }}</button>
            <button type="button" class="aq-primary" [disabled]="pending() || !canConfirmLifecycle()"
              (click)="changeLifecycle()">{{ action }}</button>
          </div>
        }
      </dialog>
      @if (opened(); as form) {
        <app-aq-workspace-draft-editor #editorHost tabindex="-1" [formId]="form.id" [title]="form.title"
          [presenceWorkspaceId]="scope()?.workspaceId" [formVersionNo]="form.versionNo"
          [description]="form.description ?? null" (closed)="closeEditor()" />
      } @else {
        @if (!hasContext()) {
          <label>{{ text.ownerType }}
            <select [value]="ownerType()" [disabled]="pending()" (change)="changeOwnerType($event)">
              <option value="project">{{ text.project }}</option>
              <option value="group">{{ text.group }}</option>
            </select>
          </label>
          @let owners = ownerList();
          @if (owners?.state === 'ready') {
            @if (owners.data.items.length) {
              <label>{{ text.owner }}
                <select [value]="ownerId()" [disabled]="pending()" (change)="changeOwner($event)" data-testid="aq-scoped-survey-owner">
                  <option value="">{{ text.choose }}</option>
                  @for (owner of owners.data.items; track owner.id) {
                    <option [value]="owner.id">{{ owner.name }}</option>
                  }
                </select>
              </label>
            } @else {
              <p>{{ text.noOwners }}</p>
            }
            @if (ownerType() === 'project') {
              <div class="aq-actions">
                <button type="button" [disabled]="ownerPage() <= 1 || pending()" (click)="ownerPage.set(ownerPage() - 1)">
                  {{ text.previous }}
                </button>
                <button type="button" [disabled]="ownerPage() * pageSize >= owners.data.totalCount || pending()"
                  (click)="ownerPage.set(ownerPage() + 1)">{{ text.next }}</button>
              </div>
            }
          } @else if (owners?.state === 'error' || owners?.state === 'unavailable') {
            <p role="alert">{{ text.ownersError }}</p>
            <button type="button" (click)="ownersRevision.update(increment)">{{ text.retry }}</button>
          } @else if (scope()) {
            <p role="status">{{ text.loading }}</p>
          }
        } @else if (!contextOwner()) {
          <p role="alert">{{ text.unavailable }}</p>
        }
        @if (ownerId()) {
          @if (lifecycleStatus(); as message) {
            @if (message === 'lifecycleFailed') {
              <p role="alert">{{ text[message] }}</p>
            } @else {
              <p role="status">{{ text[message] }}</p>
            }
          }
          <label>{{ text.openState }}
            <select [value]="archive() ? 'archived' : 'active'" [disabled]="pending()" (change)="changeArchive($event)">
              <option value="active">{{ text.active }}</option>
              <option value="archived">{{ text.archived }}</option>
            </select>
          </label>
          @let forms = catalogue();
          @if (forms?.state === 'ready' || forms?.state === 'refreshing') {
            @if (!archive()) {
              <form class="aq-management-section" (submit)="create($event)" data-testid="aq-scoped-survey-create">
                <label>{{ text.title }} <input required maxlength="200" [value]="title()" [disabled]="pending()"
                  (input)="title.set(inputValue($event))" /></label>
                <label>{{ text.description }} <textarea maxlength="4000" [value]="description()" [disabled]="pending()"
                  (input)="description.set(inputValue($event))"></textarea></label>
                <button type="submit" class="aq-primary" [disabled]="pending() || forms.state !== 'ready' || !title().trim()">
                  {{ text.newForm }}
                </button>
              </form>
              @if (createFailed()) { <p role="alert">{{ text.createError }}</p> }
            }
            @if (forms.data.items.length) {
              <ul class="aq-list">
                @for (form of forms.data.items; track form.id) {
                  <li>
                    <h2>{{ form.title }}</h2>
                    @if (form.description) { <p>{{ form.description }}</p> }
                    <p>{{ text[form.state] }}</p>
                    <div class="aq-actions">
                      @if (!archive()) {
                        <button type="button" [attr.aria-label]="text.edit + ' · ' + form.title"
                          [disabled]="pending() || forms.state !== 'ready'" (click)="openEditor(form)">{{ text.edit }}</button>
                      }
                      @if (form.lifecycleRevision) {
                        @let action = archive() ? text.restore : text.archive;
                        <button type="button" aria-haspopup="dialog" [attr.aria-label]="action + ' · ' + form.title"
                          [disabled]="pending()" (click)="reviewLifecycle(form)">{{ action }}</button>
                      }
                    </div>
                    @if (form.canReadHistory && forms.state === 'ready') {
                      <app-aq-form-history [formId]="form.id" [title]="form.title" />
                    }
                  </li>
                }
              </ul>
            } @else { <p>{{ text.empty }}</p> }
            <div class="aq-actions">
              <button type="button" [disabled]="!cursor() || pending() || forms.state !== 'ready'"
                (click)="goBack()">{{ text.previous }}</button>
              <button type="button" [disabled]="!forms.data.nextCursor || pending() || forms.state !== 'ready'"
                (click)="goForward(forms.data.nextCursor)">{{ text.next }}</button>
            </div>
          } @else if (forms?.state === 'error' || forms?.state === 'unavailable') {
            <p role="alert">{{ forms.state === 'unavailable' ? text.unavailable : text.error }}</p>
            <button type="button" (click)="catalogueRevision.update(increment)">{{ text.retry }}</button>
          } @else { <p role="status">{{ text.loading }}</p> }
        }
      }
    </main>
  `,
})
export class AqScopedSurveys {
  protected readonly i18n = inject(I18nService);
  private readonly api = inject(AqApi);
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthSessionFacade);
  private readonly realtime = inject(RealtimeFacade);
  private readonly document = inject(DOCUMENT);
  private readonly destroy = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly params = toSignal(inject(ActivatedRoute).paramMap);
  private readonly editor = viewChild(AqWorkspaceDraftEditor);
  private readonly editorHost = viewChild('editorHost', { read: ElementRef<HTMLElement> });
  private readonly heading = viewChild.required<ElementRef<HTMLElement>>('heading');
  private readonly lifecycleDialog = viewChild<ElementRef<HTMLDialogElement>>('lifecycleDialog');
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  protected readonly pageSize = pageSize;
  protected readonly increment = (value: number) => value + 1;
  protected readonly ownersRevision = signal(0);
  protected readonly catalogueRevision = signal(0);
  protected readonly scope = computed(() => {
    const session = this.auth.session();
    const tenant = session.currentTenant;
    const workspaceId = this.params()?.get('workspaceId');
    if (!workspaceId || !session.isAuthenticated || !session.currentUser ||
        !tenant?.isAvailable || tenant.isPlatformScope) return null;
    return {
      workspaceId,
      key: JSON.stringify([tenant.tenantId, session.currentUser.userId, workspaceId, this.realtime.authorizationRevision()]),
    };
  }, { equal: (previous, next) => previous?.key === next?.key });
  protected readonly hasContext = computed(() => this.params()?.has('ownerType') ?? false);
  protected readonly contextOwner = computed<{ type: OwnerType; id: string } | null>(() => {
    const type = this.params()?.get('ownerType');
    const id = this.params()?.get('ownerId');
    return (type === 'group' || type === 'project') && id && scopeIdPattern.test(id) ? { type, id } : null;
  });
  protected readonly ownerType = linkedSignal<OwnerType>(() => { this.scope(); return this.contextOwner()?.type ?? 'project'; });
  protected readonly ownerPage = linkedSignal(() => { this.scope(); this.ownerType(); return 1; });
  private readonly ownersQuery = computed(() => {
    const scope = this.scope();
    if (!scope || this.hasContext()) return null;
    const type = this.ownerType();
    const page = this.ownerPage();
    return { ...scope, type, page, key: JSON.stringify([scope.key, type, page, this.ownersRevision()]) };
  });
  protected readonly ownerId = linkedSignal(() => { this.ownersQuery(); return this.contextOwner()?.id ?? ''; });
  protected readonly archive = linkedSignal(() => { this.ownerId(); return false; });
  private readonly ownerKey = computed(() => JSON.stringify([
    this.scope()?.key, this.ownersQuery()?.key, this.ownerType(), this.ownerId(), this.archive(),
  ]));
  private readonly visitedCursors = linkedSignal<string[]>(() => { this.ownerKey(); return []; });
  protected readonly cursor = computed(() => this.visitedCursors().at(-1));
  protected readonly title = linkedSignal(() => { this.ownerKey(); return ''; });
  protected readonly description = linkedSignal(() => { this.ownerKey(); return ''; });
  protected readonly createFailed = linkedSignal(() => { this.ownerKey(); return false; });
  protected readonly pending = linkedSignal(() => { this.ownerKey(); return false; });
  protected readonly opened = linkedSignal<FormRow | null>(() => { this.ownerKey(); return null; });
  protected readonly reviewedForm = linkedSignal<FormRow | null>(() => { this.ownerKey(); return null; });
  protected readonly lifecycleStatus = linkedSignal<'archiveDone' | 'restoreDone' | 'lifecycleFailed' | null>(
    () => { this.ownerKey(); return null; },
  );
  private readonly catalogueQuery = computed(() => {
    const scope = this.scope();
    const ownerId = this.ownerId();
    if (!scope || !ownerId) return null;
    return {
      path: 'workspaces/' + aqSegment(scope.workspaceId) + '/scoped-survey-forms',
      key: JSON.stringify([this.ownerKey(), this.cursor()]),
      params: {
        ownerType: this.ownerType(), ownerId, state: this.archive() ? 'archived' : 'active',
        ...(this.cursor() ? { cursor: this.cursor()! } : {}),
      },
    };
  });
  private readonly ownersResult = toSignal(toObservable(this.ownersQuery).pipe(switchMap(query => {
    if (!query) return of(null);
    const request = query.type === 'project'
      ? this.http.get<ProjectsPage>('/api/projects', { params: { workspaceId: query.workspaceId, page: query.page, pageSize } })
        .pipe(map(page => ({ totalCount: page.totalCount, items: page.items.map(project => ({
          id: project.id, name: project.title,
        })) })))
      : this.http.get<Owner[]>('/api/workspaces/' + aqSegment(query.workspaceId) + '/groups')
        .pipe(map(items => ({ items, totalCount: items.length })));
    return readResult(query.key, request);
  })));
  protected readonly ownerList = computed(() => matchingResult(this.ownersQuery()?.key, this.ownersResult()));
  private readonly catalogueRefreshes = toObservable(this.catalogueRevision);
  private readonly catalogueResult = toSignal(toObservable(this.catalogueQuery).pipe(switchMap(query => {
    if (!query) return of(null);
    let previous: CatalogueResult | null = null;
    return this.catalogueRefreshes.pipe(
      switchMap(() => readResult(query.key, this.api.read<CataloguePage>(query.path, query.params))),
      map(result => previous = result.state === 'loading' && (previous?.state === 'ready' || previous?.state === 'refreshing')
          ? { key: result.key, state: 'refreshing', data: previous.data }
          : result),
    );
  })));
  protected readonly catalogue = computed(() => {
    const result = this.catalogueResult();
    return result && result.key === this.catalogueQuery()?.key ? result : null;
  });
  protected readonly canConfirmLifecycle = computed(() => {
    const form = this.reviewedForm();
    const catalogue = this.catalogue();
    return Boolean(form && catalogue?.state === 'ready' && catalogue.data.items.some(row =>
      row.id === form.id && row.lifecycleRevision === form.lifecycleRevision));
  });

  constructor() {
    effect(onCleanup => {
      const scope = this.scope();
      if (!scope) return;
      onCleanup(untracked(() => this.realtime.registerSubscription('aq-scoped-survey-catalogue', {
        subscriptionType: 'workspace', resourceId: scope.workspaceId,
      }, () => this.catalogueRevision.update(this.increment))));
    });
    effect(() => {
      const state = this.catalogue()?.state;
      if (state === 'unavailable') this.opened.set(null);
      if (state !== 'unavailable' && this.reviewedForm() &&
        (this.pending() || state === 'refreshing' || this.canConfirmLifecycle())) return;
      this.lifecycleDialog()?.nativeElement.close();
      this.reviewedForm.set(null);
    });
    this.realtime.durableEvents$.pipe(takeUntilDestroyed(this.destroy)).subscribe(event => {
      if (event.eventType === 'Forms.SurveyCatalogueInvalidated.v1' && event.aggregateType === 'Workspace' &&
          event.aggregateId === this.scope()?.workspaceId) this.catalogueRevision.update(this.increment);
    });
  }

  hasUnsavedChanges(): boolean {
    return this.pending() || Boolean(this.editor()?.hasUnsavedChanges());
  }

  protected inputValue(event: Event): string {
    return (event.target as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).value;
  }

  protected changeOwnerType(event: Event): void {
    const type = this.inputValue(event);
    if (type === 'project' || type === 'group') this.ownerType.set(type);
  }

  protected changeOwner(event: Event): void {
    this.ownerId.set(this.inputValue(event));
  }

  protected changeArchive(event: Event): void {
    this.archive.set(this.inputValue(event) === 'archived');
  }

  protected openEditor(form: FormRow): void {
    this.opened.set(form);
    afterNextRender(() => this.editorHost()?.nativeElement.focus(), { injector: this.injector });
  }

  protected closeEditor(): void {
    if (this.hasUnsavedChanges() && !confirmAqDraftDiscard(this.document, this.i18n.locale())) return;
    this.opened.set(null);
    this.catalogueRevision.update(this.increment);
    afterNextRender(() => this.heading().nativeElement.focus(), { injector: this.injector });
  }

  protected goBack(): void {
    this.visitedCursors.update(cursors => cursors.slice(0, -1));
  }

  protected goForward(cursor?: string): void {
    if (cursor) this.visitedCursors.update(cursors => [...cursors, cursor]);
  }

  protected reviewLifecycle(form: FormRow): void {
    if (!form.lifecycleRevision || this.pending()) return;
    const key = this.ownerKey();
    this.lifecycleStatus.set(null);
    this.reviewedForm.set(form);
    afterNextRender(() => {
      if (this.ownerKey() === key && this.reviewedForm() === form) this.lifecycleDialog()?.nativeElement.showModal();
    }, { injector: this.injector });
  }

  protected changeLifecycle(): void {
    const scope = this.scope();
    const form = this.reviewedForm();
    if (!scope || !form?.lifecycleRevision || this.pending() || !this.canConfirmLifecycle()) return;
    const key = this.ownerKey();
    const restoring = form.state === 'archived';
    const path = 'workspaces/' + aqSegment(scope.workspaceId) + '/scoped-survey-forms/' + aqSegment(form.id) + '/lifecycle';
    this.pending.set(true);
    this.api.command<boolean>('PATCH', path, {
      state: restoring ? 'active' : 'archived', expectedRevision: form.lifecycleRevision,
    }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: () => this.finishLifecycle(key, restoring ? 'restoreDone' : 'archiveDone'),
      error: () => this.finishLifecycle(key, 'lifecycleFailed'),
    });
  }

  private finishLifecycle(key: string, message: 'archiveDone' | 'restoreDone' | 'lifecycleFailed'): void {
    if (this.ownerKey() !== key) return;
    this.pending.set(false);
    this.lifecycleStatus.set(message);
    this.lifecycleDialog()?.nativeElement.close();
    this.visitedCursors.set([]);
    this.catalogueRevision.update(this.increment);
    this.heading().nativeElement.focus();
  }

  protected create(event: Event): void {
    event.preventDefault();
    const title = this.title().trim();
    const description = this.description().trim();
    if (this.pending() || !title || this.archive() || this.catalogue()?.state !== 'ready') return;
    const key = this.ownerKey();
    this.pending.set(true);
    this.createFailed.set(false);
    this.api.command<{ id: string; versionNo: number }>('POST', 'forms', {
      owner: { scopeType: this.ownerType(), scopeId: this.ownerId() },
      purpose: 'survey', title, description: description || undefined,
    }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: created => {
        if (this.ownerKey() !== key) return;
        this.pending.set(false);
        this.title.set('');
        this.description.set('');
        this.visitedCursors.set([]);
        this.openEditor({ ...created, title, description, state: 'draft' });
      },
      error: () => {
        if (this.ownerKey() !== key) return;
        this.pending.set(false);
        this.createFailed.set(true);
        this.catalogueRevision.update(this.increment);
      },
    });
  }
}

function readResult<T>(key: string, request: Observable<T>): Observable<ReadResult<T>> {
  return request.pipe(
    map(data => ({ key, state: 'ready', data }) as const),
    catchError((error: unknown) => of<ReadResult<T>>({
      key, state: [401, 403, 404].includes(normalizeApiError(error).httpStatus) ? 'unavailable' : 'error',
    })),
    startWith<ReadResult<T>>({ key, state: 'loading' }),
  );
}

function matchingResult<T>(key: string | undefined, result: ReadResult<T> | null | undefined): ReadResult<T> | null {
  return result && result.key === key ? result : null;
}
