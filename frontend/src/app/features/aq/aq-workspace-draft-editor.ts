import { NgTemplateOutlet } from '@angular/common';
import { CdkDrag, CdkDragDrop, CdkDropList } from '@angular/cdk/drag-drop';
import { Component, DestroyRef, Injector, OnInit, TemplateRef, WritableSignal, afterNextRender, computed, effect, inject, input, linkedSignal, output, signal, untracked, viewChild, viewChildren } from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { filter, firstValueFrom } from 'rxjs';
import { normalizeApiError } from '../../core/api/api-error.adapter';
import { I18nService, type AppLocale } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { createLocalOpaqueId } from '../../core/security/client-id';
import { AqBranchReviewHistory } from './aq-branch-review-history';
import { AqCommonQuestionRow } from './aq-common-question-row';
import { aqDraftEditorLabels } from './aq-draft-editor-copy';
import { AqDraftInspector } from './aq-draft-inspector';
import { AqDraftToolbar } from './aq-draft-toolbar';
import { AqDraftQuestionCard, type AqDraftMove } from './aq-draft-question-card';
import { AqDraftSectionCard } from './aq-draft-section-card';
import { AqDesignPreview } from './aq-design-preview';
import { AqDesignImagePicker } from './aq-design-image-picker';
import type { AqDraftHeader } from './aq-draft-header';
import { AqDraftHeaderPreview } from './aq-draft-header-preview';
import { updateLabelTranslation, updateQuestionLabelTranslation } from './aq-label-translations';
import { AqApi, Page, SurveyField, SurveySection, aqSegment } from './aq-api';
import { duplicateSurveyQuestion } from './aq-question-duplication';
import { branchReferencedQuestionKeys } from './aq-question-removal';
import { AqQuestionSettingChange, applyQuestionSetting, validQuestionSettings } from './aq-question-settings';
import { reordered, restoreReorderFocus } from './aq-reorder';
import { surveyPages } from './aq-survey-pages';
import { aqThemeContrastFailures, resolveAqDraftTheme, type AqBuiltInTheme, type AqCustomTheme,
  type AqDraftAppearance } from './aq-survey-theme';
import { AqDraftBranchRule, AqWorkspaceBranchPreview } from './aq-workspace-branch-preview';
import { AqWorkspaceDraftPresence } from './aq-workspace-draft-presence';
import { AqWorkspaceDraftOutline } from './aq-workspace-draft-outline';

interface DraftQuestion { field: SurveyField; versionNo: number }
interface QuestionDraft {
  revision: number;
  questions: DraftQuestion[];
  archiveEnabled?: boolean;
  sections?: SurveySection[];
  branch?: { rules: AqDraftBranchRule[] };
  publicThemePreset?: AqBuiltInTheme;
  customTheme?: AqCustomTheme;
  inheritedTheme?: AqCustomTheme;
  header?: AqDraftHeader;
}
interface DraftContent { fields: SurveyField[]; sections: SurveySection[]; appearance?: AqDraftAppearance; header?: AqDraftHeader }
const inheritedAppearance: AqDraftAppearance = { publicThemePreset: null };

function draftAppearance(draft: QuestionDraft): AqDraftAppearance {
  return draft.customTheme ? { publicThemePreset: 'custom', customTheme: draft.customTheme }
    : { publicThemePreset: draft.publicThemePreset ?? null };
}
export interface AqDraftRecovery {
  readonly formId: string;
  readonly formVersionNo: number | undefined;
  revision: number;
  content: DraftContent;
  savedContent: DraftContent;
  savedQuestions: DraftQuestion[];
  undo: DraftContent[];
  redo: DraftContent[];
}
type CanvasRow =
  | { kind: 'section'; key: string; index: number; section: SurveySection }
  | { kind: 'question'; key: string; index: number; field: SurveyField };
interface ConflictChange { key: string; position: number; saved: SurveyField | null; proposed?: SurveyField }
interface SurveyVersion { id: string; versionNo: number }
type DraftView = 'questions' | 'design' | 'preview' | 'branching' | 'settings' | 'publication' | 'responses' | 'analytics';
type DraftStatus = 'loading' | 'ready' | 'saving' | 'publishing' | 'archiving' | 'failed' | 'conflict' | 'unavailable';
const DRAFT_AUTOSAVE_DELAY_MS = 650;
const QUESTION_HISTORY_LIMIT = 50;
const QUESTION_LIMIT = 200;
type ChoiceOptions = NonNullable<SurveyField['options']>;

@Component({
  selector: 'app-aq-workspace-draft-editor',
  host: { '(window:beforeunload)': 'warnBeforeUnload($event)' },
  imports: [NgTemplateOutlet, AqBranchReviewHistory, AqCommonQuestionRow, AqDesignPreview, AqDesignImagePicker, AqDraftHeaderPreview, AqWorkspaceBranchPreview, AqWorkspaceDraftOutline, AqDraftQuestionCard, AqDraftSectionCard, AqDraftInspector, AqDraftToolbar, AqWorkspaceDraftPresence, CdkDrag, CdkDropList],
  styleUrls: ['./aq-page.css', './aq-workspace-draft-editor.css', './aq-editor-layout.css'],
  templateUrl: './aq-workspace-draft-editor.html',
})
export class AqWorkspaceDraftEditor implements OnInit {
  readonly formId = input.required<string>();
  readonly workspaceId = input<string>();
  readonly presenceWorkspaceId = input<string>();
  readonly title = input.required<string>();
  readonly description = input<string | null>(null);
  readonly formVersionNo = input<number>();
  readonly settings = input<TemplateRef<unknown>>();
  readonly metadataPending = input(false);
  readonly publication = input<TemplateRef<unknown>>();
  readonly responses = input<TemplateRef<unknown>>();
  readonly analytics = input<TemplateRef<unknown>>();
  readonly routeView = input<DraftView>('questions');
  readonly viewChanged = output<DraftView>();
  readonly recovery = input<AqDraftRecovery>();
  readonly recoveryConsumed = output();
  readonly canPublishFirstVersion = input(false);
  readonly canPublishNextVersion = input(false);
  readonly closed = output();
  readonly published = output<number>();
  protected readonly i18n = inject(I18nService);
  protected readonly copy = computed(() => aqDraftEditorLabels[this.i18n.locale()]);
  private readonly api = inject(AqApi);
  private readonly realtime = inject(RealtimeFacade);
  private readonly destroy = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly path = computed(() => 'forms/' + aqSegment(this.formId()));
  protected readonly status = signal<DraftStatus>('loading');
  protected readonly busy = computed(() => ['loading', 'saving', 'publishing', 'archiving'].includes(this.status()));
  protected readonly editingBlocked = computed(() => ['loading', 'publishing', 'archiving', 'conflict', 'unavailable'].includes(this.status()));
  private draftOperation = 0;
  private draftInvalidation = 0;
  private draftRefresh: { path: string; done: Promise<void> } | undefined;
  private autosaveTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly draftContent = signal<DraftContent>({ fields: [], sections: [] });
  protected readonly header = computed(() => this.draftContent().header);
  protected readonly fields = computed(() => this.draftContent().fields);
  protected readonly canvasRows = computed(() => {
    const { fields, sections } = this.draftContent();
    const firstQuestion = new Map<string, number>();
    fields.forEach((field, index) => {
      const key = field.constraints?.section?.sectionKey;
      if (key && !firstQuestion.has(key)) firstQuestion.set(key, index);
    });
    const sectionRows = new Map<number, CanvasRow[]>();
    let position = fields.length;
    for (let index = sections.length - 1; index >= 0; index--) {
      const section = sections[index];
      position = firstQuestion.get(section.sectionKey) ?? position;
      const atPosition = sectionRows.get(position) ?? [];
      atPosition.unshift({ kind: 'section', key: 'section:' + section.sectionKey, index, section });
      sectionRows.set(position, atPosition);
    }
    const rows = fields.flatMap<CanvasRow>((field, index) => [
      ...(sectionRows.get(index) ?? []),
      { kind: 'question', key: 'question:' + field.fieldKey, index, field },
    ]);
    rows.push(...(sectionRows.get(fields.length) ?? []));
    return rows;
  });
  protected readonly canSortQuestion = (index: number, item: CdkDrag<string>): boolean =>
    this.canMoveQuestion(this.fields().findIndex(field => field.fieldKey === item.data), index);
  protected readonly toolbar = viewChild(AqDraftToolbar);
  private readonly inspector = viewChild(AqDraftInspector);
  protected readonly propertiesOpen = signal(false);
  private readonly branchPreview = viewChild(AqWorkspaceBranchPreview);
  private readonly questionCards = viewChildren(AqDraftQuestionCard);
  private readonly sectionCards = viewChildren(AqDraftSectionCard);
  private readonly selection = signal<{ kind: 'question' | 'section'; key: string } | null>(null);
  protected readonly activeQuestion = computed(() => {
    const selected = this.selection();
    if (selected?.kind === 'section' && this.activeSection()) return undefined;
    const index = this.fields().findIndex(field => field.fieldKey === selected?.key);
    const position = index === -1 ? 0 : index;
    const field = this.fields()[position];
    return field ? { field, position: position + 1 } : undefined;
  });
  protected readonly activeSection = computed(() => {
    const selected = this.selection();
    return selected?.kind === 'section' ? this.sections().find(section => section.sectionKey === selected.key) : undefined;
  });
  protected readonly publicationPages = computed(() => surveyPages(this.fields()));
  protected readonly sections = computed(() => this.draftContent().sections);
  protected readonly inheritedTheme = signal<AqCustomTheme | null>(null);
  protected readonly appearance = computed(() => this.draftContent().appearance ?? inheritedAppearance);
  protected readonly customAppearanceInvalid = computed(() =>
    this.appearance().publicThemePreset === 'custom' && this.appearanceInvalid());
  protected readonly appearanceInvalid = computed(() => {
    const inherited = this.inheritedTheme();
    return inherited !== null && aqThemeContrastFailures(resolveAqDraftTheme(this.appearance(), inherited)).length > 0;
  });
  protected readonly undoStack = signal<DraftContent[]>([]);
  protected readonly redoStack = signal<DraftContent[]>([]);
  private hasSavedSections = false;
  private savedContent: DraftContent = { fields: [], sections: [] };
  private savedQuestions: DraftQuestion[] = [];
  protected readonly incompleteSections = computed(() => this.sections().some(section =>
    !section.label.trim() || !this.sectionUsed(section.sectionKey)));
  protected readonly questionLimitReached = computed(() => this.fields().length >= QUESTION_LIMIT);
  protected readonly questionType = signal<SurveyField['type']>('text');
  protected readonly translationLanguages = ['ja', 'en'] as const;
  protected readonly revision = signal<number | null>(null);
  private readonly archiveEnabled = signal(false);
  protected readonly archiveRevision = signal<number | null>(null);
  protected readonly canArchive = computed(() =>
    this.archiveEnabled() && (this.revision() ?? 0) > 0 && this.status() === 'ready' && !this.changed());
  protected readonly view = linkedSignal(() => this.routeView());
  protected readonly publicationOpened = signal(false);
  protected readonly publicationGeneration = signal(0);
  protected readonly activeView = computed(() => {
    const view = this.view();
    if (view === 'preview' && !this.fields().length || view === 'branching' && !this.revision() ||
        (view === 'publication' && !this.publication()) || (view === 'responses' && !this.responses()) ||
        (view === 'analytics' && !this.analytics()) || (view === 'design' && !this.inheritedTheme())) return 'questions';
    return view;
  });
  protected readonly activeSectionQuestionCount = computed(() => {
    const key = this.activeSection()?.sectionKey;
    return key ? this.fields().filter(field => field.constraints?.section?.sectionKey === key).length : 0;
  });
  protected readonly branchRules = signal<readonly AqDraftBranchRule[]>([]);
  protected readonly branchReferencedQuestions = computed(() => branchReferencedQuestionKeys(this.fields(), this.branchRules()));
  protected readonly versions = signal<Page<SurveyVersion>>({ items: [] });
  private readonly historyLoaded = signal(false);
  protected readonly readyToEdit = computed(() =>
    (this.revision() ?? 0) > 0 || (this.revision() === 0 && this.historyLoaded() && !this.versions().items.length));
  protected readonly changed = signal(false);
  protected readonly saved = signal(false);
  protected readonly invalid = computed(() => this.fields().some(field => !validQuestionSettings(field)));
  private readonly reviewedDraftRevision = signal<number | null>(null);
  protected readonly confirmingPublish = computed(() => this.reviewedDraftRevision() !== null);
  protected readonly reviewInvalidated = signal(false);
  protected readonly publishConflict = signal(false);
  protected readonly reviewLoading = signal(false);
  private readonly refreshBlocked = computed(() => this.busy() || this.reviewLoading());
  private readonly refreshBlocked$ = toObservable(this.refreshBlocked);
  protected readonly reviewFailed = signal(false);
  protected readonly conflictDraft = signal<QuestionDraft | null>(null);
  protected readonly conflictChanges = computed(() => {
    const draft = this.conflictDraft();
    if (!draft) return [];
    const proposal = new Map(this.fields().map((field, index) => [field.fieldKey, { field, index }]));
    const changes = draft.questions.flatMap<ConflictChange>(({ field }, index) => {
      const local = proposal.get(field.fieldKey);
      proposal.delete(field.fieldKey);
      return local && local.index === index && JSON.stringify(local.field) === JSON.stringify(field)
        ? [] : [{ key: field.fieldKey, position: index + 1, saved: field, proposed: local?.field }];
    });
    for (const { field, index } of proposal.values()) {
      changes.push({ key: field.fieldKey, position: index + 1, saved: null, proposed: field });
    }
    return changes;
  });
  protected readonly retryQuestion = computed(() => {
    const draft = this.conflictDraft();
    if (!draft || this.invalid() || this.appearanceChanged() || this.headerChanged()) return undefined;
    const proposal = this.singleQuestionChange(this.fields(), this.sections());
    const latest = draft.questions.find(({ field }) => field.fieldKey === proposal?.field.fieldKey);
    if (!proposal || !latest || !(latest.versionNo > 0)) return undefined;
    const { field } = proposal;
    const latestOptions = latest.field.options ?? [];
    const proposedOptions = field.options ?? [];
    if (latest.field.type !== field.type || latestOptions.length !== proposedOptions.length ||
        latestOptions.some((option, index) => option.optionKey !== proposedOptions[index].optionKey) ||
        JSON.stringify(latest.field.constraints?.section) !== JSON.stringify(field.constraints?.section)) {
      return undefined;
    }
    return { field, expectedVersionNo: latest.versionNo };
  });
  protected readonly branchReviewForms = computed(() => this.status() === 'unavailable' ? [] : [{ id: this.formId() }]);
  protected readonly publicationReason = signal('');
  protected readonly isNextPublication = computed(() => (this.formVersionNo() ?? 0) > 1);
  protected readonly canPublish = computed(() => (this.isNextPublication()
    ? this.canPublishNextVersion() : this.canPublishFirstVersion() && this.formVersionNo() === 1) &&
    (this.revision() ?? 0) > 0 && !this.changed() && this.archiveRevision() === null &&
    !this.branchRules().length && !this.branchPreview()?.hasUnsavedChanges() && !this.incompleteSections() &&
    this.status() !== 'conflict' && !this.invalid() && !this.appearanceInvalid() &&
    this.fields().length > 0 && this.fields().every(field => field.label.trim() &&
      !field.options?.some(option => !option.label.trim())));

  hasUnsavedChanges(): boolean {
    return this.changed() || this.status() === 'saving' || this.status() === 'publishing' || !!this.publicationReason().trim() || (this.branchPreview()?.hasUnsavedChanges() ?? false);
  }

  captureRecovery(): AqDraftRecovery | undefined {
    const revision = this.revision();
    if (revision === null || !this.changed()) return undefined;
    return {
      formId: this.formId(), formVersionNo: this.formVersionNo(), revision,
      content: this.draftContent(), savedContent: this.savedContent, savedQuestions: this.savedQuestions,
      undo: this.undoStack(), redo: this.redoStack(),
    };
  }

  private recoverDraft(draft: QuestionDraft): void {
    const recovery = this.recovery();
    if (!recovery) return;
    this.recoveryConsumed.emit();
    if (recovery.formId !== this.formId()) return;
    if (JSON.stringify(recovery.content) === JSON.stringify(this.savedContent)) {
      this.saved.set(true);
      return;
    }

    this.draftContent.set(recovery.content);
    this.changed.set(true);
    this.undoStack.set(recovery.undo);
    this.redoStack.set(recovery.redo);
    if (recovery.formVersionNo !== this.formVersionNo() || recovery.revision !== draft.revision ||
        JSON.stringify(recovery.savedContent) !== JSON.stringify(this.savedContent) || !this.readyToEdit()) {
      this.savedContent = recovery.savedContent;
      this.savedQuestions = recovery.savedQuestions;
      this.hasSavedSections = recovery.savedContent.sections.length > 0;
      this.conflictDraft.set(draft);
      this.status.set('conflict');
      return;
    }
    this.scheduleAutosave();
  }

  protected warnBeforeUnload(event: BeforeUnloadEvent): void {
    if (!this.hasUnsavedChanges()) return;
    event.preventDefault();
    event.returnValue = '';
  }

  ngOnInit(): void {
    this.destroy.onDestroy(() => this.cancelAutosave());
    const owner = createLocalOpaqueId('aq-workspace-draft');
    this.destroy.onDestroy(this.realtime.registerCatchUp(owner, () => this.refreshDraft()));
    effect(onCleanup => {
      const workspaceId = this.workspaceId();
      if (workspaceId) {
        onCleanup(untracked(() => this.realtime.registerSubscription(
          owner, { subscriptionType: 'workspace', resourceId: workspaceId }, () => this.invalidateDraft(),
        )));
      }
    }, { injector: this.injector });
    this.realtime.durableEvents$.pipe(
      filter(event => event.eventType === 'Forms.WorkspaceDraftInvalidated.v1' &&
        event.aggregateType === 'Form' && event.aggregateId === this.formId()),
      takeUntilDestroyed(this.destroy),
    ).subscribe(() => this.invalidateDraft());
    this.load();
  }

  private invalidateDraft(): void {
    ++this.draftInvalidation;
    void this.refreshDraft().catch(() => {
      // The existing reconnect catch-up recovers from missed or failed hints.
    });
  }

  private refreshDraft(): Promise<void> {
    const path = this.path();
    if (this.draftRefresh?.path === path) return this.draftRefresh.done;

    const done = this.reconcileDraft(path).finally(() => {
      if (this.draftRefresh?.done === done) this.draftRefresh = undefined;
    });
    this.draftRefresh = { path, done };
    return done;
  }

  private async reconcileDraft(path: string): Promise<void> {
    while (!this.destroy.destroyed && this.path() === path) {
      const invalidation = this.draftInvalidation;
      if (await this.tryReconcileDraft(path, invalidation) && invalidation === this.draftInvalidation) return;
    }
  }

  // A local operation can invalidate a read that was already in flight.
  private async tryReconcileDraft(path: string, invalidation: number): Promise<boolean> {
    while (this.refreshBlocked()) {
      await firstValueFrom(this.refreshBlocked$.pipe(
        filter(blocked => !blocked && !this.refreshBlocked()),
        takeUntilDestroyed(this.destroy),
      ), { defaultValue: false });
      if (this.destroy.destroyed || path !== this.path()) return true;
    }
    if (this.status() === 'unavailable' || this.revision() === null) return true;
    const operation = this.draftOperation;
    const sameEditor = () => path === this.path() && !this.destroy.destroyed;

    try {
      const draft = await firstValueFrom(this.api.read<QuestionDraft>(path + '/question-draft')
        .pipe(takeUntilDestroyed(this.destroy)), { defaultValue: undefined });
      if (!draft || !sameEditor()) return true;
      if (operation !== this.draftOperation || invalidation !== this.draftInvalidation) return false;
      if (draft.revision === this.revision()) return true;

      if (this.confirmingPublish()) this.reviewInvalidated.set(true);
      this.reviewedDraftRevision.set(null);
      this.archiveRevision.set(null);
      if (this.publishConflict()) return true;

      const branchChanged = this.branchPreview()?.hasUnsavedChanges();
      if (this.changed() || branchChanged || this.status() === 'conflict') {
        const local = !this.appearanceChanged() && !this.headerChanged() && !branchChanged
          ? this.singleQuestionChange(this.fields(), this.sections()) : undefined;
        // A normal question PATCH can still atomically preserve another editor's change.
        if (this.status() !== 'conflict' && local && draft.questions.some(({ field, versionNo }) =>
          field.fieldKey === local.field.fieldKey && versionNo === local.versionNo)) return true;

        this.cancelAutosave();
        this.conflictDraft.set(draft);
        this.status.set('conflict');
        return true;
      }

      this.resetEditHistory();
      this.saved.set(false);
      this.receive(draft);
      if (!draft.revision) this.loadVersions();
    } catch (error) {
      if (!sameEditor()) return true;
      if (operation !== this.draftOperation) return false;
      if (![401, 403, 404].includes(normalizeApiError(error).httpStatus)) throw error;
      this.fail(error);
    }
    return true;
  }

  protected load(): void {
    ++this.draftOperation;
    this.cancelAutosave();
    this.selection.set(null);
    this.view.set(this.routeView());
    this.publicationReason.set('');
    this.conflictDraft.set(null);
    this.reviewFailed.set(false);
    this.resetEditHistory();
    this.status.set('loading');
    this.revision.set(null);
    this.archiveEnabled.set(false);
    this.archiveRevision.set(null);
    this.branchRules.set([]);
    this.versions.set({ items: [] });
    this.historyLoaded.set(false);
    this.draftContent.set({ fields: [], sections: [] });
    this.inheritedTheme.set(null);
    this.changed.set(false);
    this.saved.set(false);
    this.reviewInvalidated.set(false);
    this.reviewedDraftRevision.set(null);
    this.api.read<QuestionDraft>(this.path() + '/question-draft').pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: draft => {
        this.receive(draft);
        if (draft.revision === 0) this.loadVersions(undefined, () => this.recoverDraft(draft));
        else this.recoverDraft(draft);
      },
      error: error => this.fail(error),
    });
  }

  protected reviewConflict(): void {
    if (this.status() !== 'conflict' || this.publishConflict() || this.reviewLoading()) return;
    this.reviewLoading.set(true);
    this.reviewFailed.set(false);
    this.conflictDraft.set(null);
    this.api.read<QuestionDraft>(this.path() + '/question-draft')
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: draft => {
          this.reviewLoading.set(false);
          this.conflictDraft.set(draft);
        },
        error: error => {
          this.reviewLoading.set(false);
          if ([401, 403, 404].includes(normalizeApiError(error).httpStatus)) {
            this.fail(error);
          } else {
            this.reviewFailed.set(true);
          }
        },
      });
  }

  protected reapplyQuestion(): void {
    const draft = this.conflictDraft();
    const proposal = this.retryQuestion();
    if (!draft || !proposal || this.status() !== 'conflict') return;
    this.conflictDraft.set(null);
    this.resetEditHistory();
    this.receive(draft);
    const { field } = proposal;
    this.applyEdit({ ...this.draftContent(), fields: this.fields().map(item => item.fieldKey === field.fieldKey ? field : item) });
    this.write(proposal, field.fieldKey);
  }

  protected loadVersions(cursor?: string, loaded?: () => void): void {
    ++this.draftOperation;
    this.status.set('loading');
    this.api.read<Page<SurveyVersion>>(this.path() + '/versions', cursor ? { cursor } : {})
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: page => {
          this.versions.set(cursor ? { ...page, items: [...this.versions().items, ...page.items] } : page);
          this.historyLoaded.set(true);
          this.status.set('ready');
          loaded?.();
        },
        error: error => this.fail(error),
      });
  }

  protected restore(versionId: string): void {
    if (this.revision() !== 0 || !this.versions().items.some(version => version.id === versionId)) return;
    this.write({ expectedVersionNo: 0, restoreFromVersionId: versionId });
  }

  protected reviewArchive(): void {
    if (!this.canArchive()) return;
    this.reviewedDraftRevision.set(null);
    this.archiveRevision.set(this.revision());
  }

  protected archive(): void {
    const expectedVersionNo = this.archiveRevision();
    if (!this.canArchive() || expectedVersionNo === null || expectedVersionNo !== this.revision()) return;

    this.cancelAutosave();
    this.archiveRevision.set(null);
    ++this.draftOperation;
    this.status.set('archiving');
    this.saved.set(false);
    this.api.command<QuestionDraft>('PUT', this.path() + '/question-draft', { expectedVersionNo, archive: true })
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: draft => {
          if (draft.revision !== 0 || draft.questions.length) {
            this.fail(null);
            return;
          }
          this.resetEditHistory();
          this.receive(draft);
          this.loadVersions();
        },
        error: error => this.fail(error),
      });
  }

  protected addQuestion(afterKey?: string): void {
    if (this.questionLimitReached()) return;
    const type = this.questionType();
    const field: SurveyField = { fieldKey: createLocalOpaqueId('question'), label: '', type, required: false };
    if (type === 'scale') field.constraints = { minimum: 1, maximum: 5, step: 1 };
    if (type === 'singleChoice' || type === 'multipleChoice') {
      field.options = [{ optionKey: createLocalOpaqueId('option'), label: '' }];
    }
    if (this.update(fields => {
      const index = fields.findIndex(item => item.fieldKey === afterKey);
      if (index === -1) return this.orderBySection([...fields, field], this.sections());
      const section = fields[index].constraints?.section;
      if (section) field.constraints = { ...field.constraints, section };
      return [...fields.slice(0, index + 1), field, ...fields.slice(index + 1)];
    })) {
      afterNextRender(() => this.focusQuestion(field.fieldKey), { injector: this.injector });
    }
  }

  protected selectQuestion(fieldKey: string): void {
    this.selection.set({ kind: 'question', key: fieldKey });
  }

  protected selectSection(sectionKey: string): void {
    this.selection.set({ kind: 'section', key: sectionKey });
  }

  protected openProperties(kind: 'question' | 'section', key: string): void {
    this.selection.set({ kind, key });
    this.propertiesOpen.set(true);
    afterNextRender(() => this.inspector()?.focus(), { injector: this.injector });
  }

  protected returnFromProperties(kind: 'question' | 'section', key: string): void {
    this.propertiesOpen.set(false);
    afterNextRender(() => {
      if (kind === 'question') this.focusQuestion(key);
      else this.focusSection(key);
    }, { injector: this.injector });
  }

  protected dismissProperties(event: KeyboardEvent): void {
    if (!this.propertiesOpen() || event.defaultPrevented || event.isComposing) return;
    const selected = this.selection();
    if (!selected) return;
    event.preventDefault();
    this.returnFromProperties(selected.kind, selected.key);
  }

  protected focusQuestion(fieldKey: string): void {
    const index = this.fields().findIndex(field => field.fieldKey === fieldKey);
    this.selectQuestion(fieldKey);
    this.questionCards()[index]?.focus();
  }

  protected focusSection(sectionKey: string): void {
    this.selectSection(sectionKey);
    this.sectionCards().find(card => card.section().sectionKey === sectionKey)?.focus();
  }

  protected removeQuestion(fieldKey: string): void {
    if (this.branchReferencedQuestions().has(fieldKey)) return;
    const fields = this.fields();
    const position = fields.findIndex(field => field.fieldKey === fieldKey);
    if (position === -1 || !this.update(current => current.filter(field => field.fieldKey !== fieldKey))) return;

    const neighbor = fields[position + 1] ?? fields[position - 1];
    afterNextRender(() => {
      if (neighbor) this.focusQuestion(neighbor.fieldKey);
      else this.toolbar()?.focusQuestionType();
    }, { injector: this.injector });
  }

  protected duplicateQuestion(fieldKey: string): void {
    if (this.questionLimitReached()) return;
    const fields = this.fields();
    const position = fields.findIndex(field => field.fieldKey === fieldKey);
    if (position === -1) return;
    const next = duplicateSurveyQuestion(fields, fieldKey);
    if (this.update(() => next)) {
      afterNextRender(() => this.focusQuestion(next[position + 1].fieldKey), { injector: this.injector });
    }
  }

  protected addOption(fieldKey: string): void {
    this.updateOptions(fieldKey, options => options.length < 100
      ? [...options, { optionKey: createLocalOpaqueId('option'), label: '' }] : options);
  }

  protected renameOption(fieldKey: string, optionKey: string, label: string): void {
    this.updateOptions(fieldKey, options => options.map(option => option.optionKey === optionKey ? { ...option, label } : option));
  }

  protected canRemoveOption(field: SurveyField): boolean {
    return (field.options?.length ?? 0) > Math.max(1, field.constraints?.minChoices ?? 0, field.constraints?.maxChoices ?? 0);
  }

  protected removeOption(fieldKey: string, optionKey: string): void {
    this.updateOptions(fieldKey, (options, field) => this.canRemoveOption(field)
      ? options.filter(option => option.optionKey !== optionKey) : options);
  }

  protected moveOption(fieldKey: string, { key: optionKey, offset, trigger, opposite }: AqDraftMove & { key: string }): void {
    const moved = this.updateOptions(fieldKey, options => {
      const index = options.findIndex(option => option.optionKey === optionKey);
      return reordered(options, index, index + offset);
    });
    if (moved) restoreReorderFocus(trigger, opposite, this.injector);
  }

  protected dropOption(fieldKey: string, event: CdkDragDrop<ChoiceOptions, ChoiceOptions, string>): void {
    if (!event.isPointerOverContainer || event.previousContainer !== event.container) return;
    this.updateOptions(fieldKey, options => reordered(
      options, options.findIndex(option => option.optionKey === event.item.data), event.currentIndex));
  }

  private updateOptions(fieldKey: string, update: (options: ChoiceOptions, field: SurveyField) => ChoiceOptions): boolean {
    return this.update(fields => fields.map(field => {
      if (field.fieldKey !== fieldKey || (field.type !== 'singleChoice' && field.type !== 'multipleChoice')) return field;
      const current = field.options ?? [];
      const next = update(current, field);
      return next.length === current.length && next.every((option, index) => option === current[index])
        ? field : { ...field, options: next };
    }));
  }

  protected rename(fieldKey: string, label: string): void {
    this.update(fields => fields.map(field => field.fieldKey === fieldKey ? { ...field, label } : field));
  }

  protected translateQuestion(fieldKey: string, locale: AppLocale, label: string): void {
    this.update(fields => fields.map(field =>
      field.fieldKey === fieldKey ? updateQuestionLabelTranslation(field, locale, label) : field));
  }

  protected translateOption(fieldKey: string, optionKey: string, locale: AppLocale, label: string): void {
    this.updateOptions(fieldKey, options => options.map(option => option.optionKey === optionKey ? {
      ...option, labelTranslations: updateLabelTranslation(option.labelTranslations, locale, label),
    } : option));
  }

  protected setQuestionSetting(fieldKey: string, change: AqQuestionSettingChange): void {
    this.update(fields => fields.map(field => field.fieldKey === fieldKey ? applyQuestionSetting(field, change) : field));
  }

  protected save(event: Event): void {
    event.preventDefault();
    this.persistDraft();
  }

  protected saveBranchRules(rules: readonly AqDraftBranchRule[] | null): void {
    const expectedVersionNo = this.revision();
    if (!expectedVersionNo || this.status() !== 'ready' || this.changed()) return;
    const { fields, sections } = this.draftContent();
    this.write({ expectedVersionNo, fields, ...(sections.length ? { sections } : {}), branch: { rules } });
  }

  protected editAppearance(appearance: AqDraftAppearance): void {
    if (JSON.stringify(appearance) !== JSON.stringify(this.appearance())) {
      this.updateContent({ ...this.draftContent(), appearance });
    }
  }

  protected editHeader(header: AqDraftHeader | undefined): void {
    if (JSON.stringify(header) !== JSON.stringify(this.header())) {
      this.updateContent({ ...this.draftContent(), header });
    }
  }

  private appearanceChanged(): boolean {
    return JSON.stringify(this.appearance()) !== JSON.stringify(this.savedContent.appearance ?? inheritedAppearance);
  }

  private headerChanged(): boolean {
    return JSON.stringify(this.header()) !== JSON.stringify(this.savedContent.header);
  }

  private persistDraft(): void {
    const expectedVersionNo = this.revision();
    if (expectedVersionNo === null || !this.readyToEdit() || !this.changed() || this.invalid()) return;
    const { fields, sections, header } = this.draftContent();
    const changingAppearance = this.appearanceChanged();
    const changingHeader = this.headerChanged();
    if (changingAppearance && this.customAppearanceInvalid()) return;
    const singleQuestion = changingAppearance || changingHeader ? undefined : this.singleQuestionChange(fields, sections);
    if (singleQuestion) {
      this.write({ field: singleQuestion.field, expectedVersionNo: singleQuestion.versionNo }, singleQuestion.field.fieldKey);
      return;
    }

    this.write({ expectedVersionNo, fields, ...(sections.length || this.hasSavedSections ? { sections } : {}),
      ...(changingAppearance ? { appearance: this.appearance() } : {}),
      ...(changingHeader ? { header: { selection: header?.selection ?? null, expectedContentSha256: header?.contentSha256 } } : {}) });
  }

  private singleQuestionChange(fields: SurveyField[], sections: SurveySection[]): DraftQuestion | undefined {
    const savedFields = this.savedContent.fields;
    if (JSON.stringify(sections) !== JSON.stringify(this.savedContent.sections) || fields.length !== savedFields.length ||
        fields.some((field, index) => field.fieldKey !== savedFields[index].fieldKey)) return undefined;

    const changed = fields.filter((field, index) => field !== savedFields[index] &&
      JSON.stringify(field) !== JSON.stringify(savedFields[index]));
    if (changed.length !== 1) return undefined;
    const [field] = changed;
    const index = fields.indexOf(field);
    const versionNo = this.savedQuestions[index]?.versionNo;
    if (!(versionNo > 0) ||
        JSON.stringify(field.constraints?.section) !== JSON.stringify(savedFields[index].constraints?.section)) return undefined;

    return { field, versionNo };
  }

  private hasOtherDraftChanges(draft: QuestionDraft, editedFieldKey: string): boolean {
    return draft.questions.length !== this.savedQuestions.length ||
      draft.questions.some(({ field, versionNo }, index) => {
        const previous = this.savedQuestions[index];
        return field.fieldKey !== previous.field.fieldKey ||
          (field.fieldKey !== editedFieldKey && versionNo !== previous.versionNo);
      }) ||
      JSON.stringify(draft.sections ?? []) !== JSON.stringify(this.savedContent.sections) ||
      JSON.stringify(draft.header) !== JSON.stringify(this.savedContent.header) ||
      JSON.stringify(draftAppearance(draft)) !== JSON.stringify(this.savedContent.appearance ?? inheritedAppearance);
  }

  protected selectView(view: DraftView): void {
    this.propertiesOpen.set(false);
    this.view.set(view);
    this.viewChanged.emit(view);
  }

  protected openPublication(): void {
    this.publicationOpened.set(true);
    this.selectView('publication');
  }

  protected reviewPublication(): void {
    if (!this.canPublish() || this.busy()) return;
    this.reviewInvalidated.set(false);
    this.reviewedDraftRevision.set(this.revision());
  }

  protected cancelPublish(): void {
    this.reviewedDraftRevision.set(null);
    this.publicationReason.set('');
  }

  protected publish(): void {
    const expectedDraftRevision = this.reviewedDraftRevision();
    if (expectedDraftRevision === null || expectedDraftRevision !== this.revision() ||
        !this.canPublish() || this.busy()) return;
    const changeReason = this.publicationReason().trim();
    if (this.isNextPublication() && (!changeReason || changeReason.length > 500)) return;
    ++this.draftOperation;
    this.status.set('publishing');
    this.reviewedDraftRevision.set(null);
    this.saved.set(false);
    this.api.command<SurveyVersion>('POST', this.path() + '/versions', {
      action: 'publish', expectedVersionNo: this.formVersionNo(), expectedDraftRevision,
      ...(this.isNextPublication() ? { changeReason } : {}),
    }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: version => {
        this.resetEditHistory();
        this.publicationReason.set('');
        this.status.set('ready');
        this.publicationGeneration.update(value => value + 1);
        this.openPublication();
        this.published.emit(version.versionNo);
      },
      error: error => {
        if (normalizeApiError(error).httpStatus === 409) this.publishConflict.set(true);
        this.fail(error);
      },
    });
  }

  protected moveQuestion(fieldKey: string, { offset, trigger, opposite }: AqDraftMove): void {
    const index = this.fields().findIndex(field => field.fieldKey === fieldKey);
    if (this.reorderQuestion(index, index + offset)) {
      restoreReorderFocus(trigger, opposite, this.injector);
    }
  }

  protected dropQuestion(event: CdkDragDrop<SurveyField[], SurveyField[], string>): void {
    if (!event.isPointerOverContainer || event.previousContainer !== event.container) return;
    const index = this.fields().findIndex(field => field.fieldKey === event.item.data);
    this.reorderQuestion(index, event.currentIndex);
  }

  protected canMoveQuestion(from: number, destination: number): boolean {
    const fields = this.fields();
    return !!fields[destination] &&
      fields[from]?.constraints?.section?.sectionKey === fields[destination].constraints?.section?.sectionKey;
  }

  private reorderQuestion(from: number, destination: number): boolean {
    if (this.editingBlocked() || !this.readyToEdit()) return false;
    const fields = this.fields();
    if (!this.canMoveQuestion(from, destination)) return false;
    const next = reordered(fields, from, destination);
    if (next === fields) return false;
    this.update(() => next);
    return true;
  }

  protected addSection(): void {
    if (this.sections().length >= 200) return;
    const section = { sectionKey: createLocalOpaqueId('section'), label: '' };
    if (this.updateContent({ fields: this.fields(), sections: [...this.sections(), section] })) {
      afterNextRender(() => {
        this.sectionCards().find(card => card.section().sectionKey === section.sectionKey)?.focusLabel();
      }, { injector: this.injector });
    }
  }

  protected sectionUsed(sectionKey: string): boolean {
    return this.fields().some(field => field.constraints?.section?.sectionKey === sectionKey);
  }

  protected sectionHasUnsavedDeletion(sectionKey: string): boolean {
    return this.savedQuestions.some(({ field }) => field.constraints?.section?.sectionKey === sectionKey
      && !this.fields().some(current => current.fieldKey === field.fieldKey));
  }

  protected removeSection(sectionKey: string): void {
    if (this.sectionUsed(sectionKey) || this.sectionHasUnsavedDeletion(sectionKey)) return;
    const sections = this.sections();
    const position = sections.findIndex(section => section.sectionKey === sectionKey);
    if (position === -1 || !this.updateContent({
      fields: this.fields(),
      sections: sections.filter(section => section.sectionKey !== sectionKey),
    })) return;

    const neighbor = sections[position + 1] ?? sections[position - 1];
    afterNextRender(() => {
      if (neighbor) this.focusSection(neighbor.sectionKey);
      else this.toolbar()?.focusAddSection();
    }, { injector: this.injector });
  }

  protected renameSection(section: SurveySection, label: string): void {
    if (section.label !== label) this.updateSection({ ...section, label });
  }

  protected translateSection(section: SurveySection, locale: AppLocale, label: string): void {
    this.updateSection({ ...section, labelTranslations: updateLabelTranslation(section.labelTranslations, locale, label) });
  }

  private updateSection(section: SurveySection): void {
    const sections = this.sections().map(item => item.sectionKey === section.sectionKey ? section : item);
    const fields = this.fields().map(field => field.constraints?.section?.sectionKey === section.sectionKey
      ? { ...field, constraints: { ...field.constraints, section } } : field);
    this.updateContent({ fields, sections });
  }

  protected moveSection(index: number, { offset, trigger, opposite }: AqDraftMove): void {
    const sections = reordered(this.sections(), index, index + offset);
    if (sections !== this.sections() && this.updateContent({ sections, fields: this.orderBySection(this.fields(), sections) })) {
      restoreReorderFocus(trigger, opposite, this.injector);
    }
  }

  protected assignSection(field: SurveyField, sectionKey: string): void {
    const section = this.sections().find(item => item.sectionKey === sectionKey);
    if (field.constraints?.section === section) return;
    const current = this.fields().filter(item => item.fieldKey !== field.fieldKey);
    const moved = { ...field, constraints: { ...field.constraints, section } };
    this.update(() => this.orderBySection([...current, moved], this.sections()));
  }

  private orderBySection(fields: SurveyField[], sections: SurveySection[]): SurveyField[] {
    const index = new Map(sections.map((section, position) => [section.sectionKey, position]));
    return [...fields].sort((a, b) =>
      (index.get(a.constraints?.section?.sectionKey ?? '') ?? -1) -
      (index.get(b.constraints?.section?.sectionKey ?? '') ?? -1));
  }

  protected undo(): void {
    this.restoreEdit(this.undoStack, this.redoStack);
  }

  protected redo(): void {
    this.restoreEdit(this.redoStack, this.undoStack);
  }

  private restoreEdit(source: WritableSignal<DraftContent[]>, destination: WritableSignal<DraftContent[]>): void {
    const history = source();
    const snapshot = history.at(-1);
    if (!snapshot || this.editingBlocked() || !this.readyToEdit()) return;
    destination.update(items => [...items, this.draftContent()]);
    source.set(history.slice(0, -1));
    this.applyEdit(snapshot);
  }

  private resetEditHistory(): void {
    this.undoStack.set([]);
    this.redoStack.set([]);
  }

  private update(change: (fields: SurveyField[]) => SurveyField[]): boolean {
    const current = this.fields();
    const next = change(current);
    if (next.length === current.length && next.every((item, index) => item === current[index])) return false;
    return this.updateContent({ fields: next, sections: this.sections() });
  }

  private updateContent(next: DraftContent): boolean {
    if (this.editingBlocked() || !this.readyToEdit()) return false;
    this.undoStack.update(items => [...items.slice(1 - QUESTION_HISTORY_LIMIT), this.draftContent()]);
    this.redoStack.set([]);
    this.applyEdit({ ...this.draftContent(), ...next });
    return true;
  }

  private applyEdit(content: DraftContent): void {
    this.draftContent.set(content);
    this.reviewedDraftRevision.set(null);
    this.archiveRevision.set(null);
    this.changed.set(true);
    this.saved.set(false);
    this.scheduleAutosave();
  }

  private scheduleAutosave(): void {
    this.cancelAutosave();
    this.autosaveTimer = setTimeout(() => {
      this.autosaveTimer = undefined;
      this.persistDraft();
    }, DRAFT_AUTOSAVE_DELAY_MS);
  }

  private cancelAutosave(): void {
    clearTimeout(this.autosaveTimer);
    this.autosaveTimer = undefined;
  }

  private write(body: unknown, editedFieldKey?: string): void {
    if (this.busy() || this.status() === 'conflict') return;
    this.cancelAutosave();
    this.archiveRevision.set(null);
    ++this.draftOperation;
    const submitted = this.draftContent();
    this.status.set('saving');
    this.saved.set(false);
    const path = this.path() + '/question-draft';
    const operation = editedFieldKey
      ? this.api.command<QuestionDraft>('PATCH', path + '/questions', body)
      : this.api.command<QuestionDraft>('PUT', path, body);
    operation
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: draft => {
          const otherChanges = editedFieldKey !== undefined && this.hasOtherDraftChanges(draft, editedFieldKey);
          if (otherChanges) this.resetEditHistory();
          if (this.draftContent() !== submitted) {
            if (otherChanges) {
              this.cancelAutosave();
              this.status.set('conflict');
              return;
            }
            this.branchRules.set(draft.branch?.rules ?? []);
            this.savedContent = { ...submitted, appearance: draftAppearance(draft), header: draft.header };
            this.savedQuestions = draft.questions;
            this.hasSavedSections = !!draft.sections?.length;
            this.archiveEnabled.set(draft.archiveEnabled === true);
            this.revision.set(draft.revision);
            this.status.set('ready');
            this.scheduleAutosave();
            return;
          }
          this.receive(draft);
          this.saved.set(true);
        },
        error: error => {
          this.cancelAutosave();
          this.fail(error);
        },
      });
  }

  private receive(draft: QuestionDraft): void {
    this.archiveEnabled.set(draft.archiveEnabled === true);
    this.archiveRevision.set(null);
    this.branchRules.set(draft.branch?.rules ?? []);
    this.revision.set(draft.revision);
    this.hasSavedSections = !!draft.sections?.length;
    if (draft.inheritedTheme) this.inheritedTheme.set(draft.inheritedTheme);
    this.savedContent = { fields: draft.questions.map(question => question.field), sections: draft.sections ?? [],
      appearance: draftAppearance(draft), header: draft.header };
    this.savedQuestions = draft.questions;
    this.draftContent.set(this.savedContent);
    this.changed.set(false);
    this.status.set('ready');
  }

  protected fail(error: unknown): void {
    const { httpStatus } = normalizeApiError(error);
    if ([401, 403, 404].includes(httpStatus)) {
      ++this.draftOperation;
      this.cancelAutosave();
      this.reviewedDraftRevision.set(null);
      this.publicationReason.set('');
      this.reviewInvalidated.set(false);
      this.archiveRevision.set(null);
      this.saved.set(false);
      if (this.recovery()) this.recoveryConsumed.emit();
      this.resetEditHistory();
      this.conflictDraft.set(null);
      this.revision.set(null);
      this.branchRules.set([]);
      this.savedContent = { fields: [], sections: [] };
      this.savedQuestions = [];
      this.draftContent.set(this.savedContent);
      this.inheritedTheme.set(null);
      this.versions.set({ items: [] });
      this.changed.set(false);
      this.status.set('unavailable');
      return;
    }
    if (httpStatus === 409) {
      this.status.set('conflict');
      return;
    }
    this.status.set('failed');
  }
}
