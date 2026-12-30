import { CdkDrag, CdkDragDrop, CdkDropList } from '@angular/cdk/drag-drop';
import { NgTemplateOutlet } from '@angular/common';
import { afterNextRender, Component, computed, DestroyRef, effect, ElementRef, inject, Injector, linkedSignal, signal, untracked, viewChild, viewChildren } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { catchError, combineLatest, distinctUntilChanged, firstValueFrom, forkJoin, map, Observable, of, switchMap, tap } from 'rxjs';
import { AqEventLifecycleControls } from './aq-event-lifecycle';
import { AqProjectFormLifecycle } from './aq-project-form-lifecycle';
import { AqEventOverview } from './aq-event-overview';
import { AqEventTemplatePicker, type AqEventTemplateChoice } from './aq-event-template-picker';
import { AqEventDetailsEditor } from './aq-event-details-editor';
import { AQ_PRESENTATION_FEEDBACK_TEMPLATE, AqApi, AqEventScope, Page, SurveyField, SurveyLabelTranslations, SurveySection, aqSegment, surveyFormCreateBody } from './aq-api';
import { AuthSessionFacade } from '../../core/auth/auth-session.facade';
import { I18nService, type AppLocale } from '../../core/i18n/i18n.service';
import { normalizeApiError } from '../../core/api/api-error.adapter';
import { AppDataGridComponent } from '../../shared/grid/app-data-grid/app-data-grid.component';
import type { AppDataGridActionEvent, AppDataGridColumnDef } from '../../shared/grid/app-data-grid/app-data-grid.types';
import { createCryptographicUuid, createLocalOpaqueId } from '../../core/security/client-id';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { AqParticipantEditor } from './aq-participant-editor';
import { AQ_PARTICIPANT_COPY } from './aq-participant-copy';
import { AQ_PRESENTATION_COPY } from './aq-presentation-copy';
import { aqPresentationSchedule } from './aq-presentation-schedule';
import { AQ_EVENT_CONTROLS, AQ_EVENT_MANAGEMENT_ENGLISH_COPY } from './aq-event-management-copy';
import { AQ_WORKSPACE_COPY } from './aq-workspace-copy';
import { AqBranchReviewHistory } from './aq-branch-review-history';
import { aqDraftEditorLabels } from './aq-draft-editor-copy';
import { AqDraftEditorNavigation, type AqDraftEditorView } from './aq-draft-editor-navigation';
import { AqDraftInspector } from './aq-draft-inspector';
import { AqDraftQuestionCard, type AqDraftMove } from './aq-draft-question-card';
import { AqDraftSectionCard } from './aq-draft-section-card';
import { canMoveDraftQuestion, draftCanvasRows, draftSectionsFromFields, orderDraftQuestionsBySection } from './aq-draft-sections';
import { branchReferencedQuestionKeys } from './aq-question-removal';
import { AqWorkspaceDraftPresence } from './aq-workspace-draft-presence';
import { AqWorkspaceDraftOutline } from './aq-workspace-draft-outline';
import { duplicateSurveyQuestion } from './aq-question-duplication';
import { updateLabelTranslation, updateQuestionLabelTranslation } from './aq-label-translations';
import { AqDesignImagePicker } from './aq-design-image-picker';
import { AqDraftHeaderPreview } from './aq-draft-header-preview';
import type { AqDraftHeader } from './aq-draft-header';
import { AqEventHeaderPublication } from './aq-event-header-publication';
import { AqAppearanceSettings } from './aq-appearance-settings';
import { AqDesignPreview } from './aq-design-preview';
import { AqDraftBranchRule, AqWorkspaceBranchPreview } from './aq-workspace-branch-preview';
import { AqTargetAppearanceDesigner, type CustomDraftTheme, type DraftThemeSelection } from './aq-target-appearance-designer';
import { targetThemeCopy } from './aq-target-theme-copy';
import { aqBuiltInThemes, AqSurveyThemeStyle, type AqBuiltInTheme, type AqCustomTheme, type AqSurveyTheme } from './aq-survey-theme';
import { AqDescriptionView } from './aq-description-view';
import { maximumAqDescriptionLength } from './aq-description';
import { currentSurveyOrderAlgorithmVersion } from './aq-attempt-order';
import { AqQrHistory } from './aq-qr-history';
import { AqFormHistory } from './aq-form-history';
import { AqQrShare } from './aq-qr-share';
import { AqReceptionCountdown } from './aq-reception-countdown';
import { AqReceptionNoticeToggle } from './aq-reception-notice-toggle';
import { AqTargetReportCount } from './aq-target-report-count';
import { formatReceptionTime, receptionInstant } from './aq-reception-time';
import { RECEPTION_DATE_COPY } from './aq-reception-copy';
import { AqQuestionSettingChange, applyQuestionSetting, validQuestionSettings } from './aq-question-settings';
import { reordered, restoreReorderFocus } from './aq-reorder';

type PresentationFeedback = 'presentationCreated' | 'presentationSaved' | 'presentationDuplicated'
  | 'presentationReloaded' | 'presentationInvalid' | 'presentationFailed';

type ManagementOutcome = string | { qrExport: 'downloaded' | 'saved' };

const SELECTED_QR_LIMIT = 100;
const EVENT_MANAGEMENT_COPY = {
  en: {
    eventNavigation: 'Event navigation', eventReturnNavigation: 'Event directory and presentation feedback', overview: 'Overview', events: 'Presentation events', feedback: 'Presentation feedback', eventFeedback: 'Event feedback', exports: 'Exports', analytics: 'Analytics',
    management: 'Event management', general: 'General information', schedule: 'Schedule', participants: 'Participants', presentationDetails: 'Presentation details', publication: 'Program publication and QR', programSharing: 'Program distribution', evaluation: 'Evaluation forms', publicationWorkspace: 'Publication and QR', workspaceUnavailable: 'This workspace is unavailable. Check Event access and initial reception settings in Event management.',
    programLive: 'The presentation program is published.', programDraft: 'The presentation program is unpublished.',
  },
  ja: {
    eventNavigation: '発表イベントのナビゲーション', eventReturnNavigation: '発表イベント一覧とフィードバック', overview: '概要', events: '発表イベント一覧', feedback: '発表へのフィードバック', eventFeedback: 'イベントのフィードバック', exports: 'エクスポート', analytics: '分析',
    management: '発表イベントの運営', general: '一般情報', schedule: 'スケジュール', participants: '参加者', presentationDetails: '発表の詳細', publication: '発表一覧の公開とQRコード', programSharing: '発表一覧の配布', evaluation: '評価フォーム', publicationWorkspace: '公開とQRコード', workspaceUnavailable: 'このワークスペースを利用できません。イベント管理でアクセス権と受付の初期設定を確認してください。',
    programLive: '発表一覧を公開しています。', programDraft: '発表一覧は未公開です。',
  },
} as const;
const QR_EXPORT_COPY = {
  ja: {
    image: 'QR画像',
    batchLayout: '一括QRの印刷レイアウト',
    batchDownload: '一括印刷用PDF',
    downloaded: 'QR資料を保存しました。',
    title: '選択した発表の QR PDF',
    review: '選択した発表を確認',
    confirm: '確認した QR PDF を保存',
    cancel: '確認をキャンセル',
    saved: '選択した発表の QR PDF を保存しました。',
    limit: '一度に100件まで選択できます。',
    changed: '対象の情報が変わりました。選択内容を確認し直してください。',
    compact: 'A4 1ページに最大4件',
    poster: 'A4 1ページに1件（大判QR）',
  },
  en: {
    image: 'QR image',
    batchLayout: 'Batch QR print layout',
    batchDownload: 'Download batch QR PDF',
    downloaded: 'Saved the QR file.',
    title: 'QR PDF for selected presentations',
    review: 'Review selected presentations',
    confirm: 'Save reviewed QR PDF',
    cancel: 'Cancel review',
    saved: 'Saved the QR PDF for the selected presentations.',
    limit: 'Select up to 100 presentations at a time.',
    changed: 'The selected targets have changed. Review your selection again.',
    compact: 'Up to four per A4 page',
    poster: 'One large QR code per A4 page',
  },
} as const;

const TARGET_DESCRIPTION_COPY = {
  ja: {
    label: '回答者向けの公開説明文（任意）',
    hint: '回答者の全員に表示されます。個人情報は入力しないでください。',
    invalid: '公開説明文を短くするか、使用できない文字を削除してください。',
  },
  en: {
    label: 'Public survey description (optional)',
    hint: 'Everyone who opens the survey can see this text. Leave out personal information.',
    invalid: 'Shorten the public survey description or remove invalid characters.',
  },
} as const;

const QUESTION_CREATION_COPY = {
  ja: {
    label: '質問文',
    type: '回答の種類',
    options: '選択肢（1行に1件）',
    required: AQ_WORKSPACE_COPY.required,
    add: '設問を追加',
    types: AQ_WORKSPACE_COPY.fieldTypes,
  },
  en: {
    label: 'Question text',
    type: 'Response type',
    options: 'Choices (one per line)',
    required: 'Required',
    add: 'Add question',
    types: {
      text: 'Text', number: 'Number', scale: 'Scale', date: 'Date', boolean: 'Yes or no',
      singleChoice: 'Single choice', multipleChoice: 'Multiple choice',
    },
  },
} as const;

const COMMON_ROLLOUT_COPY = {
  ja: { title: '共通フォーム公開版の一括更新', version: '更新先の公開版', choose: '選択してください',
    preview: '更新内容を確認', review: '更新する発表', confirm: '選択した発表を更新', cancel: '取り消す',
    success: '選択した発表の共通フォーム公開版を更新しました。',
    pending: '保存した選択を確認するには、対象のページを読み込むか、選択をクリアしてください。',
    clear: '選択をクリア' },
  en: { title: 'Update the published common form version', version: 'Destination version', choose: 'Select a version',
    preview: 'Review update', review: 'Presentations to update', confirm: 'Update selected presentations', cancel: 'Cancel',
    success: 'Updated the published common form version for the selected presentations.',
    pending: 'Load the remaining pages to verify the saved selection, or clear the selection.',
    clear: 'Clear selection' },
} as const;

const COMMON_ROLLOUT_TARGET_LIMIT = 100;
const ROLLOUT_DRAFT_STORAGE = 'coglatas.aq.rollout-draft.v1';

interface RolloutDraft {
  versionId: string;
  targetIds: readonly string[];
}

const emptyRolloutDraft: RolloutDraft = { versionId: '', targetIds: [] };
const QUESTION_HISTORY_LIMIT = 50;
const QUESTION_AUTOSAVE_DELAY_MS = 650;

const EVENT_PUBLICATION_COPY = {
  en: {
    review: 'Review Event publication', confirm: 'Publish Event', cancel: 'Cancel',
    notice: 'Publishing makes this Event visible to authorized members and sends Event notifications. Published survey targets can accept responses when reception is open.',
    published: 'Event published.',
    uncertain: 'Event publication could not be confirmed. Reload the Event before trying again.',
  },
  ja: {
    review: 'イベントの公開を確認', confirm: 'イベントを公開', cancel: 'キャンセル',
    notice: '公開すると、権限のあるメンバーにイベントが表示され、通知が送信されます。受付中は公開済みアンケートに回答できます。',
    published: 'イベントを公開しました。',
    uncertain: 'イベントの公開結果を確認できませんでした。再試行する前にイベントを再読み込みしてください。',
  },
} as const;

interface ReceptionWindowError {
  scope: string;
  start: boolean;
  end: boolean;
}

interface EventSettings {
  nameMode: 'anonymous' | 'optionalName' | 'requiredName';
  accountBindingAllowed: boolean;
  publicFields: string[];
  programTargets: { presentationId: string; targetId: string }[];
  invitationPolicy?: { enabled: boolean; decisionWindowSeconds: number; maximumActiveSeconds: number };
  receptionStopped: boolean;
  resultsStopped: boolean;
  programPublished: boolean;
  startAt: string;
  endAt: string;
  timeZone: string;
}
interface EventManagement { settings: EventSettings; versionNo: number; programCodeState: string }
type ProgramField = 'title' | 'time' | 'venue' | 'timeZone';
interface ProgramReadiness {
  expectedVersionNo: number;
  ready: boolean;
  issues: { code: string; blocking: boolean; presentationTitle?: string }[];
}
interface Presentation {
  presentation: { id: string; title: string; startAt: string; endAt: string; venue?: string | null };
  versionNo: number;
}
interface PresentationGridRow extends Presentation {
  id: string;
}
interface PresentationResults {
  resultsStopped: boolean;
  effectiveResultsStopped: boolean;
  versionNo: number;
}
type PresentationResultsState =
  | { state: 'idle' | 'loading' | 'failed' }
  | { state: 'ready'; settings: PresentationResults };
interface ResponseCapacity { limit: number | null; historyReconciled: boolean; cumulativeAcceptedCount?: string }
interface PresentationEdit {
  source: Presentation;
  mode: 'edit' | 'duplicate';
  title: string;
  venue: string;
  start: string;
  end: string;
}
interface Campaign { id: string; eventId: string; formDefinitionId: string; enabled: boolean; published: boolean; versionNo: number; responseCapacity?: ResponseCapacity }
interface Target {
  id: string;
  campaignId: string;
  presentationId: string;
  versionNo: number;
  settings: {
    enabled: boolean; resultsStopped: boolean; receptionStopped?: boolean; requiresConfirmation?: boolean;
    startAt?: string | null; endAt?: string | null;
  };
  effectiveStartsAt?: string | null;
  effectiveEndsAt?: string | null;
  responseCapacity?: ResponseCapacity;
}
interface SelectedQrTarget { target: Target; presentation: Presentation }
interface SelectedQrReview {
  campaignId: string;
  layout: 'compact' | 'poster';
  entries: readonly SelectedQrTarget[];
}
interface CommonRolloutReview {
  commonVersionId: string;
  commonVersionNo: number;
  targets: { targetId: string; presentationTitle: string; targetVersionNo: number;
    currentCommonVersionId: string; currentCommonVersionNo: number }[];
}
interface FormSummary { id: string; title: string; versionNo: number; description?: string; lifecycleRevision?: string }
interface EventFormOwner { scopeType: 'project' | 'group'; scopeId: string }
interface EventFormCatalogue extends Page<FormSummary> { createOwners?: EventFormOwner[]; selectedForm?: FormSummary }
interface QuestionVersion { id: string; versionNo: number; state: string }
interface DraftQuestion { field: SurveyField; versionNo: number }

interface QuestionDraft {
  revision: number;
  questions: DraftQuestion[];
  archiveEnabled?: boolean;
  sections?: SurveySection[];
  publicThemePreset?: AqBuiltInTheme;
  customTheme?: CustomDraftTheme;
  branch?: { rules: AqDraftBranchRule[] };
  header?: AqDraftHeader;
}
interface EventDraftContent { fields: SurveyField[]; sections: SurveySection[] }
interface QuestionComparisonSource { id: string; versionNo: number; fields: SurveyField[] }
interface Approval {
  invitation: { id: string; versionNo: number };
  presentationLabel: string;
  inviterLabel: string;
  recipientLabel: string;
}
interface Preview {
  previewRef: string;
  diagnostics: { row: number; code: string }[];
  proposedAssignments: { row: number; presentationId: string; role: 'presenter' | 'reviewer'; personRef?: string; pendingRosterRef?: string }[];
  expectedSourceVersions?: { sourceRef: string; versionNo: number }[];
}

function isAccessLost(error: unknown): boolean {
  const { httpStatus } = normalizeApiError(error);
  return httpStatus === 401 || httpStatus === 403 || httpStatus === 404;
}

function sameAnswerContract(previous: SurveyField, next: SurveyField): boolean {
  if (previous.fieldKey !== next.fieldKey || previous.type !== next.type || previous.required !== next.required) return false;
  const earlier = previous.constraints;
  const later = next.constraints;
  const hasPresentationSettings = (constraints: SurveyField['constraints']) =>
    constraints?.choiceOrderVersion != null || constraints?.labelTranslations != null || constraints?.section != null;
  if (!hasPresentationSettings(earlier) && !hasPresentationSettings(later) && Boolean(earlier) !== Boolean(later)) return false;
  type ConstraintKey = keyof NonNullable<SurveyField['constraints']>;
  const keys = new Set([...Object.keys(earlier ?? {}), ...Object.keys(later ?? {})] as ConstraintKey[]);
  keys.delete('choiceOrderVersion');
  keys.delete('labelTranslations');
  keys.delete('section');
  if ([...keys].some(key => (earlier?.[key] ?? undefined) !== (later?.[key] ?? undefined))) return false;

  const previousOptions = previous.options ?? [];
  const nextOptions = next.options ?? [];
  return previousOptions.length === nextOptions.length
    && previousOptions.every((option, index) => option.optionKey === nextOptions[index].optionKey);
}

function sameLabelTranslations(previous?: SurveyLabelTranslations, next?: SurveyLabelTranslations): boolean {
  return previous?.ja === next?.ja && previous?.en === next?.en;
}

function sameSection(previous?: SurveySection, next?: SurveySection): boolean {
  return previous?.sectionKey === next?.sectionKey && previous?.label === next?.label &&
    sameLabelTranslations(previous?.labelTranslations, next?.labelTranslations);
}

function sameSections(previous: SurveySection[], next: SurveySection[]): boolean {
  return previous.length === next.length && previous.every((section, index) => sameSection(section, next[index]));
}

function sameQuestion(previous: SurveyField, next: SurveyField): boolean {
  const previousSection = previous.constraints?.section;
  const nextSection = next.constraints?.section;
  return previous.label === next.label && sameAnswerContract(previous, next)
    && previous.constraints?.choiceOrderVersion === next.constraints?.choiceOrderVersion
    && sameLabelTranslations(previous.constraints?.labelTranslations, next.constraints?.labelTranslations)
    && sameSection(previousSection, nextSection)
    && (previous.options ?? []).every((option, index) => {
      const nextOption = next.options?.[index];
      return option.label === nextOption?.label && sameLabelTranslations(option.labelTranslations, nextOption?.labelTranslations);
    });
}

function utcDateTime(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return date.toISOString().slice(0, -1);
}

class ManagementList<T> {
  readonly items = signal<T[]>([]);
  readonly nextCursor = signal('');
  readonly loading = signal(false);
  private revision = 0;

  constructor(private readonly key: (item: T) => string, private readonly accessLost?: () => void) {}

  reset(): void {
    ++this.revision;
    this.replace({ items: [] });
    this.loading.set(false);
  }

  replace(page: Page<T>): void {
    this.items.set(page.items);
    this.nextCursor.set(page.nextCursor ?? '');
  }

  loadMore(read: (cursor: string) => Observable<Page<T>>, destroyRef: DestroyRef, onError: () => void): void {
    const cursor = this.nextCursor();
    if (!cursor || this.loading()) return;
    this.load(read(cursor), destroyRef, onError, true);
  }

  loadFirst(read: Observable<Page<T>>, destroyRef: DestroyRef, onError: () => void): void {
    this.reset();
    this.load(read, destroyRef, onError, false);
  }

  refreshFirst(read: Observable<Page<T>>, destroyRef: DestroyRef, onError: () => void): void {
    ++this.revision;
    this.load(read, destroyRef, onError, false);
  }

  private load(read: Observable<Page<T>>, destroyRef: DestroyRef, onError: () => void, append: boolean): void {
    const revision = this.revision;
    this.loading.set(true);
    read.pipe(takeUntilDestroyed(destroyRef)).subscribe({
      next: page => {
        if (revision !== this.revision) return;
        if (append) {
          const byId = new Map(this.items().map(item => [this.key(item), item]));
          for (const item of page.items) byId.set(this.key(item), item);
          this.replace({ ...page, items: [...byId.values()] });
        } else {
          this.replace(page);
        }
        this.loading.set(false);
      },
      error: error => {
        if (revision !== this.revision) return;
        if (isAccessLost(error)) {
          this.reset();
          this.accessLost?.();
        }
        this.loading.set(false);
        onError();
      },
    });
  }
}

@Component({
  imports: [AppDataGridComponent, AqEventDetailsEditor, AqEventLifecycleControls, AqEventOverview, AqEventTemplatePicker, AqProjectFormLifecycle, AqBranchReviewHistory, AqDraftEditorNavigation, AqDraftInspector, AqDraftQuestionCard, AqDraftSectionCard, AqWorkspaceDraftOutline, AqWorkspaceDraftPresence, AqDescriptionView, AqFormHistory, AqDesignImagePicker, AqDraftHeaderPreview, AqEventHeaderPublication, AqDesignPreview, AqAppearanceSettings, AqTargetAppearanceDesigner, AqWorkspaceBranchPreview, AqSurveyThemeStyle, AqParticipantEditor, AqQrHistory, AqQrShare, AqReceptionCountdown, AqReceptionNoticeToggle, AqTargetReportCount, CdkDrag, CdkDropList, NgTemplateOutlet, RouterLink],
  styleUrls: ['./aq-page.css', './aq-management-presentation.css', './aq-event-workspace-header.css', './aq-editor-layout.css', './aq-event-editor.css'],
  templateUrl: './aq-management.html',
})
export class AqManagement {
  protected get workspaceLocale(): AppLocale { return this.workspace === 'overview' ? 'ja' : this.i18n.locale(); }
  protected get controls() { return AQ_EVENT_CONTROLS[this.workspaceLocale]; }
  protected get copy() { return this.workspaceLocale === 'ja' ? AQ_WORKSPACE_COPY : AQ_EVENT_MANAGEMENT_ENGLISH_COPY; }

  protected versionLabel(version: number): string {
    return this.workspaceLocale === 'ja' ? '第 ' + version + ' 版' : 'Version ' + version;
  }
  protected readonly managementCopy = computed(() => EVENT_MANAGEMENT_COPY[this.i18n.locale()]);
  protected readonly refreshLabel = computed(() => AQ_EVENT_CONTROLS[this.i18n.locale()].refresh);
  protected readonly i18n = inject(I18nService);
  protected readonly presentationFeedback = signal<PresentationFeedback | null>(null);
  protected readonly presentationError = computed(() => {
    const feedback = this.presentationFeedback();
    return feedback === 'presentationInvalid' || feedback === 'presentationFailed';
  });
  protected get participantCopy() { return AQ_PARTICIPANT_COPY[this.i18n.locale()]; }
  protected get presentationCopy() { return AQ_PRESENTATION_COPY[this.i18n.locale()]; }

  protected formatPresentationTime(value: string): string {
    return this.i18n.formatDateTime(value, { dateStyle: 'short', timeStyle: 'short' });
  }

  private readonly api = inject(AqApi);
  private readonly auth = inject(AuthSessionFacade);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly presentationEditTitle = viewChild<ElementRef<HTMLInputElement>>('presentationEditTitle');
  private readonly presentationHeading = viewChild<ElementRef<HTMLElement>>('presentationsHeading');
  private readonly questionsHeading = viewChild<ElementRef<HTMLElement>>('questionsHeading');
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly workspace: 'overview' | 'evaluation' | 'publication';
  private focusEvaluationOnLoad = false;
  private presentationEditTrigger: HTMLElement | null = null;
  protected readonly data = signal<EventManagement | null>(null);
  protected readonly presentations = new ManagementList<Presentation>(item => item.presentation.id, () => this.clearEventAccess());
  private readonly presentationSearchResults = new ManagementList<Presentation>(item => item.presentation.id, () => this.clearEventAccess());

  protected readonly participantPresentation = signal<{ id: string; title: string; projectId: string } | null>(null);
  private participantTrigger: HTMLElement | null = null;
  protected readonly presentationSearchText = signal('');
  protected readonly presentationSearch = signal('');
  protected readonly presentationView = signal<'list' | 'grid'>('list');
  protected readonly presentationList = computed(() => this.presentationSearch() ? this.presentationSearchResults : this.presentations);
  protected readonly presentationGridRows = computed<PresentationGridRow[]>(() =>
    this.presentationList().items().map(row => ({ ...row, id: row.presentation.id })));
  protected readonly presentationGridColumns = computed<readonly AppDataGridColumnDef<PresentationGridRow>[]>(() => {
    const copy = this.presentationCopy;
    const participantCopy = this.participantCopy;
    const disabled = this.busy() || !!this.presentationEdit() || !!this.participantPresentation();
    const canAssign = !!this.projectId();
    return [
      { colId: 'title', headerName: copy.presentationTitle, minWidth: 180, flex: 2, sortable: false,
        valueGetter: ({ data }) => data?.presentation.title ?? '' },
      { colId: 'venue', headerName: copy.presentationVenue, minWidth: 140, flex: 1, sortable: false,
        valueGetter: ({ data }) => data?.presentation.venue ?? '' },
      { colId: 'schedule', headerName: copy.presentationSchedule, minWidth: 240, flex: 2, sortable: false,
        valueGetter: ({ data }) => {
          if (!data?.presentation.startAt || !data.presentation.endAt) return '';
          return [data.presentation.startAt, data.presentation.endAt].map(value => this.formatPresentationTime(value)).join(' – ');
        } },
      { colId: 'actions', headerName: copy.presentationActions, minWidth: 340, flex: 2, sortable: false,
        actions: row => [
          { id: 'open', label: copy.presentationOpenFeedback, row },
          { id: 'edit', label: copy.presentationEdit, disabled, row },
          { id: 'duplicate', label: copy.presentationDuplicate, disabled, row },
          { id: 'participants', label: participantCopy.edit, disabled: disabled || !canAssign, row },
        ] },
    ];
  });
  protected readonly campaigns = new ManagementList<Campaign>(item => item.id, () => this.clearEventAccess());
  protected readonly targets = new ManagementList<Target>(item => item.id, () => {
    ++this.targetGeneration;
    this.resetSelectedQr();
    this.selectTarget('');
    this.resetRollout(true);
  });
  protected readonly approvals = new ManagementList<Approval>(item => item.invitation.id);
  protected readonly preview = signal<Preview | null>(null);
  protected readonly programCode = signal('');
  protected readonly programFields = signal<{ versionNo: number; fields: string[] } | null>(null);
  protected readonly programReadiness = signal<ProgramReadiness | null>(null);
  protected get readinessLabels(): Readonly<Record<string, string>> { return this.copy.programReadinessIssues; }
  protected get programFieldOptions() {
    return [
      { key: 'title', label: this.copy.programFieldTitle },
      { key: 'time', label: this.copy.programFieldTime },
      { key: 'venue', label: this.copy.programFieldVenue },
      { key: 'timeZone', label: this.copy.programFieldTimeZone },
    ] as const;
  }
  protected readonly campaignId = signal('');
  protected readonly targetId = signal('');
  protected readonly resultPresentationId = signal('');
  protected readonly presentationResults = signal<PresentationResultsState>({ state: 'idle' });
  protected readonly selectedTarget = computed(() => this.targets.items().find(target => target.id === this.targetId()));
  protected readonly selectedQrLimit = SELECTED_QR_LIMIT;
  protected readonly qrExportCopy = computed(() => QR_EXPORT_COPY[this.i18n.locale()]);
  protected readonly selectedQrIds = signal<readonly string[]>([]);
  protected readonly selectedQrReview = signal<SelectedQrReview | null>(null);
  protected readonly selectedQrTargets = computed(() => {
    const campaignId = this.campaignId();
    if (!this.campaigns.items().some(campaign => campaign.id === campaignId && campaign.published)) return [];
    const presentations = new Map(this.presentations.items().map(row => [row.presentation.id, row]));
    return this.targets.items().flatMap(target => {
      const presentation = presentations.get(target.presentationId);
      return target.campaignId === campaignId && presentation ? [{ target, presentation }] : [];
    });
  });
  private readonly selectedQrEntries = computed(() => {
    const available = new Map(this.selectedQrTargets().map(entry => [entry.target.id, entry]));
    return this.selectedQrIds().flatMap(id => {
      const entry = available.get(id);
      return entry ? [entry] : [];
    });
  });
  protected readonly selectedQrReviewIsCurrent = computed(() => {
    const review = this.selectedQrReview();
    const current = this.selectedQrEntries();
    return review !== null && review.campaignId === this.campaignId() &&
      review.entries.length === current.length && current.length === this.selectedQrIds().length &&
      current.every(({ target, presentation }, index) =>
        target.id === review.entries[index].target.id && target.versionNo === review.entries[index].target.versionNo &&
        presentation.presentation.id === review.entries[index].presentation.presentation.id &&
        presentation.versionNo === review.entries[index].presentation.versionNo);
  });
  private selectedQrGeneration = 0;
  private rolloutGeneration = 0;
  protected readonly busy = signal(false);
  protected readonly failed = signal(false);
  protected readonly outcome = signal<ManagementOutcome>('');
  protected readonly newPresentationTitle = signal('');
  protected readonly presentationVenue = signal('');
  protected readonly receptionStart = signal('');
  protected readonly presentationStart = signal('');
  protected readonly receptionEnd = signal('');
  protected readonly presentationEnd = signal('');
  protected readonly presentationEdit = signal<PresentationEdit | null>(null);
  protected readonly presentationConflict = signal(false);
  protected readonly projectId = signal('');
  protected readonly eventScope = signal<AqEventScope | null>(null);
  protected readonly archivedLifecycle = signal(false);
  protected readonly lifecycleWorkspace = signal('');
  protected readonly surveyCatalogueRevision = signal(0);
  protected readonly catalogueWorkspace = computed(() =>
    this.eventScope()?.relatedScope?.workspaceId ?? this.lifecycleWorkspace());
  protected readonly reviewingEventPublication = signal(false);
  protected readonly eventPublicationUncertain = signal(false);
  protected readonly eventPublicationCopy = computed(() => EVENT_PUBLICATION_COPY[this.i18n.locale()]);
  protected readonly canReviewEventPublication = computed(() => {
    const scope = this.eventScope();
    return !!this.data() && !!scope?.projectId && scope.id === this.id &&
      (scope.status === 0 || scope.status === 'Draft' || scope.status === 'draft');
  });
  protected readonly formCreateScope = signal<'project' | 'group'>('project');
  protected readonly formCreateOwners = signal<EventFormOwner[]>([]);
  private formCatalogueGeneration = 0;
  protected readonly formOwnerCopy = computed(() => this.i18n.locale() === 'ja'
    ? { label: '所有範囲', project: 'プロジェクト', group: 'グループ' }
    : { label: 'Owning scope', project: 'Project', group: 'Group' });
  protected readonly formTitle = signal('');
  protected readonly formDescription = signal('');
  protected readonly formDescriptionLimit = maximumAqDescriptionLength;
  protected get formDescriptionLabel() {
    return this.i18n.locale() === 'ja' ? '説明（任意）' : 'Description (optional)';
  }
  protected readonly presentationFeedbackTemplate = AQ_PRESENTATION_FEEDBACK_TEMPLATE;
  protected readonly standardTemplateVersion = signal('');
  protected readonly eventLibraryTemplate = signal<AqEventTemplateChoice | null>(null);
  protected readonly eventTemplateLibraryLabel = computed(() => this.i18n.locale() === 'ja'
    ? 'テンプレートライブラリ' : 'Template library');
  private eventTemplateIntent?: { fingerprint: string; intentId: string };
  protected readonly copyFormTitle = signal<string | null>(null);
  protected readonly loadedCommonVersionId = signal('');
  protected readonly forms = new ManagementList<FormSummary>(item => item.id, () => this.clearEventAccess());
  protected readonly lifecycleForm = computed(() => this.forms.items().find(form => form.id === this.formId()) ?? null);
  protected readonly formId = signal('');
  protected readonly selectedFormDescription = computed(() => this.forms.items().find(form => form.id === this.formId())?.description);
  protected readonly selectedFormTitle = computed(() => this.forms.items().find(form => form.id === this.formId())?.title ?? '');
  protected readonly targetPresentation = signal('');
  protected readonly commonVersion = signal('');
  protected readonly targetTheme = linkedSignal<AqBuiltInTheme | ''>(() => {
    this.campaignId();
    this.targetPresentation();
    this.commonVersion();
    return '';
  });
  protected readonly designImageTargets = computed(() => {
    const target = this.selectedTarget();
    const projectId = this.projectId();
    return target && projectId && this.editingKind() === 'target'
      ? [{ id: target.id, projectId, versionNo: target.versionNo, key: projectId + ':' + target.id + ':' + target.versionNo }] : [];
  });
  protected readonly targetThemeOptions = Object.keys(aqBuiltInThemes) as AqBuiltInTheme[];
  protected readonly draftThemePreset = signal<DraftThemeSelection>('');
  private savedDraftThemePreset: DraftThemeSelection = '';
  protected readonly draftCustomTheme = signal<CustomDraftTheme>({ ...aqBuiltInThemes.standard, mode: 'light' });
  private savedDraftCustomTheme?: CustomDraftTheme;
  protected readonly customThemeColors = ['background', 'text', 'actionBackground', 'actionText'] as const;
  protected readonly draftThemePreview = computed(() => {
    const preset = this.draftThemePreset();
    return preset === 'custom' ? this.draftCustomTheme() : preset ? aqBuiltInThemes[preset] : null;
  });
  private readonly pinnedAppearanceBinding = computed(() => {
    const target = this.selectedTarget();
    return target && this.editingKind() === 'target' ? target.id + ':' + target.versionNo : '';
  });
  protected readonly pinnedAppearance = linkedSignal({
    source: this.pinnedAppearanceBinding,
    computation: (): 'loading' | 'unavailable' | { theme: AqSurveyTheme | null; headerImageRef?: string } => 'loading',
  });
  protected readonly savedEventHeader = signal<{ image: AqDraftHeader; revision: number } | null>(null);
  protected readonly eventHeaderPublished = computed(() => {
    const appearance = this.pinnedAppearance();
    return typeof appearance === 'object' && !!appearance.headerImageRef;
  });
  protected draftThemeStatus(): 'unsavedDraftTheme' | 'savedDraftTheme' | 'carryDraftTheme' | 'unsavedCustom' | 'savedCustom' {
    const preset = this.draftThemePreset();
    if (preset === 'custom') return this.draftThemeChanged() ? 'unsavedCustom' : 'savedCustom';
    if (this.draftThemeChanged()) return 'unsavedDraftTheme';
    return preset ? 'savedDraftTheme' : 'carryDraftTheme';
  }

  protected readonly targetThemePreview = computed(() => {
    const preset = this.targetTheme();
    return preset ? aqBuiltInThemes[preset] : null;
  });
  protected get targetThemeCopy() { return targetThemeCopy(this.i18n.locale()); }
  protected readonly targetDescription = linkedSignal({
    source: () => [this.campaignId(), this.targetPresentation(), this.commonVersion()],
    computation: () => '',
  });
  protected readonly targetDescriptionError = linkedSignal({
    source: this.targetDescription,
    computation: () => false,
  });
  protected readonly targetDescriptionLimit = maximumAqDescriptionLength;
  protected get targetDescriptionCopy() { return TARGET_DESCRIPTION_COPY[this.i18n.locale()]; }
  protected readonly versions = new ManagementList<QuestionVersion>(item => item.id, () => {
    this.resetRollout(true);
    this.selectForm('');
  });
  protected readonly rolloutCopy = computed(() => COMMON_ROLLOUT_COPY[this.i18n.locale()]);
  protected readonly rolloutTargetLimit = COMMON_ROLLOUT_TARGET_LIMIT;
  private readonly rolloutScope = computed(() => {
    const actor = this.auth.currentUser();
    const tenant = this.auth.currentTenant();
    const campaign = this.campaigns.items().find(item => item.id === this.campaignId());
    return actor?.userId && tenant?.isAvailable && tenant.tenantId && this.data()
      && campaign?.eventId === this.id && campaign.formDefinitionId === this.formId()
      ? JSON.stringify([actor.userId, tenant.tenantId, this.id, campaign.id, campaign.formDefinitionId]) : null;
  });
  private readonly rolloutDraft = linkedSignal({
    source: this.rolloutScope,
    computation: scope => this.readRolloutDraft(scope),
  });
  protected readonly rolloutReview = linkedSignal<string | null, CommonRolloutReview | null>({
    source: this.rolloutScope,
    computation: () => null,
  });
  protected readonly rolloutVersions = computed(() => {
    const campaign = this.campaigns.items().find(item => item.id === this.campaignId());
    return campaign && campaign.formDefinitionId === this.formId()
      ? this.versions.items().filter(version => version.state === 'published') : [];
  });
  protected readonly rolloutTargets = computed(() => {
    const titles = new Map(this.presentations.items().map(row => [row.presentation.id, row.presentation.title]));
    return this.targets.items().filter(target => target.campaignId === this.campaignId() && titles.has(target.presentationId))
      .map(target => ({ id: target.id, title: titles.get(target.presentationId)! }));
  });
  protected readonly rolloutVersion = computed(() => {
    const versionId = this.rolloutDraft().versionId;
    return this.rolloutVersions().some(version => version.id === versionId) ? versionId : '';
  });
  protected readonly rolloutTargetIds = computed(() => this.rolloutDraft().targetIds);
  protected readonly rolloutSelectionPending = computed(() => {
    const { versionId, targetIds } = this.rolloutDraft();
    return (versionId !== '' && !this.rolloutVersion()) ||
      targetIds.some(id => !this.rolloutTargets().some(target => target.id === id));
  });
  protected readonly canReviewRollout = computed(() =>
    this.rolloutTargetIds().length > 0 && !!this.rolloutVersion() && !this.rolloutSelectionPending());
  protected readonly targetVersions = new ManagementList<QuestionVersion>(item => item.id, () => this.editQuestions('common'));
  protected readonly restorationVersionId = signal('');
  protected readonly draftArchiveRevision = signal<number | null>(null);
  protected readonly questionVersions = computed(() =>
    this.editingKind() === 'common' ? this.versions : this.targetVersions);
  protected readonly fields = signal<SurveyField[]>([]);
  protected readonly eventEditorScope = computed(() => this.editingKind() === 'target'
    ? 'target/' + this.targetId() : 'common/' + this.formId());
  protected readonly eventEditorCopy = computed(() => aqDraftEditorLabels[this.i18n.locale()]);
  protected readonly eventEditorView = linkedSignal<string, AqDraftEditorView>({
    source: () => this.eventEditorScope(),
    computation: () => 'questions',
  });
  protected readonly eventEditorViews = computed<readonly AqDraftEditorView[]>(() => {
    const views: AqDraftEditorView[] = ['questions'];
    if (this.editingKind() === 'target') views.push('design');
    views.push('preview');
    if (this.branchReviewForms().length || this.branchReviewTargets().length || this.commonBranchDraft()) {
      views.push('branching');
    }
    views.push('publication');
    return views;
  });
  protected readonly eventEditorActiveView = computed(() => {
    const view = this.eventEditorView();
    return this.eventEditorViews().includes(view) ? view : 'questions';
  });
  protected readonly targetPreviewAppearance = { publicThemePreset: null };
  protected readonly eventPreviewTheme = computed<AqCustomTheme | undefined>(() => {
    if (this.editingKind() !== 'target') return undefined;
    const appearance = this.pinnedAppearance();
    const theme = this.draftThemePreview() ?? (typeof appearance === 'object' ? appearance.theme : undefined);
    return theme ? { ...theme, mode: 'mode' in theme && theme.mode === 'dark' ? 'dark' : 'light' } : undefined;
  });
  private readonly eventQuestionCards = viewChildren(AqDraftQuestionCard);
  private readonly eventSectionCards = viewChildren(AqDraftSectionCard);
  private readonly eventAddSectionButton = viewChild<ElementRef<HTMLButtonElement>>('eventAddSectionButton');
  private readonly eventInspector = viewChild(AqDraftInspector);
  private readonly eventQuestionKey = linkedSignal<string, string | undefined>({
    source: () => this.eventEditorScope(),
    computation: () => undefined,
  });
  private readonly eventSectionKey = linkedSignal<string, string | undefined>({
    source: () => this.eventEditorScope(),
    computation: () => undefined,
  });
  protected readonly eventPropertiesOpen = linkedSignal({
    source: () => this.eventEditorScope(),
    computation: () => false,
  });
  protected readonly eventInsertionAfter = linkedSignal<string, string | undefined>({
    source: () => this.eventEditorScope(),
    computation: () => undefined,
  });
  protected readonly eventInsertionPosition = computed(() => {
    const key = this.eventInsertionAfter();
    return key ? this.fields().findIndex(field => field.fieldKey === key) + 1 : 0;
  });
  protected readonly eventSections = signal<SurveySection[]>([]);
  protected readonly eventCanvasRows = computed(() => draftCanvasRows(this.fields(), this.eventSections()));
  protected readonly conflictingEventSections = computed(() => {
    const draft = this.conflictReview();
    if (!draft) return undefined;
    const saved = draft.sections ?? draftSectionsFromFields(draft.questions.map(question => question.field));
    const proposed = this.eventSections();
    return sameSections(saved, proposed) ? undefined : { saved, proposed };
  });
  private savedEventSections: SurveySection[] = [];
  protected readonly eventSectionKeysInUse = computed(() =>
    new Set(this.fields().map(field => field.constraints?.section?.sectionKey)));
  protected readonly eventSectionsIncomplete = computed(() => this.eventSections().some(section =>
    !section.label.trim() || !this.eventSectionKeysInUse().has(section.sectionKey)));
  protected readonly eventReferencedQuestions = computed(() =>
    branchReferencedQuestionKeys(this.fields(), this.commonBranchDraft()?.rules ?? []));
  protected readonly eventQuestionLimitReached = computed(() => this.fields().length >= 200);
  protected readonly canSortEventQuestion = (index: number, item: CdkDrag<string>): boolean =>
    this.canMoveEventQuestion(this.fields().findIndex(field => field.fieldKey === item.data), index);
  protected readonly eventActiveSection = computed(() =>
    this.eventSections().find(section => section.sectionKey === this.eventSectionKey()));
  protected readonly eventActiveQuestion = computed(() => {
    if (this.eventActiveSection()) return undefined;
    const selected = this.fields().findIndex(field => field.fieldKey === this.eventQuestionKey());
    const index = Math.max(0, selected);
    const field = this.fields()[index];
    return field && { field, position: index + 1 };
  });
  protected readonly eventSectionQuestionCount = computed(() => {
    const current = this.eventActiveSection();
    return current ? this.fields().filter(field => field.constraints?.section?.sectionKey === current.sectionKey).length : 0;
  });
  protected readonly eventInsertCopy = computed(() => this.i18n.locale() === 'ja'
    ? { after: (position: number) => `設問 ${position} の後に追加します。`, end: '設問を追加する位置をリセット' }
    : { after: (position: number) => `New question will follow question ${position}.`, end: 'Reset insertion position' });
  protected readonly questionComparisonSource = signal<QuestionComparisonSource | null>(null);
  protected readonly questionDifferences = computed(() => {
    const source = this.questionComparisonSource();
    if (!source) return null;
    const next = this.fields();
    const previousByKey = new Map(source.fields.map(field => [field.fieldKey, field]));
    const currentByKey = new Map(next.map(field => [field.fieldKey, field]));
    const previousRetained = source.fields.filter(field => currentByKey.has(field.fieldKey));
    const currentRetained = next.filter(field => previousByKey.has(field.fieldKey));
    return {
      added: next.filter(field => !previousByKey.has(field.fieldKey)),
      removed: source.fields.filter(field => !currentByKey.has(field.fieldKey)),
      edited: currentRetained.flatMap(field => {
        const previous = previousByKey.get(field.fieldKey)!;
        return sameQuestion(previous, field) ? [] : [{ field, previousLabel: previous.label }];
      }),
      moved: currentRetained.filter((field, index) => previousRetained[index].fieldKey !== field.fieldKey),
    };
  });
  protected readonly questionUndo = signal<EventDraftContent[]>([]);
  protected readonly questionRedo = signal<EventDraftContent[]>([]);
  protected readonly questionDraftStatus = signal<'saving' | 'loading' | 'saved' | 'loaded' | 'missing' | 'unsaved' | 'conflict' | 'restore-conflict' | 'archived' | 'failed' | null>(null);
  protected readonly conflictReview = signal<QuestionDraft | null>(null);
  protected readonly conflictReviewFailed = signal(false);
  protected readonly conflictChanges = computed(() => {
    const current = this.conflictReview();
    if (!current) return [];
    const local = this.fields();
    const serverByKey = new Map(current.questions.map((question, index) => [question.field.fieldKey, { ...question, index }]));
    const proposalKeys = new Set(local.map(field => field.fieldKey));
    const changed = local.flatMap((field, index) => {
      const saved = serverByKey.get(field.fieldKey);
      return saved && saved.index === index && sameQuestion(field, saved.field)
        ? [] : [{ key: field.fieldKey, saved: saved?.field.label ?? null, proposed: field.label }];
    });
    const missing = current.questions.flatMap(({ field }) => proposalKeys.has(field.fieldKey)
      ? [] : [{ key: field.fieldKey, saved: field.label, proposed: null }]);
    return [...changed, ...missing];
  });
  private questionDraftPath = '';
  private questionDraftRevision = 0;
  private readonly savedCommonBranch = signal<{
    formId: string; revision: number; rules: readonly AqDraftBranchRule[];
  } | null>(null);
  protected readonly commonBranchDraft = computed(() => {
    const draft = this.savedCommonBranch();
    return this.editingKind() === 'common' && draft?.formId === this.formId() ? draft : null;
  });
  protected readonly branchPublicationNotice = computed(() => this.i18n.locale() === 'ja'
    ? '共通設問を公開する前に、保存済みの分岐ルールを消去してください。'
    : 'Clear the saved branch rules before publishing common questions.');
  private readonly questionDraftArchiveEnabled = signal(false);
  private draftQuestions: DraftQuestion[] = [];
  private questionDraftGeneration = 0;
  private questionDraftWriteGeneration = 0;
  private readonly questionDraftRefreshing = signal(false);
  private questionAutosaveTimer: ReturnType<typeof setTimeout> | undefined;
  protected readonly invalidQuestionLabels = computed(() => this.fields().some(field =>
    !field.label.trim() || field.options?.some(option => !option.label.trim())));
  protected readonly invalidQuestionSettings = computed(() => this.fields().some(field => !validQuestionSettings(field)));
  protected readonly editingKind = signal<'common' | 'target'>('common');
  protected readonly branchReviewForms = computed(() => {
    const id = this.formId();
    return this.editingKind() === 'common' && id ? [{ id }] : [];
  });
  protected readonly selectedCommonGraphVersion = computed(() => {
    const selected = this.versions.items().find(item => item.id === this.loadedCommonVersionId() && item.state === 'published');
    const form = this.forms.items().find(item => item.id === this.formId());
    return selected && form ? { id: selected.id, number: selected.versionNo, formVersionNo: form.versionNo } : null;
  });
  protected readonly branchReviewTargets = computed(() => {
    const target = this.selectedTarget();
    if (this.editingKind() !== 'target' || !target || target.campaignId !== this.campaignId()) return [];
    const campaign = this.campaigns.items().find(item => item.id === target.campaignId);
    return campaign ? [{ id: target.id, formId: campaign.formDefinitionId, version: target.versionNo }] : [];
  });
  protected readonly previousFields = signal<SurveyField[]>([]);
  protected readonly correctionAvailable = computed(() => {
    const previous = this.previousFields();
    const current = this.fields();
    return previous.length > 0 && previous.length === current.length
      && previous.every((field, index) => sameAnswerContract(field, current[index]));
  });
  protected readonly compatibleCorrection = signal(false);
  protected readonly incompatibleTargetPublication = signal(false);
  protected readonly invalidCorrection = computed(() =>
    this.compatibleCorrection() && (!this.versionReason().trim() || !this.correctionAvailable()));
  protected readonly questionLabel = signal('');
  protected readonly questionKinds = Object.keys(AQ_WORKSPACE_COPY.fieldTypes) as SurveyField['type'][];
  protected readonly questionCreationCopy = computed(() => QUESTION_CREATION_COPY[this.i18n.locale()]);
  protected readonly questionKind = signal<SurveyField['type']>('text');
  protected readonly options = signal('');
  protected readonly questionRequired = signal(false);
  protected readonly versionReason = signal('');
  protected readonly timeZone = signal(Intl.DateTimeFormat().resolvedOptions().timeZone);
  protected readonly formatReceptionTime = formatReceptionTime;
  protected readonly receptionDateCopy = computed(() => RECEPTION_DATE_COPY[this.i18n.locale()]);
  protected readonly receptionWindowError = signal<ReceptionWindowError | null>(null);
  private readonly reviewedReception = signal<EventManagement | null>(null);
  protected readonly reviewingReception = computed(() => {
    const reviewed = this.reviewedReception();
    return reviewed !== null && reviewed === this.data();
  });
  protected readonly receptionConflict = signal(false);
  protected readonly invitesEnabled = signal(false);
  protected readonly decisionDays = signal('7');
  protected readonly durationDays = signal('30');
  protected id = '';
  private generation = 0;
  private eventScopeGeneration = 0;
  private eventScopeNeedsRefresh = false;
  private targetGeneration = 0;
  private presentationResultsGeneration = 0;
  private formGeneration = 0;
  private previewKey = '';

  constructor() {
    const route = inject(ActivatedRoute);
    const workspace = route.snapshot.data?.['workspace'];
    this.workspace = workspace === 'evaluation' || workspace === 'publication' ? workspace : 'overview';
    effect(onCleanup => {
      const binding = this.pinnedAppearanceBinding();
      if (!binding) return;
      const [id, version] = binding.split(':');
      const request = this.api.read<{ targetVersionNo: number; theme?: AqSurveyTheme | null; headerImageRef?: string }>(
        'survey-targets/' + aqSegment(id) + '/pinned-appearance', { expectedVersionNo: version },
      ).subscribe({
        next: result => {
          if (this.pinnedAppearanceBinding() === binding) this.pinnedAppearance.set(
            String(result.targetVersionNo) === version ? { theme: result.theme ?? null, headerImageRef: result.headerImageRef }
              : 'unavailable');
        },
        error: () => {
          if (this.pinnedAppearanceBinding() === binding) this.pinnedAppearance.set('unavailable');
        },
      });
      onCleanup(() => request.unsubscribe());
    });
    this.destroyRef.onDestroy(() => this.cancelQuestionAutosave());
    const realtime = inject(RealtimeFacade);
    this.destroyRef.onDestroy(realtime.registerCatchUp(createLocalOpaqueId('aq-draft'), () => this.refreshOpenedQuestionDraft()));
    this.destroyRef.onDestroy(realtime.registerCatchUp(createLocalOpaqueId('aq-event-scope'), () => this.refreshEventScope()));
    const catalogueOwner = createLocalOpaqueId('aq-event-catalogue');
    effect(onCleanup => {
      const workspaceId = this.catalogueWorkspace();
      if (workspaceId) onCleanup(untracked(() => realtime.registerSubscription(catalogueOwner,
        { subscriptionType: 'workspace', resourceId: workspaceId })));
    });
    this.destroyRef.onDestroy(realtime.registerCatchUp(catalogueOwner, () => this.refreshSurveyCatalogue()));
    realtime.durableEvents$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(event => {
      if (event.eventType === 'Forms.SurveyCatalogueInvalidated.v1' && event.aggregateType === 'Workspace' &&
          event.aggregateId === this.catalogueWorkspace()) this.refreshSurveyCatalogue();
    });
    this.destroyRef.onDestroy(realtime.registerProtectedStateClearer(createLocalOpaqueId('aq-selected-qr'),
      reason => {
        if (this.workspace !== 'overview' && reason !== 'authorization') this.clearEventAccess();
        this.resetSelectedQr();
        this.resetRollout(true);
        ++this.eventScopeGeneration;
        this.eventScopeNeedsRefresh = reason === 'authorization';
        if (reason === 'authorization') {
          ++this.formCatalogueGeneration;
          this.formCreateOwners.set([]);
          this.forms.reset();
        }
        this.eventScope.set(null);
        this.reviewingEventPublication.set(false);
        this.eventPublicationUncertain.set(false);
      }));
    route.paramMap.pipe(
      map(params => params.get('eventId') ?? ''),
      distinctUntilChanged(),
      takeUntilDestroyed(),
    ).subscribe(id => {
      this.id = id;
      this.eventTemplateIntent = undefined;
      this.lifecycleWorkspace.set('');
      this.focusEvaluationOnLoad = route.snapshot.fragment === 'aq-management-questions';
      this.receptionStart.set('');
      this.receptionEnd.set('');
      this.clearPresentationCreation();
      this.presentationFeedback.set(null);
      this.cancelPresentationEdit();
      this.presentationSearchText.set('');
      this.presentationSearch.set('');
      this.projectId.set('');
      this.selectFormTemplate('');
      this.selectForm('');
      this.preview.set(null);
      this.programCode.set('');
      this.programFields.set(null);
      this.selectCampaign('');
      this.loadPresentationResults('');
      this.load();
    });
  }

  protected load(keepParticipantEditor = false): void {
    if (!keepParticipantEditor) this.closeParticipantEditor(false);
    if (this.presentationError()) this.presentationFeedback.set(null);
    const generation = ++this.generation;
    this.eventScopeNeedsRefresh = false;
    const eventId = this.id;
    const root = this.eventPath();
    const selectedCampaign = this.campaignId();
    this.busy.set(true);
    this.failed.set(false);
    this.data.set(null);
    this.eventScope.set(null);
    this.reviewingEventPublication.set(false);
    this.eventPublicationUncertain.set(false);
    this.receptionWindowError.set(null);
    this.reviewedReception.set(null);
    this.receptionConflict.set(false);
    this.programReadiness.set(null);
    this.resetEventLists();
    forkJoin({
      data: this.api.read<EventManagement>(root + '/feedback-settings').pipe(
        catchError((error: { httpStatus?: number }) => {
          if (error.httpStatus !== 404) throw error;
          return of(null);
        }),
      ),
      presentations: this.api.read<Page<Presentation>>(root + '/presentations'),
      campaigns: this.readPageWithSelected<Campaign>(root + '/survey-campaigns', selectedCampaign,
        'survey-campaigns/', campaign => campaign.eventId === eventId),
    }).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: result => {
        if (generation !== this.generation) return;
        this.data.set(result.data);
        if (result.data && this.focusEvaluationOnLoad) {
          this.focusEvaluationOnLoad = false;
          afterNextRender(() => {
            if (generation === this.generation) this.questionsHeading()?.nativeElement.focus();
          }, { injector: this.injector });
        }
        const invitations = result.data?.settings.invitationPolicy;
        this.invitesEnabled.set(invitations?.enabled ?? false);
        this.decisionDays.set(invitations ? String(invitations.decisionWindowSeconds / 86400) : '7');
        this.durationDays.set(invitations ? String(invitations.maximumActiveSeconds / 86400) : '30');
        this.presentations.replace(result.presentations);
        const resultPresentation = this.resultPresentationId();
        if (resultPresentation) {
          const selectionVisible = !this.presentationSearch()
            && result.presentations.items.some(row => row.presentation.id === resultPresentation);
          this.loadPresentationResults(selectionVisible ? resultPresentation : '');
        }
        this.campaigns.replace(result.campaigns);
        if (selectedCampaign && result.campaigns.items.some(item => item.id === selectedCampaign)) {
          this.reloadTargets(selectedCampaign);
        } else if (selectedCampaign) {
          this.selectCampaign('');
        }
        this.busy.set(false);
        if (result.data && this.presentationSearch()) this.loadPresentationSearch();
      },
      error: error => {
        if (generation !== this.generation) return;
        if (isAccessLost(error)) this.clearEventAccess();
        this.busy.set(false);
        this.failed.set(true);
      },
    });
    const eventScopeGeneration = ++this.eventScopeGeneration;
    this.api.eventScope(this.id).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: scope => {
        if (generation === this.generation && eventScopeGeneration === this.eventScopeGeneration) {
          this.projectId.set(scope.projectId ?? '');
          this.eventScope.set(scope);
        }
      },
      error: () => {
        if (generation === this.generation && eventScopeGeneration === this.eventScopeGeneration) {
          this.projectId.set('');
        }
      },
    });
    if (this.workspace === 'publication') return;
    const catalogue = this.readFormCatalogue();
    const catalogueGeneration = this.formCatalogueGeneration;
    catalogue.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: page => {
        if (generation === this.generation && catalogueGeneration === this.formCatalogueGeneration) this.forms.replace(page);
      },
      error: () => {
        if (generation === this.generation && catalogueGeneration === this.formCatalogueGeneration) {
          this.forms.reset();
          this.formCreateOwners.set([]);
        }
      },
    });
    if (this.workspace === 'evaluation') return;
    this.api.read<Page<Approval>>(root + '/feedback-invitations/approval-queue')
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: page => {
          if (generation === this.generation) this.approvals.replace(page);
        },
        error: () => {
          if (generation === this.generation) this.approvals.reset();
        },
      });
  }

  protected loadMore<T>(list: ManagementList<T>, path: string, params: Record<string, string> = {}, onFailure?: () => void): void {
    if (this.busy()) return;
    this.presentationFeedback.set(null);
    this.failed.set(false);
    list.loadMore(cursor => this.api.read<Page<T>>(path, { ...params, cursor }), this.destroyRef, () => {
      this.failed.set(true);
      onFailure?.();
    });
  }

  private refreshSurveyCatalogue(): void {
    if (!this.id || !this.eventScope() || !this.catalogueWorkspace()) return;
    this.surveyCatalogueRevision.update(revision => revision + 1);
    if (this.workspace === 'publication' || this.archivedLifecycle()) return;
    // Catalogue content can change independently of the current command scope.
    // Keep the form mounted during a same-scope refresh and fail closed on error.
    this.forms.refreshFirst(this.readFormCatalogue(), this.destroyRef, () => {
      this.formCreateOwners.set([]);
      this.forms.reset();
    });
    void this.refreshOpenedQuestionDraft();
  }

  private readFormCatalogue(): Observable<Page<FormSummary>> {
    const generation = this.generation;
    const eventId = this.id;
    const selectedFormId = this.formId();
    const catalogueGeneration = ++this.formCatalogueGeneration;
    const catalogue = this.api.read<EventFormCatalogue>('forms', { eventId, ...(selectedFormId ? { selectedFormId } : {}) });
    return catalogue.pipe(map((page): EventFormCatalogue => {
      const selected = page.selectedForm;
      return selected && selected.id === selectedFormId && selectedFormId === this.formId() &&
          !page.items.some(item => item.id === selected.id)
        ? { ...page, items: [...page.items, selected] } : page;
    }), tap<EventFormCatalogue>(page => {
      if (generation !== this.generation || eventId !== this.id || catalogueGeneration !== this.formCatalogueGeneration) return;
      if (selectedFormId && selectedFormId === this.formId() && !page.items.some(item => item.id === selectedFormId)) {
        this.selectForm('');
      }
      const owners = page.createOwners ?? [];
      this.formCreateOwners.set(owners);
      if (!owners.some(owner => owner.scopeType === this.formCreateScope())) {
        this.formCreateScope.set(owners[0]?.scopeType ?? 'project');
      }
    }));
  }

  protected loadMoreForms(): void {
    this.loadMore(this.forms, 'forms', { eventId: this.id });
  }

  protected searchPresentations(event: Event): void {
    event.preventDefault();
    if (this.busy() || !this.data()) return;
    const search = this.presentationSearchText().trim();
    if (!search) {
      this.clearPresentationSearch();
      return;
    }
    this.presentationSearch.set(search);
    this.loadPresentationSearch();
  }

  protected clearPresentationSearch(): void {
    if (this.data() && this.presentationFeedback() === 'presentationFailed') {
      this.presentationFeedback.set(null);
      this.failed.set(false);
    }
    if (this.presentationSearch()) this.loadPresentationResults('');
    this.presentationSearchText.set('');
    this.presentationSearch.set('');
    this.presentationSearchResults.reset();
  }

  private loadPresentationSearch(): void {
    this.loadPresentationResults('');
    this.failed.set(false);
    if (this.presentationFeedback() === 'presentationFailed') this.presentationFeedback.set(null);
    this.presentationSearchResults.loadFirst(
      this.api.read<Page<Presentation>>(this.eventPath() + '/presentations', { search: this.presentationSearch() }),
      this.destroyRef, () => {
        this.failed.set(true);
        this.presentationFeedback.set('presentationFailed');
      });
  }

  protected loadMorePresentationResults(): void {
    const search = this.presentationSearch();
    this.loadMore(this.presentationList(), this.eventPath() + '/presentations', search ? { search } : {},
      () => this.presentationFeedback.set('presentationFailed'));
  }

  private resetEventLists(): void {
    this.resetSelectedQr();
    this.presentations.reset();
    this.presentationSearchResults.reset();
    this.campaigns.reset();
    this.approvals.reset();
    this.forms.reset();
    this.formCreateOwners.set([]);
    this.targets.reset();
    ++this.targetGeneration;
  }

  private clearEventAccess(): void {
    this.clearPresentationCreation();
    this.eventScopeNeedsRefresh = false;
    this.resetRollout(true);
    this.receptionWindowError.set(null);
    ++this.generation;
    this.closeParticipantEditor(false);
    this.cancelPresentationEdit();
    this.data.set(null);
    this.eventScope.set(null);
    this.reviewingEventPublication.set(false);
    this.eventPublicationUncertain.set(false);
    this.busy.set(false);
    this.projectId.set('');
    this.formCreateOwners.set([]);
    this.formCreateScope.set('project');
    this.formTitle.set('');
    this.formDescription.set('');
    this.selectFormTemplate('');
    this.eventTemplateIntent = undefined;
    this.preview.set(null);
    this.programCode.set('');
    this.clearPresentationSearch();
    this.programFields.set(null);
    this.programReadiness.set(null);
    this.selectForm('');
    this.selectCampaign('');
    this.loadPresentationResults('');
    this.resetEventLists();
  }

  private async refreshEventScope(): Promise<void> {
    if (!this.eventScopeNeedsRefresh) return;
    this.eventScopeNeedsRefresh = false;
    const generation = this.generation;
    const scopeGeneration = ++this.eventScopeGeneration;
    const current = () => generation === this.generation && scopeGeneration === this.eventScopeGeneration;
    try {
      const event = this.api.eventScope(this.id);
      const settings = this.workspace === 'overview' ? of(this.data()) : this.api.read<EventManagement>(this.eventPath() + '/feedback-settings');
      const result = await firstValueFrom(combineLatest({ event, settings }).pipe(takeUntilDestroyed(this.destroyRef)),
        { defaultValue: null });
      if (!result || !current()) return;
      const scope = result.event;
      if (this.workspace !== 'overview') this.data.set(result.settings);
      this.projectId.set(scope.projectId ?? '');
      this.eventScope.set(scope);
      this.refreshSurveyCatalogue();
    } catch (error) {
      if (!current()) return;
      if (isAccessLost(error)) this.clearEventAccess();
      else this.eventScopeNeedsRefresh = true;
    }
  }

  protected publishEvent(): void {
    const scope = this.eventScope();
    if (!this.canReviewEventPublication() || !scope?.projectId || !this.reviewingEventPublication() ||
        this.eventPublicationUncertain() || this.busy()) return;
    this.reviewingEventPublication.set(false);
    this.act(this.api.publishDraftEvent(this.id, scope.projectId), this.eventPublicationCopy().published,
      undefined, true, () => {
        if (this.eventScope() === scope) this.eventPublicationUncertain.set(true);
      }, () => this.eventScope() === scope);
  }

  protected initializeReception(event: Event): void {
    event.preventDefault();
    const zone = this.timeZone().trim();
    const startAt = this.receptionStart().trim();
    const endAt = this.receptionEnd().trim();
    const start = receptionInstant(startAt, zone);
    const end = receptionInstant(endAt, zone);
    if (!this.validateReceptionWindow('event', start, end)) return;
    this.act(this.api.command('PATCH', this.eventPath() + '/feedback-settings', {
      expectedVersionNo: 1, startAt, endAt,
      timeZone: zone, publicFields: ['title', 'time', 'venue', 'timeZone'],
    }), 'アンケートの受付を設定しました。', () => {
      this.receptionStart.set('');
      this.receptionEnd.set('');
    });
  }

  protected saveReceptionWindow(event: Event, target: Target | null, startValue: string, endValue: string): void {
    event.preventDefault();
    const current = this.data();
    if (!current || this.busy()) return;
    const zone = current.settings.timeZone;
    const startAt = startValue.trim() || null;
    const endAt = endValue.trim() || null;
    const start = !target && !startAt ? null
      : receptionInstant(startAt ?? formatReceptionTime(current.settings.startAt, zone), zone);
    const end = !target && !endAt ? null
      : receptionInstant(endAt ?? formatReceptionTime(current.settings.endAt, zone), zone);
    if (!this.validateReceptionWindow(target?.id ?? 'event', start, end)) return;
    const path = target ? 'survey-targets/' + aqSegment(target.id) : this.eventPath() + '/feedback-settings';
    this.act(this.api.command('PATCH', path, { expectedVersionNo: target?.versionNo ?? current.versionNo, startAt, endAt }),
      this.copy.receptionWindowSaved);
  }

  private validateReceptionWindow(scope: string, start: bigint | null, end: bigint | null): boolean {
    const invalidOrder = start !== null && end !== null && start >= end;
    const invalidStart = start === null || invalidOrder;
    const invalidEnd = end === null || invalidOrder;
    const error = invalidStart || invalidEnd ? { scope, start: invalidStart, end: invalidEnd } : null;
    this.receptionWindowError.set(error);
    return error === null;
  }

  protected saveInvitationPolicy(event: Event): void {
    event.preventDefault();
    const current = this.data();
    const decisionWindowSeconds = Number(this.decisionDays()) * 86400;
    const maximumActiveSeconds = Number(this.durationDays()) * 86400;
    if (!current || !Number.isSafeInteger(decisionWindowSeconds) || decisionWindowSeconds <= 0 ||
        !Number.isSafeInteger(maximumActiveSeconds) || maximumActiveSeconds <= 0) {
      this.failed.set(true);
      return;
    }
    this.act(this.api.command('PATCH', this.eventPath() + '/feedback-settings', {
      expectedVersionNo: current.versionNo,
      invitationPolicy: { enabled: this.invitesEnabled(), decisionWindowSeconds, maximumActiveSeconds },
    }), '閲覧招待の設定を更新しました。');
  }

  protected setNameMode(value: EventSettings['nameMode']): void {
    const settings = this.data();
    if (!settings) return;
    this.act(this.api.command('PATCH', this.eventPath() + '/feedback-settings', {
      expectedVersionNo: settings.versionNo, nameMode: value,
      ...(value === 'anonymous' ? { accountBindingAllowed: false } : {}),
    }), '回答者名の設定を更新しました。');
  }

  protected reviewEventReception(): void {
    if (this.busy() || this.receptionConflict()) return;
    this.reviewedReception.set(this.reviewingReception() ? null : this.data());
  }

  protected confirmEventReception(): void {
    const reviewed = this.reviewedReception();
    if (!reviewed || !this.reviewingReception() || this.busy()) return;
    this.reviewedReception.set(null);
    this.act(this.api.command('PATCH', this.eventPath() + '/feedback-settings', {
      expectedVersionNo: reviewed.versionNo, receptionStopped: !reviewed.settings.receptionStopped,
    }), this.receptionDateCopy().receptionChanged, undefined, true,
    error => {
      if (normalizeApiError(error).httpStatus !== 409) return;
      this.failed.set(false);
      this.receptionConflict.set(true);
    });
  }

  protected setEventSetting(name: keyof Pick<EventSettings, 'resultsStopped' | 'programPublished' | 'accountBindingAllowed'>, checked: boolean): void {
    const settings = this.data();
    if (!settings) return;
    this.act(this.api.command('PATCH', this.eventPath() + '/feedback-settings', {
      expectedVersionNo: settings.versionNo,
      [name]: checked,
    }), this.controls.settingsSaved);
  }

  protected checkProgramReadiness(): void {
    if (!this.data() || this.programFields()) return;
    this.programReadiness.set(null);
    this.act(this.api.read<ProgramReadiness>(this.eventPath() + '/program-readiness'),
      '', result => this.programReadiness.set(result), false,
      error => this.handleProgramError(error));
  }

  protected canPublishProgram(): boolean {
    const result = this.programReadiness();
    return result?.ready === true && result.expectedVersionNo === this.data()?.versionNo && !this.programFields();
  }

  protected publishReadyProgram(): void {
    const result = this.programReadiness();
    if (!result || !this.canPublishProgram()) return;
    this.act(this.api.command('PATCH', this.eventPath() + '/feedback-settings', {
      expectedVersionNo: result.expectedVersionNo, programPublished: true,
    }), this.copy.programPublished, undefined, true, error => {
      this.programReadiness.set(null);
      this.handleProgramError(error);
    });
  }

  protected hasProgramField(field: ProgramField | 'presenterNames'): boolean {
    return (this.programFields()?.fields ?? this.data()?.settings.publicFields ?? []).includes(field);
  }

  protected editProgramField(field: ProgramField | 'presenterNames', checked: boolean): void {
    const event = this.data();
    if (!event || this.busy() || field === 'presenterNames' && checked) return;
    const draft = this.programFields() ?? { versionNo: event.versionNo, fields: event.settings.publicFields };
    const fields = new Set(draft.fields);
    if (checked) fields.add(field);
    else fields.delete(field);
    this.programReadiness.set(null);
    this.programFields.set({ ...draft, fields: [...fields] });
  }

  protected saveProgramFields(event: Event): void {
    event.preventDefault();
    const draft = this.programFields();
    if (!draft) return;
    this.act(this.api.command<EventManagement>('PATCH', this.eventPath() + '/feedback-settings', {
      expectedVersionNo: draft.versionNo, publicFields: draft.fields,
    }), this.copy.programFieldsSaved, saved => {
      this.data.set(saved);
      this.programFields.set(null);
    }, false, error => this.handleProgramError(error));
  }

  protected loadPresentationResults(presentationId: string): void {
    const generation = ++this.presentationResultsGeneration;
    this.resultPresentationId.set(presentationId);
    this.presentationResults.set({ state: presentationId ? 'loading' : 'idle' });
    if (!presentationId) return;

    this.api.read<PresentationResults>(this.presentationResultsPath(presentationId))
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: settings => {
          if (generation === this.presentationResultsGeneration) this.presentationResults.set({ state: 'ready', settings });
        },
        error: () => {
          if (generation === this.presentationResultsGeneration) this.presentationResults.set({ state: 'failed' });
        },
      });
  }

  protected updatePresentationResults(): void {
    const id = this.resultPresentationId();
    const current = this.presentationResults();
    if (!id || current.state !== 'ready') return;

    const generation = this.presentationResultsGeneration;
    this.act(this.api.command<PresentationResults>('PATCH', this.presentationResultsPath(id), {
      expectedVersionNo: current.settings.versionNo,
      resultsStopped: !current.settings.resultsStopped,
    }), this.copy.presentationResultsSaved, settings => {
      if (generation === this.presentationResultsGeneration) this.presentationResults.set({ state: 'ready', settings });
    }, false, error => {
      if (generation !== this.presentationResultsGeneration) return;
      if (isAccessLost(error)) {
        this.presentationResults.set({ state: 'failed' });
      } else {
        this.loadPresentationResults(id);
      }
    });
  }

  private presentationResultsPath(presentationId: string): string {
    return 'presentations/' + aqSegment(presentationId) + '/feedback-settings';
  }

  private clearPresentationCreation(): void {
    this.newPresentationTitle.set('');
    this.presentationVenue.set('');
    this.presentationStart.set('');
    this.presentationEnd.set('');
  }

  protected createPresentation(event: Event): void {
    event.preventDefault();
    const schedule = aqPresentationSchedule(this.newPresentationTitle(), this.presentationVenue(),
      this.presentationStart(), this.presentationEnd());
    if (!schedule) {
      this.presentationFeedback.set('presentationInvalid');
      return;
    }
    this.act(this.api.command('POST', this.eventPath() + '/presentations', { schedule }), '', () => {
      this.presentationFeedback.set('presentationCreated');
      this.clearPresentationCreation();
    }, true, () => this.presentationFeedback.set('presentationFailed'));
  }

  protected handlePresentationGridAction({ actionId, row, trigger }: AppDataGridActionEvent<PresentationGridRow>): void {
    const current = this.presentationList().items().find(item => item.presentation.id === row.id
      && item.versionNo === row.versionNo);
    if (!current) return;
    if (actionId === 'open') {
      void this.router.navigate(['/aq/feedback', current.presentation.id]);
      return;
    }
    if (this.busy() || this.presentationEdit() || this.participantPresentation()) return;
    if (actionId === 'participants') this.openParticipantEditor(current.presentation, trigger);
    if (actionId === 'edit' || actionId === 'duplicate') this.beginPresentationEdit(current, trigger, actionId);
  }

  protected openParticipantEditor(presentation: Presentation['presentation'], trigger?: HTMLElement): void {
    const projectId = this.projectId();
    if (!this.data() || !projectId || this.busy() || this.presentationEdit() || this.participantPresentation()) return;
    this.participantTrigger = trigger ?? null;
    this.participantPresentation.set({ id: presentation.id, title: presentation.title, projectId });
  }

  protected closeParticipantEditor(restoreFocus = true): void {
    const trigger = this.participantTrigger;
    this.participantTrigger = null;
    this.participantPresentation.set(null);
    if (restoreFocus && trigger) {
      afterNextRender(() => {
        const destination = trigger.isConnected ? trigger : this.presentationHeading()?.nativeElement;
        destination?.focus();
      }, { injector: this.injector });
    }
  }

  protected participantAssignmentsSaved(): void {
    this.programReadiness.set(null);
    this.reloadPresentationLists(false);
  }

  protected beginPresentationEdit(source: Presentation, trigger?: HTMLElement, mode: PresentationEdit['mode'] = 'edit'): void {
    if (this.busy() || !utcDateTime(source.presentation.startAt) || !utcDateTime(source.presentation.endAt)) return;
    if (trigger) this.presentationEditTrigger = trigger;
    const { title, venue, startAt, endAt } = source.presentation;
    const duplicateTitle = title + this.copy.presentationDuplicateSuffix;
    this.presentationConflict.set(false);
    this.presentationEdit.set({ source, mode,
      title: mode === 'duplicate' && duplicateTitle.length <= 200 ? duplicateTitle : title,
      venue: venue ?? '', start: utcDateTime(startAt), end: utcDateTime(endAt) });
    afterNextRender(() => this.presentationEditTitle()?.nativeElement.focus(), { injector: this.injector });
  }

  protected updatePresentationEdit(field: 'title' | 'venue' | 'start' | 'end', value: string): void {
    this.presentationEdit.update(edit => edit && { ...edit, [field]: value });
  }

  protected cancelPresentationEdit(restoreFocus = false): void {
    const trigger = this.presentationEditTrigger;
    this.presentationEditTrigger = null;
    this.presentationEdit.set(null);
    this.presentationConflict.set(false);
    if (restoreFocus) {
      afterNextRender(() => {
        const destination = trigger?.isConnected ? trigger : this.presentationHeading()?.nativeElement;
        destination?.focus();
      }, { injector: this.injector });
    }
  }

  protected reloadPresentationEdit(): void {
    const edit = this.presentationEdit();
    if (!edit || edit.mode !== 'edit') return;
    const id = edit.source.presentation.id;
    this.act(this.api.read<Presentation>(this.presentationPath(id)), '', result => {
      this.presentationFeedback.set('presentationReloaded');
      this.replacePresentation(result);
      this.beginPresentationEdit(result);
    }, false, error => this.handlePresentationEditError(error));
  }

  protected savePresentationEdit(event: Event): void {
    event.preventDefault();
    const edit = this.presentationEdit();
    if (!edit || this.busy() || this.presentationConflict()) return;
    const { id, startAt, endAt } = edit.source.presentation;
    const title = edit.title.trim();
    const venue = edit.venue.trim();
    const unchangedStart = edit.start === utcDateTime(startAt);
    const unchangedEnd = edit.end === utcDateTime(endAt);
    const start = new Date(unchangedStart ? startAt : edit.start + 'Z');
    const end = new Date(unchangedEnd ? endAt : edit.end + 'Z');
    if (!title || title.length > 200 || venue.length > 300 || !(start < end)) {
      this.failed.set(true);
      this.presentationFeedback.set('presentationInvalid');
      return;
    }
    const schedule = {
      title, venue: venue || null,
      startAt: unchangedStart ? startAt : start.toISOString(),
      endAt: unchangedEnd ? endAt : end.toISOString(),
    };
    const duplicate = edit.mode === 'duplicate';
    const request = duplicate
      ? this.api.command<Presentation>('POST', this.eventPath() + '/presentations', { schedule })
      : this.api.command<Presentation>('PATCH', this.presentationPath(id), { expectedVersionNo: edit.source.versionNo, schedule });
    this.act(request, '', () => {
      this.presentationFeedback.set(duplicate ? 'presentationDuplicated' : 'presentationSaved');
      this.cancelPresentationEdit();
      this.programReadiness.set(null);
      this.reloadPresentationLists();
    }, false, error => this.handlePresentationEditError(error, !duplicate));
  }

  private presentationPath(id: string): string {
    return this.eventPath() + '/presentations/' + aqSegment(id);
  }

  private replacePresentation(item: Presentation): void {
    const replace = (rows: Presentation[]) => rows.map(row => row.presentation.id === item.presentation.id ? item : row);
    this.presentations.items.update(replace);
    this.presentationSearchResults.items.update(replace);
  }

  private reloadPresentationLists(restoreFocus = true): void {
    this.resetSelectedQr();
    this.presentations.loadFirst(this.api.read<Page<Presentation>>(this.eventPath() + '/presentations'),
      this.destroyRef, () => this.failed.set(true));
    if (this.data() && this.presentationSearch()) this.loadPresentationSearch();
    else this.loadPresentationResults('');
    if (restoreFocus) afterNextRender(() => this.presentationHeading()?.nativeElement.focus(), { injector: this.injector });
  }

  private handlePresentationEditError(error: unknown, edit = true): void {
    if (isAccessLost(error)) {
      this.clearEventAccess();
      return;
    }
    const { httpStatus } = normalizeApiError(error);
    if (edit && httpStatus === 409) this.presentationConflict.set(true);
    this.presentationFeedback.set('presentationFailed');
  }

  protected rotateProgram(): void {
    const current = this.data();
    if (!current) return;
    this.act(this.api.command<{ entryRef: string }>('POST', this.eventPath() + '/program-code/rotate', {
      expectedVersionNo: current.versionNo,
    }), this.controls.programLinkIssued, result => this.programCode.set(result.entryRef));
  }

  protected selectCampaign(id: string): void {
    this.campaignId.set(id);
    this.selectTarget('');
    this.targetPresentation.set('');
    this.commonVersion.set('');
    const campaign = this.campaigns.items().find(item => item.id === id);
    if (campaign) this.selectForm(campaign.formDefinitionId);
    this.reloadTargets(id);
  }

  protected selectTarget(id: string): void {
    if (id === this.targetId()) return;
    if (this.receptionWindowError()?.scope === this.targetId()) this.receptionWindowError.set(null);
    this.targetId.set(id);
    if (this.editingKind() === 'target') this.editQuestions('common');
  }

  protected onEventBranchPublished(): void {
    this.outcome.set(this.i18n.locale() === 'ja' ? 'レビュー済みの分岐を公開しました。' : 'Reviewed branching was published.');
    this.reloadTargets(this.campaignId());
  }

  protected onEventHeaderPublished(targetId: string, result: { targetVersionNo: number; headerImageRef?: string }): void {
    if (this.targetId() !== targetId) return;
    this.targets.items.update(targets => targets.map(target => target.id === targetId
      ? { ...target, versionNo: result.targetVersionNo } : target));
    this.outcome.set(this.i18n.locale() === 'ja'
      ? (result.headerImageRef ? 'ヘッダー画像を公開しました。' : 'ヘッダー画像の公開を取り消しました。')
      : (result.headerImageRef ? 'The header image was published.' : 'Public delivery of the header image was revoked.'));
  }

  private reloadTargets(id: string): void {
    this.resetSelectedQr();
    this.resetRollout();
    this.incompatibleTargetPublication.set(false);
    const generation = ++this.targetGeneration;
    const selected = this.targetId();
    this.targets.reset();
    this.targetId.set('');
    if (!id) return;
    this.readPageWithSelected<Target>(this.targetsPath(id), selected, 'survey-targets/', target => target.campaignId === id)
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: page => {
          if (generation !== this.targetGeneration) return;
          this.targets.replace(page);
          if (page.items.some(target => target.id === selected)) this.targetId.set(selected);
          else if (this.editingKind() === 'target') this.editQuestions('common');
        },
        error: error => {
          if (generation !== this.targetGeneration) return;
          if (isAccessLost(error)) this.resetRollout(true);
          if (this.editingKind() === 'target') this.editQuestions('common');
          this.failed.set(true);
        },
      });
  }

  private readRolloutDraft(scope: string | null): RolloutDraft {
    if (!scope) return emptyRolloutDraft;
    try {
      const raw = sessionStorage.getItem(ROLLOUT_DRAFT_STORAGE);
      if (!raw || raw.length > 16_384) return emptyRolloutDraft;
      const saved: { scope?: unknown; versionId?: unknown; targetIds?: unknown } | null = JSON.parse(raw);
      if (saved?.scope === scope && typeof saved.versionId === 'string' && saved.versionId.length <= 128
        && Array.isArray(saved.targetIds) && saved.targetIds.length <= COMMON_ROLLOUT_TARGET_LIMIT
        && saved.targetIds.every((id: unknown) => typeof id === 'string' && id.length > 0 && id.length <= 128)
        && new Set(saved.targetIds).size === saved.targetIds.length) {
        return { versionId: saved.versionId, targetIds: saved.targetIds };
      }
    } catch {
      // Storage can be unavailable or contain invalid data. Keep the selection in memory in that case.
    }
    return emptyRolloutDraft;
  }

  private updateRolloutDraft(draft: RolloutDraft): void {
    this.rolloutReview.set(null);
    this.rolloutDraft.set(draft);
    const scope = this.rolloutScope();
    if (!scope) return;
    try {
      if (draft.versionId || draft.targetIds.length) {
        sessionStorage.setItem(ROLLOUT_DRAFT_STORAGE, JSON.stringify({ scope, ...draft }));
      } else {
        sessionStorage.removeItem(ROLLOUT_DRAFT_STORAGE);
      }
    } catch {
      // The current in-memory selection remains usable.
    }
  }

  private resetRollout(forget = false): void {
    ++this.rolloutGeneration;
    this.rolloutReview.set(null);
    this.rolloutDraft.set(forget ? emptyRolloutDraft : this.readRolloutDraft(this.rolloutScope()));
    if (forget) {
      try { sessionStorage.removeItem(ROLLOUT_DRAFT_STORAGE); } catch { /* Storage is optional. */ }
    }
  }

  protected clearRolloutSelection(): void {
    this.resetRollout(true);
  }

  protected selectRolloutVersion(id: string): void {
    if (id && !this.rolloutVersions().some(version => version.id === id)) return;
    this.updateRolloutDraft({ ...this.rolloutDraft(), versionId: id });
  }

  protected toggleRolloutTarget(id: string, selected: boolean): void {
    if (!this.rolloutTargets().some(target => target.id === id)) return;
    const draft = this.rolloutDraft();
    const ids = draft.targetIds;
    const targetIds = selected
      ? ids.includes(id) || ids.length >= COMMON_ROLLOUT_TARGET_LIMIT ? ids : [...ids, id]
      : ids.filter(candidate => candidate !== id);
    this.updateRolloutDraft({ ...draft, targetIds });
  }

  protected reviewRollout(): void {
    if (this.busy() || !this.canReviewRollout()) return;
    const campaign = this.campaignId();
    const generation = this.rolloutGeneration;
    const scope = this.rolloutScope();
    const commonVersionId = this.rolloutVersion();
    const targetIds = this.rolloutTargetIds();
    this.rolloutReview.set(null);
    this.act(this.api.command<CommonRolloutReview>('POST', this.rolloutPath(campaign) + '/preview',
      { commonVersionId, targetIds }), '', review => {
      if (!this.canReviewRollout() || this.rolloutVersion() !== commonVersionId || this.rolloutTargetIds() !== targetIds) return;
      if (review.commonVersionId !== commonVersionId || review.targets.length !== targetIds.length ||
          !review.targets.every((target, index) => target.targetId === targetIds[index])) {
        this.failed.set(true);
        return;
      }
      this.rolloutReview.set(review);
    }, false, error => this.handleProgramError(error), () => generation === this.rolloutGeneration && this.rolloutScope() === scope);
  }

  protected confirmRollout(): void {
    const review = this.rolloutReview();
    if (this.busy() || !review || !this.canReviewRollout()) return;
    const campaign = this.campaignId();
    const generation = this.rolloutGeneration;
    const scope = this.rolloutScope();
    this.rolloutReview.set(null);
    this.act(this.api.command('POST', this.rolloutPath(campaign) + '/confirm', {
      commonVersionId: review.commonVersionId,
      targets: review.targets.map(({ targetId, targetVersionNo, currentCommonVersionId }) =>
        ({ targetId, targetVersionNo, currentCommonVersionId })),
    }), this.rolloutCopy().success, () => {
      this.resetRollout(true);
      this.reloadTargets(campaign);
    }, false, error => {
      this.handleProgramError(error);
      if (normalizeApiError(error).httpStatus === 409) this.reloadTargets(campaign);
    }, () => generation === this.rolloutGeneration && this.rolloutScope() === scope);
  }

  private rolloutPath(campaign: string): string {
    return 'survey-campaigns/' + aqSegment(campaign) + '/common-version-rollout';
  }

  protected targetsPath(id: string): string {
    return 'survey-campaigns/' + aqSegment(id) + '/targets';
  }

  private readPageWithSelected<T extends { id: string }>(path: string, selected: string, resourcePath: string,
                                                         belongsToScope: (item: T) => boolean): Observable<Page<T>> {
    return this.api.read<Page<T>>(path).pipe(switchMap(page => {
      if (!selected || page.items.some(item => item.id === selected)) return of(page);
      return this.api.read<T>(resourcePath + aqSegment(selected)).pipe(
        map(item => item.id === selected && belongsToScope(item) ? { ...page, items: [...page.items, item] } : page),
        catchError(error => {
          if (isAccessLost(error)) return of(page);
          throw error;
        }),
      );
    }));
  }

  protected downloadProgramQr(format: 'png' | 'svg' | 'pdf', layout?: string): void {
    if (!this.data()?.settings.programPublished) return;
    const params: Record<string, string> = { format };
    if (format === 'pdf' && layout === 'poster') params['layout'] = layout;
    this.act(this.api.download(this.eventPath() + '/program-code/qr-export', params),
      this.copy.programQrSaved, blob => this.saveQrBlob(blob, 'event-program-qr.' + format), false);
  }

  protected download(format: 'pdf' | 'png' | 'svg', layout?: string): void {
    const campaign = this.campaignId();
    const targetId = this.targetId();
    if (!campaign || (format !== 'pdf' && !this.selectedTarget())) return;
    const params: Record<string, string> = format === 'pdf' ? { format } : { format, targetId };
    if (format === 'pdf' && layout === 'poster') params['layout'] = layout;
    this.act(this.api.download('survey-campaigns/' + aqSegment(campaign) + '/qr-export', params),
      { qrExport: 'downloaded' }, blob => this.saveQrBlob(blob, 'presentation-qr.' + format), false);
  }

  protected selectQrTarget(id: string, checked: boolean): void {
    if (this.busy() || this.targets.loading() || this.selectedQrReview() ||
        !this.selectedQrTargets().some(entry => entry.target.id === id)) return;
    const selected = this.selectedQrIds();
    if (!checked) this.selectedQrIds.set(selected.filter(item => item !== id));
    else if (!selected.includes(id) && selected.length < SELECTED_QR_LIMIT) this.selectedQrIds.set([...selected, id]);
  }

  protected reviewSelectedQr(layout: string): void {
    const entries = this.selectedQrEntries();
    if (this.busy() || this.targets.loading() || !entries.length || entries.length !== this.selectedQrIds().length ||
        (layout !== 'compact' && layout !== 'poster')) return;
    this.selectedQrReview.set({ campaignId: this.campaignId(), layout, entries });
  }

  protected confirmSelectedQr(): void {
    const review = this.selectedQrReview();
    if (!review || this.busy() || this.targets.loading() || !this.selectedQrReviewIsCurrent()) return;
    const generation = this.selectedQrGeneration;
    this.selectedQrReview.set(null);
    const path = 'survey-campaigns/' + aqSegment(review.campaignId) + '/qr-export/selected';
    this.act(this.api.download(path, { targetIds: review.entries.map(entry => entry.target.id), layout: review.layout }),
      '', blob => {
        if (generation !== this.selectedQrGeneration) return;
        this.saveQrBlob(blob, 'selected-presentation-qr.pdf');
        this.outcome.set({ qrExport: 'saved' });
      }, false, error => {
        if (generation === this.selectedQrGeneration && isAccessLost(error)) this.resetSelectedQr();
      });
  }

  private resetSelectedQr(): void {
    ++this.selectedQrGeneration;
    this.selectedQrIds.set([]);
    this.selectedQrReview.set(null);
  }

  private saveQrBlob(blob: Blob, fileName: string): void {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  protected approve(approval: Approval): void {
    this.act(this.api.command('POST', 'feedback-invitations/' + aqSegment(approval.invitation.id) + '/approve', {
      expectedVersionNo: approval.invitation.versionNo,
    }), '閲覧招待を承認しました。');
  }

  protected upload(event: Event): void {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const body = new FormData();
    body.append('file', file);
    this.preview.set(null);
    this.act(this.api.command<Preview>('POST', this.eventPath() + '/presentations/import-preview', body),
      'プレビューを作成しました。', result => {
        this.previewKey = createCryptographicUuid();
        this.preview.set(result);
      }, false);
  }

  protected commitImport(): void {
    const preview = this.preview();
    if (!preview?.expectedSourceVersions?.length || preview.diagnostics.length || !preview.proposedAssignments.length) return;
    const confirmedAssignments = preview.proposedAssignments.map(row => row.personRef
      ? { row: row.row, assignment: { role: row.role, personRef: row.personRef } }
      : { row: row.row, pendingPresenter: { pendingRosterRef: row.pendingRosterRef } });
    this.act(this.api.command('POST', this.eventPath() + '/presentations/import-commit', {
      previewRef: preview.previewRef,
      confirmedAssignments,
      expectedSourceVersions: preview.expectedSourceVersions,
    }, this.previewKey), '名簿を取り込みました。', () => this.preview.set(null));
  }

  protected selectFormTemplate(value: string): void {
    this.eventLibraryTemplate.set(null);
    this.standardTemplateVersion.set(value);
  }

  protected createForm(event: Event): void {
    event.preventDefault();
    const title = this.formTitle().trim();
    const owner = this.formCreateOwners().find(item => item.scopeType === this.formCreateScope()) ?? this.formCreateOwners()[0];
    const template = this.standardTemplateVersion();
    const description = this.formDescription().trim();
    if (!title || !owner || description.length > this.formDescriptionLimit) return;
    const library = template === 'library' ? this.eventLibraryTemplate() : null;
    if (template === 'library' && (!library || !this.catalogueWorkspace())) return;
    const base = surveyFormCreateBody(owner.scopeType, owner.scopeId, title, library ? undefined : template, description);
    let request: typeof base & { template?: AqEventTemplateChoice & { intentId: string } } = base;
    if (library) {
      const fingerprint = JSON.stringify([this.id, base, library]);
      if (this.eventTemplateIntent?.fingerprint !== fingerprint) {
        this.eventTemplateIntent = { fingerprint, intentId: createCryptographicUuid() };
      }
      request = { ...base, template: { ...library, intentId: this.eventTemplateIntent.intentId } };
    }
    this.act(this.api.command<{ id: string; versionNo: number }>('POST', 'forms', request), this.controls.commonFormAdded, created => {
      this.formTitle.set('');
      this.formDescription.set('');
      this.selectFormTemplate('');
      this.eventTemplateIntent = undefined;
      if (template) {
        this.forms.replace({
          items: [...this.forms.items().filter(form => form.id !== created.id), { id: created.id, title, versionNo: created.versionNo, description: request.description }],
          nextCursor: this.forms.nextCursor(),
        });
      }
      this.selectForm(created.id);
      if (template) this.loadQuestionDraft();
    }, !template);
  }

  protected selectForm(id: string): void {
    this.resetRollout();
    const generation = ++this.formGeneration;
    this.copyFormTitle.set(null);
    this.loadedCommonVersionId.set('');
    if (id !== this.formId()) this.commonVersion.set('');
    this.formId.set(id);
    this.clearQuestionDraft();
    this.versions.reset();
    this.questionComparisonSource.set(null);
    this.resetQuestionHistory([]);
    this.previousFields.set([]);
    this.compatibleCorrection.set(false);
    this.editingKind.set('common');
    if (!id) return;
    this.api.read<Page<QuestionVersion>>(this.versionsPath(id))
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: page => {
          if (generation === this.formGeneration) this.versions.replace(page);
        },
        error: error => {
          if (generation !== this.formGeneration) return;
          if (isAccessLost(error)) this.resetRollout(true);
          this.failed.set(true);
        },
      });
  }

  protected versionsPath(id: string): string {
    return 'forms/' + aqSegment(id) + '/versions';
  }

  protected loadVersion(id: string): void {
    const form = this.formId();
    this.copyFormTitle.set(null);
    this.loadedCommonVersionId.set('');
    const selectedVersion = this.versions.items().find(item => item.id === id && item.state === 'published');
    if (!form || !selectedVersion) return;
    const formGeneration = this.formGeneration;
    this.cancelQuestionAutosave();
    this.act(this.api.read<{ fields: SurveyField[] }>('forms/' + aqSegment(form) + '/versions/' + aqSegment(id)),
      this.controls.versionLoaded, version => {
        if (formGeneration !== this.formGeneration) return;
        this.loadedCommonVersionId.set(id);
        this.editingKind.set('common');
        this.resetQuestionHistory(version.fields);
        this.previousFields.set(version.fields);
        const summary = this.versions.items().find(item => item.id === id);
        if (summary) this.questionComparisonSource.set({ id: summary.id, versionNo: summary.versionNo, fields: version.fields });
        this.compatibleCorrection.set(false);
        if (this.questionDraftRevision > 0) this.markDraftEdited(false);
      }, false);
  }

  protected duplicateForm(event: Event): void {
    event.preventDefault();
    const title = this.copyFormTitle()?.trim();
    const scopeId = this.projectId();
    const formId = this.formId();
    const versionId = this.loadedCommonVersionId();
    if (!title || title.length > 200 || !scopeId || !formId || this.editingKind() !== 'common' ||
        !this.versions.items().some(version => version.id === versionId && version.state === 'published')) return;

    this.act(this.api.command<{ id: string; versionNo: number }>('POST', 'forms', {
      owner: { scopeType: 'project', scopeId }, purpose: 'survey', title, copyFrom: { formId, versionId },
    }), this.copy.formDuplicated, created => {
      this.forms.replace({
        items: [...this.forms.items().filter(form => form.id !== created.id), { id: created.id, title, versionNo: created.versionNo }],
        nextCursor: this.forms.nextCursor(),
      });
      this.selectForm(created.id);
      this.loadQuestionDraft();
    }, false);
  }

  protected selectEventQuestion(key: string): void {
    this.eventQuestionKey.set(key);
    this.eventSectionKey.set(undefined);
  }

  protected focusEventQuestion(key: string): void {
    this.selectEventQuestion(key);
    this.eventQuestionCards().find(card => card.field().fieldKey === key)?.focus();
  }

  protected openEventProperties(key: string): void {
    this.selectEventQuestion(key);
    this.showEventProperties();
  }

  protected selectEventSection(key: string): void {
    this.eventSectionKey.set(key);
  }

  protected focusEventSection(key: string): void {
    this.selectEventSection(key);
    this.eventSectionCards().find(card => card.section().sectionKey === key)?.focus();
  }

  protected openEventSection(key: string): void {
    this.selectEventSection(key);
    this.showEventProperties();
  }

  private showEventProperties(): void {
    this.eventPropertiesOpen.set(true);
    afterNextRender(() => this.eventInspector()?.focus(), { injector: this.injector });
  }

  protected returnFromEventProperties(kind: 'question' | 'section', key: string): void {
    this.eventPropertiesOpen.set(false);
    afterNextRender(() => {
      if (kind === 'question') this.focusEventQuestion(key);
      else this.focusEventSection(key);
    }, { injector: this.injector });
  }

  protected dismissEventProperties(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.isComposing || !this.eventPropertiesOpen()) return;
    event.preventDefault();
    const section = this.eventActiveSection();
    const question = this.eventActiveQuestion()?.field;
    if (section) this.returnFromEventProperties('section', section.sectionKey);
    else if (question) this.returnFromEventProperties('question', question.fieldKey);
  }

  protected addEventSection(): void {
    const sections = this.eventSections();
    if (sections.length >= 200) return;
    const section = { sectionKey: createCryptographicUuid(), label: '' };
    if (this.updateEventDraft(this.fields(), [...sections, section])) {
      afterNextRender(() => {
        this.eventSectionCards().find(card => card.section().sectionKey === section.sectionKey)?.focusLabel();
      }, { injector: this.injector });
    }
  }

  protected renameEventSection(section: SurveySection, label: string): void {
    this.updateEventSection({ ...section, label });
  }

  protected translateEventSection(section: SurveySection, language: AppLocale, label: string): void {
    this.updateEventSection({ ...section, labelTranslations: updateLabelTranslation(section.labelTranslations, language, label) });
  }

  private updateEventSection(section: SurveySection): void {
    const sections = this.eventSections().map(item => item.sectionKey === section.sectionKey ? section : item);
    const fields = this.fields().map(field => field.constraints?.section?.sectionKey === section.sectionKey
      ? { ...field, constraints: { ...field.constraints, section } } : field);
    this.updateEventDraft(fields, sections);
  }

  protected moveEventSection(index: number, { offset, trigger, opposite }: AqDraftMove): void {
    const sections = reordered(this.eventSections(), index, index + offset);
    if (this.updateEventDraft(orderDraftQuestionsBySection(this.fields(), sections), sections)) {
      restoreReorderFocus(trigger, opposite, this.injector);
    }
  }

  protected eventSectionHasPendingDeletion(key: string): boolean {
    return this.draftQuestions.some(({ field }) => field.constraints?.section?.sectionKey === key &&
      !this.fields().some(current => current.fieldKey === field.fieldKey));
  }

  protected removeEventSection(key: string): void {
    if (this.eventSectionKeysInUse().has(key) || this.eventSectionHasPendingDeletion(key)) return;
    const sections = this.eventSections();
    const index = sections.findIndex(section => section.sectionKey === key);
    if (index < 0 || !this.updateEventDraft(this.fields(), sections.filter(section => section.sectionKey !== key))) return;
    const neighbor = sections[index + 1] ?? sections[index - 1];
    afterNextRender(() => {
      if (neighbor) this.focusEventSection(neighbor.sectionKey);
      else this.eventAddSectionButton()?.nativeElement.focus();
    }, { injector: this.injector });
  }

  protected assignEventQuestionSection(field: SurveyField, key: string): void {
    const sections = this.eventSections();
    const section = sections.find(item => item.sectionKey === key);
    if (sameSection(field.constraints?.section, section)) return;
    this.updateQuestions(fields => {
      const constraints = { ...field.constraints, section };
      if (!section) delete constraints.section;
      const moved = { ...field, constraints: Object.keys(constraints).length ? constraints : undefined };
      return orderDraftQuestionsBySection([...fields.filter(item => item.fieldKey !== field.fieldKey), moved], sections);
    });
  }

  protected insertEventQuestionAfter(key: string, input: HTMLInputElement): void {
    this.eventInsertionAfter.set(key);
    input.focus();
  }

  protected addField(event: Event): void {
    event.preventDefault();
    if (this.busy() || this.eventQuestionLimitReached()) return;
    const label = this.questionLabel().trim();
    const type = this.questionKind();
    const options = this.options().split('\n').map(value => value.trim()).filter(Boolean);
    const choice = type === 'singleChoice' || type === 'multipleChoice';
    if (!label || (choice && options.length === 0)) {
      this.failed.set(true);
      return;
    }
    const field: SurveyField = {
      fieldKey: createCryptographicUuid(), label, type, required: this.questionRequired(),
      ...(choice ? { options: options.map(value => ({ optionKey: createCryptographicUuid(), label: value })) } : {}),
      ...(type === 'scale' ? { constraints: { minimum: 1, maximum: 5, step: 1 } } : {}),
    };
    this.updateQuestions(fields => {
      const index = fields.findIndex(item => item.fieldKey === this.eventInsertionAfter());
      if (index < 0) return orderDraftQuestionsBySection([...fields, field], this.eventSections());
      const section = fields[index].constraints?.section;
      const inserted = section ? { ...field, constraints: { ...field.constraints, section } } : field;
      return [...fields.slice(0, index + 1), inserted, ...fields.slice(index + 1)];
    });
    this.eventInsertionAfter.set(undefined);
    this.questionLabel.set('');
    this.options.set('');
  }

  protected renameField(key: string, label: string): void {
    this.updateQuestions(items => items.map(item =>
      item.fieldKey === key && item.label !== label ? { ...item, label } : item));
  }

  protected setQuestionSetting(fieldKey: string, change: AqQuestionSettingChange): void {
    if (this.busy()) return;
    this.updateQuestions(fields => fields.map(field => field.fieldKey === fieldKey ? applyQuestionSetting(field, change) : field));
  }

  protected translateField(key: string, locale: AppLocale, label: string): void {
    if (this.busy()) return;
    this.updateQuestions(fields => fields.map(field =>
      field.fieldKey === key ? updateQuestionLabelTranslation(field, locale, label) : field));
  }

  protected setChoiceOrder(key: string, enabled: boolean): void {
    if (this.busy()) return;
    this.updateQuestions(fields => fields.map(field => {
      if (field.fieldKey !== key || !this.isChoiceField(field)) return field;
      const constraints = { ...field.constraints };
      if (enabled) constraints.choiceOrderVersion = currentSurveyOrderAlgorithmVersion;
      else delete constraints.choiceOrderVersion;
      return { ...field, constraints: Object.keys(constraints).length ? constraints : undefined };
    }));
  }

  protected duplicateField(key: string): void {
    if (this.busy() || this.eventQuestionLimitReached()) return;
    this.updateQuestions(fields => duplicateSurveyQuestion(fields, key));
  }

  protected renameOption(fieldKey: string, optionKey: string, label: string): void {
    this.updateOptions(fieldKey, options =>
      options.map(option => option.optionKey === optionKey && option.label !== label ? { ...option, label } : option));
  }

  protected translateOption(fieldKey: string, optionKey: string, locale: AppLocale, label: string): void {
    this.updateOptions(fieldKey, options => options.map(option => option.optionKey === optionKey ? {
      ...option, labelTranslations: updateLabelTranslation(option.labelTranslations, locale, label),
    } : option));
  }

  protected isChoiceField(field: SurveyField): boolean {
    return field.type === 'singleChoice' || field.type === 'multipleChoice';
  }

  protected addOption(fieldKey: string): void {
    this.updateOptions(fieldKey, options => options.length < 100
      ? [...options, { optionKey: createCryptographicUuid(), label: '' }] : options);
  }

  protected canRemoveOption(field: SurveyField): boolean {
    const remaining = (field.options?.length ?? 0) - 1;
    return remaining >= Math.max(1, field.constraints?.minChoices ?? 0, field.constraints?.maxChoices ?? 0);
  }

  protected removeOption(fieldKey: string, optionKey: string): void {
    this.updateOptions(fieldKey, (options, field) => this.canRemoveOption(field)
      ? options.filter(option => option.optionKey !== optionKey) : options);
  }

  protected moveOption(fieldKey: string, optionKey: string, offset: -1 | 1,
                       trigger: HTMLButtonElement, opposite: HTMLButtonElement): void {
    this.updateOptions(fieldKey, options => {
      const index = options.findIndex(option => option.optionKey === optionKey);
      return reordered(options, index, index + offset);
    });
    restoreReorderFocus(trigger, opposite, this.injector);
  }

  protected dropOption(fieldKey: string,
                       event: CdkDragDrop<NonNullable<SurveyField['options']>, NonNullable<SurveyField['options']>, string>): void {
    if (event.previousContainer !== event.container) return;
    this.updateOptions(fieldKey, options =>
      reordered(options, options.findIndex(option => option.optionKey === event.item.data), event.currentIndex));
  }

  private updateOptions(fieldKey: string, update: (options: NonNullable<SurveyField['options']>, field: SurveyField) =>
    NonNullable<SurveyField['options']>): void {
    if (this.busy()) return;
    this.updateQuestions(fields => fields.map(field => {
      if (field.fieldKey !== fieldKey || !this.isChoiceField(field)) return field;
      const current = field.options ?? [];
      const next = update(current, field);
      return next.length === current.length && next.every((option, index) => option === current[index])
        ? field : { ...field, options: next };
    }));
  }

  protected removeField(key: string): void {
    if (this.eventReferencedQuestions().has(key)) return;
    const fields = this.fields();
    const index = fields.findIndex(field => field.fieldKey === key);
    if (index < 0 || !this.updateEventDraft(fields.filter(field => field.fieldKey !== key))) return;
    const neighbor = fields[index + 1] ?? fields[index - 1];
    afterNextRender(() => {
      if (neighbor) this.focusEventQuestion(neighbor.fieldKey);
      else this.eventAddSectionButton()?.nativeElement.focus();
    }, { injector: this.injector });
  }

  protected canMoveEventQuestion(from: number, destination: number): boolean {
    return canMoveDraftQuestion(this.fields(), from, destination);
  }

  protected moveField(key: string, offset: -1 | 1, trigger: HTMLButtonElement, opposite: HTMLButtonElement): void {
    const fields = this.fields();
    const index = fields.findIndex(item => item.fieldKey === key);
    if (this.canMoveEventQuestion(index, index + offset) &&
        this.updateEventDraft(reordered(fields, index, index + offset))) {
      restoreReorderFocus(trigger, opposite, this.injector);
    }
  }

  protected dropField(event: CdkDragDrop<SurveyField[], SurveyField[], string>): void {
    if (event.previousContainer !== event.container) return;
    const fields = this.fields();
    const index = fields.findIndex(item => item.fieldKey === event.item.data);
    if (this.canMoveEventQuestion(index, event.currentIndex)) {
      this.updateEventDraft(reordered(fields, index, event.currentIndex));
    }
  }

  protected undoQuestionEdit(): void {
    const undo = this.questionUndo();
    const previous = undo.at(-1);
    if (this.busy() || !previous) return;
    this.questionRedo.update(redo => [...redo, { fields: this.fields(), sections: this.eventSections() }]);
    this.questionUndo.set(undo.slice(0, -1));
    this.applyEventDraft(previous);
    this.markDraftEdited();
  }

  protected redoQuestionEdit(): void {
    const redo = this.questionRedo();
    const next = redo.at(-1);
    if (this.busy() || !next) return;
    this.questionUndo.update(undo => [...undo, { fields: this.fields(), sections: this.eventSections() }]);
    this.questionRedo.set(redo.slice(0, -1));
    this.applyEventDraft(next);
    this.markDraftEdited();
  }

  private updateQuestions(update: (fields: SurveyField[]) => SurveyField[]): void {
    if (!this.busy()) this.updateEventDraft(update(this.fields()));
  }

  private updateEventDraft(fields: SurveyField[], sections = this.eventSections()): boolean {
    if (this.busy()) return false;
    const current = { fields: this.fields(), sections: this.eventSections() };
    if (fields.length === current.fields.length && fields.every((field, index) => field === current.fields[index]) &&
        sameSections(sections, current.sections)) return false;
    this.questionUndo.update(undo => [...undo.slice(-(QUESTION_HISTORY_LIMIT - 1)), current]);
    this.questionRedo.set([]);
    this.applyEventDraft({ fields, sections });
    this.markDraftEdited();
    return true;
  }

  private applyEventDraft({ fields, sections }: EventDraftContent): void {
    this.fields.set(fields);
    this.eventSections.set(sections);
  }

  private markDraftEdited(autosave = true): void {
    this.incompatibleTargetPublication.set(false);
    const status = this.questionDraftStatus();
    if (status === 'conflict' || status === 'failed') return;
    this.questionDraftStatus.set('unsaved');
    if (autosave && this.questionDraftRevision > 0 && !this.draftThemeChanged())
      this.scheduleQuestionAutosave();
  }

  protected editDraftTheme(preset: DraftThemeSelection): void {
    if (this.busy() || this.editingKind() !== 'target' || preset === this.draftThemePreset()) return;
    if (preset !== '' && preset !== 'custom' && !Object.hasOwn(aqBuiltInThemes, preset)) return;
    this.cancelQuestionAutosave();
    if (preset === 'custom' && !this.savedDraftCustomTheme) {
      const current = this.draftThemePreview();
      this.draftCustomTheme.set({ ...(current ?? aqBuiltInThemes.standard), mode: 'light' });
    }
    this.draftThemePreset.set(preset);
    this.markDraftEdited(false);
  }

  protected editCustomDraftTheme<K extends keyof CustomDraftTheme>(key: K, value: CustomDraftTheme[K]): void {
    if (this.busy() || this.draftThemePreset() !== 'custom' || this.draftCustomTheme()[key] === value) return;
    this.cancelQuestionAutosave();
    this.draftCustomTheme.update(theme => ({ ...theme, [key]: value }));
    this.markDraftEdited(false);
  }

  protected conflictThemeChanged(current: QuestionDraft): boolean {
    if (this.editingKind() !== 'target') return false;
    const saved = current.customTheme ? 'custom' : current.publicThemePreset ?? '';
    return saved !== this.draftThemePreset() || (saved === 'custom' && this.customThemesDiffer(current.customTheme));
  }

  private customThemesDiffer(other?: CustomDraftTheme): boolean {
    return !other || this.customThemeColors.some(role =>
      this.draftCustomTheme()[role].toUpperCase() !== other[role].toUpperCase()) ||
      this.draftCustomTheme().mode !== other.mode || this.draftCustomTheme().font !== other.font ||
      this.draftCustomTheme().radius !== other.radius || this.draftCustomTheme().spacing !== other.spacing;
  }

  private draftThemeChanged(): boolean {
    return this.draftThemePreset() !== this.savedDraftThemePreset ||
      (this.draftThemePreset() === 'custom' && this.customThemesDiffer(this.savedDraftCustomTheme));
  }

  private scheduleQuestionAutosave(): void {
    this.cancelQuestionAutosave();
    this.questionAutosaveTimer = setTimeout(() => {
      this.questionAutosaveTimer = undefined;
      if (this.questionDraftStatus() !== 'unsaved') return;
      if (this.busy() || this.questionDraftRefreshing()) this.scheduleQuestionAutosave();
      else this.saveQuestionDraft();
    }, QUESTION_AUTOSAVE_DELAY_MS);
  }

  private cancelQuestionAutosave(): void {
    clearTimeout(this.questionAutosaveTimer);
    this.questionAutosaveTimer = undefined;
  }

  private resetQuestionHistory(fields: SurveyField[], sections = draftSectionsFromFields(fields)): void {
    this.questionUndo.set([]);
    this.questionRedo.set([]);
    this.applyEventDraft({ fields, sections });
  }

  protected focusSection(headingId: string): void {
    this.element.nativeElement.querySelector<HTMLElement>('#' + headingId)?.focus();
  }

  protected editQuestions(kind: 'common' | 'target'): void {
    this.copyFormTitle.set(null);
    this.loadedCommonVersionId.set('');
    this.targetVersions.reset();
    this.editingKind.set(kind);
    this.clearQuestionDraft();
    this.questionComparisonSource.set(null);
    this.resetQuestionHistory([]);
    this.previousFields.set([]);
    this.compatibleCorrection.set(false);
    this.versionReason.set('');
    if (kind !== 'target' || !this.targetId()) return;
    const target = this.targetId();
    const path = 'survey-targets/' + aqSegment(target) + '/question-set-versions';
    const draftGeneration = this.questionDraftGeneration;
    const targetGeneration = this.targetGeneration;
    const currentEditor = () => this.questionDraftGeneration === draftGeneration
      && this.targetGeneration === targetGeneration && this.targetId() === target;
    const initialVersion = this.api.read<Page<QuestionVersion>>(path, { pageSize: '100' }).pipe(
      switchMap(page => {
        if (!currentEditor()) return of(null);
        this.targetVersions.replace(page);
        const latest = [...page.items].sort((left, right) => right.versionNo - left.versionNo)[0];
        return latest
          ? this.api.read<{ fields: SurveyField[] }>(path + '/' + aqSegment(latest.id)).pipe(
            map(version => ({ id: latest.id, versionNo: latest.versionNo, fields: version.fields })))
          : of(null);
      }),
    );
    this.act(initialVersion, '', version => {
      if (!currentEditor() || !version) return;
      this.resetQuestionHistory(version.fields);
      this.previousFields.set(version.fields);
      this.questionComparisonSource.set(version);
      this.outcome.set(this.controls.presentationQuestionsLoaded);
    }, false);
  }

  protected compareQuestionVersion(versionId: string): void {
    if (!versionId) {
      this.questionComparisonSource.set(null);
      return;
    }

    const kind = this.editingKind();
    const ownerId = kind === 'common' ? this.formId() : this.targetId();
    const summary = this.questionVersions().items().find(version =>
      version.id === versionId && version.state === 'published');
    if (this.busy() || !ownerId || !summary) return;

    const formGeneration = this.formGeneration;
    const targetGeneration = this.targetGeneration;
    const path = kind === 'common' ? this.versionsPath(ownerId)
      : 'survey-targets/' + aqSegment(ownerId) + '/question-set-versions';
    const currentScope = () => this.editingKind() === kind &&
      (kind === 'common' ? this.formGeneration === formGeneration : this.targetGeneration === targetGeneration);
    this.questionComparisonSource.set(null);
    this.act(this.api.read<{ fields: SurveyField[] }>(path + '/' + aqSegment(versionId)),
      this.copy.comparisonLoaded, version => {
        if (currentScope()) {
          this.questionComparisonSource.set({ id: summary.id, versionNo: summary.versionNo, fields: version.fields });
        }
      }, false);
  }

  protected reviewDraftConflict(): void {
    const path = this.currentQuestionDraftPath();
    if (!path || this.busy() || this.questionDraftStatus() !== 'conflict') return;
    const generation = this.generation;
    const formGeneration = this.formGeneration;
    const targetGeneration = this.targetGeneration;
    const current = () => formGeneration === this.formGeneration && targetGeneration === this.targetGeneration
      && path === this.currentQuestionDraftPath() && this.questionDraftStatus() === 'conflict';
    this.busy.set(true);
    this.conflictReview.set(null);
    this.conflictReviewFailed.set(false);
    this.api.read<QuestionDraft>(path).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: draft => {
        if (generation !== this.generation) return;
        this.busy.set(false);
        if (current()) this.conflictReview.set(draft);
      },
      error: () => {
        if (generation !== this.generation) return;
        this.busy.set(false);
        if (current()) this.conflictReviewFailed.set(true);
      },
    });
  }

  protected loadMoreRestorationVersions(): void {
    const targetId = this.targetId();
    if (this.editingKind() === 'target' && targetId) {
      this.loadMore(this.targetVersions, 'survey-targets/' + aqSegment(targetId) + '/question-set-versions');
    }
  }

  protected restoreQuestionDraft(): void {
    const path = this.currentQuestionDraftPath();
    const versionId = this.restorationVersionId();
    if (!path || this.busy() || this.questionDraftStatus() === 'unsaved' ||
        !this.questionVersions().items().some(version => version.id === versionId && version.state === 'published')) return;

    const operation = this.api.command<QuestionDraft>('PUT', path, {
      expectedVersionNo: 0, restoreFromVersionId: versionId,
    });
    this.writeQuestionDraftStatus(path, 'saving', operation, draft => {
      this.resetQuestionHistory(draft.questions.map(question => question.field), draft.sections);
      this.compatibleCorrection.set(false);
      this.questionDraftStatus.set('loaded');
    }, 'restore-conflict');
  }

  protected canArchiveQuestionDraft(): boolean {
    return this.questionDraftArchiveEnabled() && this.questionDraftRevision > 0 &&
      this.questionDraftPath === this.currentQuestionDraftPath() &&
      this.questionDraftStatus() !== 'unsaved';
  }

  protected toggleQuestionDraftArchiveConfirmation(): void {
    if (this.busy() || !this.canArchiveQuestionDraft()) return;
    this.draftArchiveRevision.update(pending => pending === null ? this.questionDraftRevision : null);
  }

  protected archiveQuestionDraft(): void {
    const path = this.currentQuestionDraftPath();
    const expectedVersionNo = this.draftArchiveRevision();
    if (this.busy() || expectedVersionNo === null || !this.canArchiveQuestionDraft()) return;
    this.writeQuestionDraftStatus(path, 'saving', this.api.command<QuestionDraft>('PUT', path, {
      expectedVersionNo, archive: true,
    }), () => {
      this.resetQuestionHistory([]);
      this.compatibleCorrection.set(false);
      this.questionDraftStatus.set('archived');
    });
  }

  protected loadQuestionDraft(): void {
    const path = this.currentQuestionDraftPath();
    if (!path || this.busy()) return;
    this.writeQuestionDraftStatus(path, 'loading', this.api.read<QuestionDraft>(path), draft => {
      if (!draft.revision) {
        this.questionDraftStatus.set('missing');
        return;
      }

      this.resetQuestionHistory(draft.questions.map(question => question.field), draft.sections);
      this.questionDraftStatus.set('loaded');
    });
  }

  private async refreshOpenedQuestionDraft(): Promise<void> {
    const path = this.currentQuestionDraftPath();
    if (!path || path !== this.questionDraftPath || this.questionDraftRevision === 0 || this.questionDraftRefreshing()) return;

    const generation = this.generation;
    const draftGeneration = this.questionDraftGeneration;
    const targetGeneration = this.targetGeneration;
    const writeGeneration = this.questionDraftWriteGeneration;
    const startedDuringWrite = this.questionDraftStatus() === 'saving' || this.questionDraftStatus() === 'loading';
    const current = () => generation === this.generation && draftGeneration === this.questionDraftGeneration
      && targetGeneration === this.targetGeneration
      && path === this.currentQuestionDraftPath();

    this.questionDraftRefreshing.set(true);
    try {
      const draft = await firstValueFrom(this.api.read<QuestionDraft>(path).pipe(takeUntilDestroyed(this.destroyRef)),
        { defaultValue: undefined });
      if (!draft || !current() || startedDuringWrite || writeGeneration !== this.questionDraftWriteGeneration ||
          draft.revision <= this.questionDraftRevision) return;

      const status = this.questionDraftStatus();
      this.cancelQuestionAutosave();
      if (status !== 'saved' && status !== 'loaded') {
        this.conflictReview.set(null);
        this.conflictReviewFailed.set(false);
        this.questionDraftStatus.set('conflict');
        return;
      }

      this.incompatibleTargetPublication.set(false);
      this.questionDraftRevision = draft.revision;
      this.draftQuestions = draft.questions;
      this.setSavedDraftTheme(draft.publicThemePreset, draft.customTheme);
      this.rememberDraftDetails(draft);
      this.resetQuestionHistory(draft.questions.map(question => question.field), draft.sections);
      this.questionDraftStatus.set('loaded');
    } catch (error) {
      if (!current()) return;
      if (!isAccessLost(error)) throw error;
      this.failed.set(true);
      this.clearEventAccess();
    } finally {
      if (draftGeneration === this.questionDraftGeneration) this.questionDraftRefreshing.set(false);
    }
  }

  protected saveCommonBranchRules(rules: readonly AqDraftBranchRule[] | null): void {
    if (this.canEditCommonBranchDraft()) this.saveQuestionDraft({ rules });
  }

  protected handleCommonBranchFailure(error: unknown): void {
    if (!this.canEditCommonBranchDraft()) return;
    if (isAccessLost(error)) {
      this.failed.set(true);
      this.clearEventAccess();
    } else if (normalizeApiError(error).httpStatus === 409) {
      this.questionDraftStatus.set('conflict');
    }
  }

  protected canEditCommonBranchDraft(): boolean {
    const draft = this.commonBranchDraft();
    return draft !== null && this.questionDraftPath === this.currentQuestionDraftPath()
      && draft.revision === this.questionDraftRevision && !this.busy() && !this.draftReviewPending();
  }

  protected saveQuestionDraft(branch?: { rules: readonly AqDraftBranchRule[] | null }, selectedHeader?: AqDraftHeader | null): void {
    const path = this.currentQuestionDraftPath();
    if (!path || this.busy()) return;
    const fields = this.fields();
    const sections = this.eventSections();
    const sectionsChanged = !sameSections(sections, this.savedEventSections);
    const expectedVersionNo = this.questionDraftPath === path ? this.questionDraftRevision : 0;
    const preset = this.draftThemePreset();
    const themeChanged = this.editingKind() === 'target' && this.draftThemeChanged();
    const appearance = preset === 'custom'
      ? { publicThemePreset: 'custom', customTheme: this.draftCustomTheme() }
      : { publicThemePreset: preset || null };
    const header = selectedHeader === undefined ? undefined : {
      selection: selectedHeader?.selection ?? null, expectedContentSha256: selectedHeader?.contentSha256,
    };
    const singleChange = !themeChanged && !sectionsChanged && !branch && !header && expectedVersionNo > 0
      ? this.singleDraftQuestionChange(fields) : undefined;
    const operation = singleChange
      ? this.api.command<QuestionDraft>('PATCH', path + '/questions', singleChange)
      : this.api.command<QuestionDraft>('PUT', path, { expectedVersionNo, fields,
          ...(sectionsChanged || sections.length ? { sections } : {}),
          ...(themeChanged ? { appearance } : {}), ...(header ? { header } : {}),
          ...(branch ? { branch } : {}) });

    this.writeQuestionDraftStatus(path, 'saving', operation, draft => {
      const persisted = draft.questions.map(question => question.field);
      const persistedSections = draft.sections ?? draftSectionsFromFields(persisted);
      if (persisted.length !== fields.length || persisted.some((field, index) => !sameQuestion(field, fields[index])) ||
          !sameSections(persistedSections, sections)) {
        this.resetQuestionHistory(persisted, persistedSections);
      }

      this.questionDraftStatus.set('saved');
    });
  }

  private singleDraftQuestionChange(fields: SurveyField[]): { expectedVersionNo: number; field: SurveyField } | undefined {
    if (fields.length !== this.draftQuestions.length ||
        fields.some((field, index) => field.fieldKey !== this.draftQuestions[index].field.fieldKey)) return undefined;
    const changes = fields.filter((field, index) => !sameQuestion(this.draftQuestions[index].field, field));
    if (changes.length !== 1) return undefined;

    const field = changes[0];
    const previous = this.draftQuestions.find(question => question.field.fieldKey === field.fieldKey)!;
    if (!sameSection(field.constraints?.section, previous.field.constraints?.section)) return undefined;
    return { expectedVersionNo: previous.versionNo, field };
  }

  private writeQuestionDraftStatus(path: string, pending: 'saving' | 'loading',
                                   operation: Observable<QuestionDraft>, apply: (draft: QuestionDraft) => void,
                                   conflictStatus: 'conflict' | 'restore-conflict' = 'conflict'): void {
    const generation = this.generation;
    const formGeneration = this.formGeneration;
    const targetGeneration = this.targetGeneration;
    const draftGeneration = this.questionDraftGeneration;
    ++this.questionDraftWriteGeneration;
    this.draftArchiveRevision.set(null);
    const current = () => generation === this.generation && formGeneration === this.formGeneration
      && targetGeneration === this.targetGeneration && draftGeneration === this.questionDraftGeneration
      && path === this.currentQuestionDraftPath();

    this.cancelQuestionAutosave();
    this.incompatibleTargetPublication.set(false);
    this.conflictReview.set(null);
    this.conflictReviewFailed.set(false);
    this.busy.set(true);
    this.questionDraftStatus.set(pending);
    operation.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: draft => {
        if (generation !== this.generation) return;
        this.busy.set(false);
        if (!current()) return;
        if (!Array.isArray(draft.questions)) {
          this.questionDraftStatus.set('failed');
          return;
        }
        this.questionDraftPath = path;
        this.questionDraftRevision = draft.revision;
        this.questionDraftArchiveEnabled.set(draft.archiveEnabled === true);
        this.draftQuestions = draft.questions;
        this.setSavedDraftTheme(draft.publicThemePreset, draft.customTheme);
        this.rememberDraftDetails(draft);
        apply(draft);
      },
      error: failure => {
        if (generation !== this.generation) return;
        this.busy.set(false);
        if (!current()) return;
        if (isAccessLost(failure)) {
          this.failed.set(true);
          this.clearEventAccess();
          return;
        }
        const conflict = normalizeApiError(failure).httpStatus === 409;
        this.questionDraftStatus.set(conflict ? conflictStatus : 'failed');
      },
    });
  }

  private currentQuestionDraftPath(): string {
    const common = this.editingKind() === 'common';
    const id = common ? this.formId() : this.targetId();
    return id ? `${common ? 'forms' : 'survey-targets'}/${aqSegment(id)}/question-draft` : '';
  }

  private setSavedDraftTheme(preset?: AqBuiltInTheme, customTheme?: CustomDraftTheme): void {
    this.savedDraftCustomTheme = customTheme;
    this.draftCustomTheme.set(customTheme ?? { ...aqBuiltInThemes.standard, mode: 'light' });
    this.savedDraftThemePreset = customTheme ? 'custom' : preset ?? '';
    this.draftThemePreset.set(this.savedDraftThemePreset);
  }

  private rememberDraftDetails(draft: QuestionDraft): void {
    this.savedEventSections = draft.sections ?? draftSectionsFromFields(draft.questions.map(question => question.field));
    this.savedCommonBranch.set(this.editingKind() === 'common' && draft.revision > 0
      ? { formId: this.formId(), revision: draft.revision, rules: draft.branch?.rules ?? [] }
      : null);
    this.savedEventHeader.set(this.editingKind() === 'target' && draft.header
      ? { image: draft.header, revision: draft.revision } : null);
  }

  private clearQuestionDraft(): void {
    this.incompatibleTargetPublication.set(false);
    ++this.questionDraftGeneration;
    this.questionDraftRefreshing.set(false);
    this.cancelQuestionAutosave();
    this.questionDraftPath = '';
    this.restorationVersionId.set('');
    this.draftArchiveRevision.set(null);
    this.questionDraftRevision = 0;
    this.savedCommonBranch.set(null);
    this.savedEventHeader.set(null);
    this.questionDraftArchiveEnabled.set(false);
    this.draftQuestions = [];
    this.savedEventSections = [];
    this.setSavedDraftTheme();
    this.conflictReview.set(null);
    this.conflictReviewFailed.set(false);
    this.questionDraftStatus.set(null);
  }

  protected draftReviewPending(): boolean {
    const status = this.questionDraftStatus();
    return this.questionDraftRefreshing() || status === 'conflict' || status === 'restore-conflict' ||
      (this.editingKind() === 'target' && (this.draftThemePreset() === 'custom' || this.draftThemeChanged())) ||
      (this.questionDraftRevision > 0 && status !== 'saved' && status !== 'loaded');
  }

  protected targetPublicationConfirmationAvailable(): boolean {
    return this.editingKind() === 'target' && this.questionDraftRevision > 0 &&
      this.questionDraftPath === this.currentQuestionDraftPath() && !this.draftReviewPending() && !this.compatibleCorrection() && this.versionReason().trim().length > 0;
  }

  protected publishQuestions(kind: 'common' | 'target'): void {
    if (kind !== this.editingKind() || this.draftReviewPending() ||
        (kind === 'common' && this.commonBranchDraft()?.rules.length)) return;
    const form = this.forms.items().find(item => item.id === this.formId());
    const target = this.targets.items().find(item => item.id === this.targetId());
    const version = kind === 'common' ? form?.versionNo : target?.versionNo;
    if (!version || this.invalidQuestionLabels() || this.invalidQuestionSettings() || this.eventSectionsIncomplete()) return;
    const path = kind === 'common' ? 'forms/' + aqSegment(form!.id) + '/versions'
      : 'survey-targets/' + aqSegment(target!.id) + '/question-set-versions';
    if (this.invalidCorrection()) return;
    const reason = this.versionReason().trim();
    const confirmReplacement = this.targetPublicationConfirmationAvailable() && this.incompatibleTargetPublication();
    this.incompatibleTargetPublication.set(false);
    const compatibility = this.previousFields().map(({ fieldKey }) => ({ previousFieldKey: fieldKey, fieldKey }));
    this.act(this.api.command<QuestionVersion>('POST', path, {
      expectedVersionNo: version, action: 'publish',
      ...(this.questionDraftRevision > 0
        ? { expectedDraftRevision: this.questionDraftRevision }
        : { fields: this.fields() }),
      ...(reason ? { changeReason: reason } : {}),
      ...(this.compatibleCorrection() ? { compatibility } : {}),
      ...(confirmReplacement ? { acceptIncompatiblePublication: true } : {}),
    }), this.controls.questionVersionPublished, result => {
      if (result?.state === 'prepared') {
        this.outcome.set(this.i18n.locale() === 'ja'
          ? '追加設問の版を準備しました。公開するには分岐と設問の組み合わせをレビューしてください。'
          : 'Supplemental questions prepared. Review the branch and question composition before publishing.');
      }
      if (kind === 'common') this.selectForm(this.formId());
      else {
        const published = this.fields();
        this.resetQuestionHistory(published);
        this.clearQuestionDraft();
        this.questionComparisonSource.set(null);
        this.previousFields.set(published);
        this.compatibleCorrection.set(false);
      }
      this.versionReason.set('');
    });
  }

  protected createCampaign(): void {
    if (!this.formId()) return;
    this.act(this.api.command<Campaign>('POST', this.eventPath() + '/survey-campaigns', {
      formDefinitionId: this.formId(), policyRef: this.id,
    }), this.controls.surveyCreated, result => this.campaignId.set(result.id));
  }

  protected publishCampaign(): void {
    const campaign = this.campaigns.items().find(item => item.id === this.campaignId());
    if (!campaign) return;
    this.act(this.api.command('PATCH', 'survey-campaigns/' + aqSegment(campaign.id), {
      expectedVersionNo: campaign.versionNo, enabled: true, published: true,
    }), this.controls.surveyPublished);
  }

  protected saveResponseLimit(event: Event, path: 'survey-campaigns' | 'survey-targets',
    scope: Campaign | Target, value: string): void {
    event.preventDefault();
    if (this.busy() || !scope.responseCapacity?.historyReconciled) return;
    const limit = value === '' ? null : Number(value);
    if (limit !== null && (!Number.isSafeInteger(limit) || limit < 0)) {
      this.failed.set(true);
      return;
    }
    this.act(this.api.command('PATCH', path + '/' + aqSegment(scope.id), {
      expectedVersionNo: scope.versionNo, responseCapacity: { limit },
    }), this.copy.responseLimitSaved);
  }

  protected updateTargetSettings(target: Target, settings: Partial<Pick<Target['settings'],
    'receptionStopped' | 'resultsStopped' | 'requiresConfirmation'>>): void {
    this.act(this.api.command('PATCH', 'survey-targets/' + aqSegment(target.id), {
      expectedVersionNo: target.versionNo, ...settings,
    }), this.copy.targetSettingsSaved);
  }

  protected createTarget(): void {
    if (!this.campaignId() || !this.targetPresentation() || !this.commonVersion()) return;
    this.targetDescriptionError.set(false);
    this.act(this.api.command<Target>('POST', 'survey-campaigns/' + aqSegment(this.campaignId()) + '/targets', {
      presentationId: this.targetPresentation(), commonVersionId: this.commonVersion(),
      settings: { enabled: true, resultsStopped: false },
      ...(this.targetTheme() ? { publicThemePreset: this.targetTheme() } : {}),
      ...(this.targetDescription().trim() ? { publicDescriptionMarkdown: this.targetDescription() } : {}),
    }), this.controls.presentationAssigned, result => {
      this.targetDescription.set('');
      this.targetTheme.set('');
      this.selectTarget(result.id);
    }, true, error => {
      if (normalizeApiError(error).target === 'publicDescriptionMarkdown')
        this.targetDescriptionError.set(true);
    });
  }

  protected rotateTarget(): void {
    const target = this.targets.items().find(item => item.id === this.targetId());
    if (!target) return;
    this.act(this.api.command('POST', 'survey-targets/' + aqSegment(target.id) + '/public-code/rotate', {
      expectedVersionNo: target.versionNo,
    }), this.controls.responseLinkIssued);
  }

  protected programHasTarget(): boolean {
    return this.data()?.settings.programTargets.some(entry => entry.targetId === this.targetId()) ?? false;
  }

  protected setProgramTarget(include: boolean): void {
    const target = this.targets.items().find(item => item.id === this.targetId());
    const event = this.data();
    if (!target || !event || this.programHasTarget() === include) return;
    const programTargets = event.settings.programTargets.filter(entry => entry.presentationId !== target.presentationId);
    if (include) programTargets.push({ presentationId: target.presentationId, targetId: target.id });
    this.act(this.api.command('PATCH', this.eventPath() + '/feedback-settings', {
      expectedVersionNo: event.versionNo, programTargets,
    }), include ? this.copy.programTargetAdded : this.copy.programTargetRemoved,
    undefined, true, error => this.handleProgramError(error));
  }

  private handleProgramError(error: unknown): void {
    if (isAccessLost(error)) this.clearEventAccess();
  }

  protected presentationTitle(id: string): string {
    return this.presentations.items().find(row => row.presentation.id === id)?.presentation.title ?? this.controls.presentation;
  }

  protected campaignQrHistoryPath(): string {
    return 'survey-campaigns/' + aqSegment(this.campaignId()) + '/qr-history';
  }

  protected eventPath(): string {
    return 'events/' + aqSegment(this.id);
  }

  private act<T>(action: Observable<T>, message: ManagementOutcome, done?: (result: T) => void, reload = true,
                 onError?: (error: unknown) => void, isCurrent?: () => boolean): void {
    if (this.busy()) return;
    const generation = this.generation;
    this.busy.set(true);
    this.failed.set(false);
    this.outcome.set('');
    this.presentationFeedback.set(null);
    action.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: result => {
        if (generation !== this.generation) return;
        this.busy.set(false);
        if (isCurrent && !isCurrent()) return;
        this.outcome.set(message);
        done?.(result);
        if (reload) this.load();
      },
      error: error => {
        if (generation !== this.generation) return;
        this.busy.set(false);
        if (isCurrent && !isCurrent()) return;
        this.failed.set(true);
        onError?.(error);
      },
    });
  }
}
