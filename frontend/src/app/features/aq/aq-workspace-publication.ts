import { NgTemplateOutlet } from '@angular/common';
import { Component, DestroyRef, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { catchError, forkJoin, Observable, of, throwError, throwIfEmpty } from 'rxjs';
import { normalizeApiError } from '../../core/api/api-error.adapter';
import { I18nService } from '../../core/i18n/i18n.service';
import { AqApi, Page, aqSegment } from './aq-api';
import { AqQrShare } from './aq-qr-share';
import { AqWorkspacePublicationHistory } from './aq-workspace-publication-history';

interface Publication {
  formVersionId?: string | null;
  versionNo: number;
  receptionOpen: boolean;
  requiresConfirmation?: boolean;
  headerImageRef?: string | null;
  hasActivePublicCode: boolean;
  receptionOpensAtUtc?: string | null;
  receptionClosesAtUtc?: string | null;
  receptionReason?: 'manualStop' | 'notStarted' | 'windowExpired' | null;
}
export interface AqPublicationReviewRecovery {
  formId: string;
  formVersionId: string;
  publicationRevision: number;
  action: 'entry' | 'reception';
}
interface QuestionVersion { id: string; versionNo: number }
interface QuestionVersionDetail extends QuestionVersion {
  fields: { fieldKey: string; label: string; required: boolean; options?: { optionKey: string; label: string }[] | null }[];
}
interface HeaderReview {
  reviewDigest: string;
  imageBase64: string;
  contentType: 'image/webp';
  isDecorative: boolean;
  alternativeText?: string | null;
  placement: 'start' | 'center' | 'end';
}
interface RotatedCode { versionNo: number; state: string }

const copy = {
  en: {
    heading: 'Public Survey', questionVersions: 'Question version', distribution: 'Response link and reception', draft: 'No question version is active.',
    awaitingLink: 'Issue a response link to make the active version reachable.',
    open: 'The response link is active and reception is open.',
    closed: 'The response link is active and reception is closed.',
    version: 'Saved question versions', number: (n: number) => `Version ${n}`,
    activeNumber: (n: number) => `Version ${n} (active)`, activeVersion: 'Active question version', required: 'Required',
    selectedNumber: (n: number) => `Version ${n} (selected)`,
    select: 'Select a version', more: 'Load more versions', publish: 'Review selected version',
    noVersions: 'Publish an immutable question version from the editor before activating a survey.',
    review: 'Activate this question version, then issue a response link to share the survey.',
    reviewReplacement: 'The current response link will lead to this version. Existing responses retain their original question versions.',
    confirm: 'Confirm publication', cancel: 'Cancel',
    reviewHeader: 'Review header image', headerReview: 'Public header image',
    headerUnavailable: 'No header image is available for publication review.',
    headerApproval: 'Anyone with access to the published survey can see this image.',
    confirmHeader: 'Confirm publication with image', removeHeader: 'Revoke published header image',
    removeHeaderReview: 'This stops future delivery of the image through the survey.',
    confirmRemoveHeader: 'Confirm image revocation',
    issue: 'Issue response link', rotate: 'Replace response link',
    reviewIssue: 'Create a public URL and QR code for this survey.',
    reviewRotation: 'Replacing the link invalidates the existing URL and any QR codes already distributed.',
    confirmIssue: 'Confirm link issuance', confirmRotate: 'Confirm link replacement', view: 'Show response link and QR code',
    close: 'Close reception', reopen: 'Reopen reception', confirmReception: 'Confirm reception change',
    reviewClose: 'Respondents will no longer be able to submit answers through the current link.',
    reviewReopen: 'The current link will accept new responses during its reception window.',
    notStarted: 'The response link is active. The reception window has not opened yet.',
    windowExpired: 'The response link is active. The reception window has ended.',
    requireSubmissionReview: 'Require review before submission',
    submissionReviewHint: 'Respondents review their answers before sending. Changes apply to the current response link.',
    window: 'Reception window', start: 'Opens at (UTC)', end: 'Closes at (UTC)',
    windowHint: 'Leave either date blank for no limit. Manually closing reception overrides these dates.',
    invalidWindow: 'Enter a valid closing time later than the opening time.',
    saveWindow: 'Save reception window', discardWindow: 'Discard window edits', refreshWindow: 'Check current reception',
    loading: 'Loading public Survey…', retry: 'Reload publication',
    failed: 'The publication could not be confirmed. Reload its current state before trying again.',
  },
  ja: {
    heading: '公開アンケート', questionVersions: '公開する設問の版', distribution: '回答リンクと受付', draft: '公開に使用する設問の版がありません。',
    awaitingLink: '回答者がアクセスできるように、回答リンクを発行してください。',
    open: '回答リンクは有効で、回答を受け付けています。',
    closed: '回答リンクは有効です。回答の受付を終了しました。',
    version: '保存済みの設問の版', number: (n: number) => `第${n}版`,
    activeNumber: (n: number) => `第${n}版（公開中）`, activeVersion: '公開中の設問の版', required: '必須',
    selectedNumber: (n: number) => `第${n}版（選択中）`,
    select: '版を選択', more: 'さらに版を表示', publish: '選択した版を確認',
    noVersions: '公開する前に、編集画面で設問の版を確定してください。',
    review: 'この設問の版を公開し、共有するための回答リンクを発行してください。',
    reviewReplacement: '現在の回答リンクでこの版が表示されます。既存の回答には回答時の設問の版が保持されます。',
    confirm: '公開を確定', cancel: 'キャンセル',
    reviewHeader: 'ヘッダー画像を確認', headerReview: '公開用ヘッダー画像',
    headerUnavailable: '公開前に確認できるヘッダー画像がありません。',
    headerApproval: '公開アンケートにアクセスできるすべての人にこの画像が表示されます。',
    confirmHeader: '画像を含めて公開を確定', removeHeader: '公開ヘッダー画像を取り消す',
    removeHeaderReview: 'アンケートからこの画像を新たに取得できなくなります。',
    confirmRemoveHeader: '画像公開の取り消しを確定',
    issue: '回答リンクを発行', rotate: '回答リンクを更新',
    reviewIssue: 'このアンケートの公開URLとQRコードを発行します。',
    reviewRotation: 'リンクを更新すると、配布済みのURLとQRコードは無効になります。',
    confirmIssue: 'リンクの発行を確定', confirmRotate: 'リンクの更新を確定', view: '回答リンクとQRコードを表示',
    close: '回答受付を終了', reopen: '回答受付を再開', confirmReception: '受付状態の変更を確定',
    reviewClose: '現在のリンクから新しい回答を送信できなくなります。',
    reviewReopen: '回答受付期間中は、現在のリンクから新しい回答を送信できるようになります。',
    notStarted: '回答リンクは有効です。回答受付期間はまだ始まっていません。',
    windowExpired: '回答リンクは有効です。回答受付期間が終了しました。',
    requireSubmissionReview: '送信前に回答の確認を求める',
    submissionReviewHint: '回答者が送信前に回答内容を確認します。変更は現在の回答リンクに反映されます。',
    window: '回答受付期間', start: '受付開始日時（UTC）', end: '受付終了日時（UTC）',
    windowHint: '日時を空欄にすると制限しません。手動で受付を終了すると、期間内でも回答を受け付けません。',
    invalidWindow: '開始日時より後の有効な終了日時を入力してください。',
    saveWindow: '回答受付期間を保存', discardWindow: '受付期間の編集を取り消す', refreshWindow: '受付状態を確認',
    loading: '公開状態を読み込み中…', retry: '公開状態を再読み込み',
    failed: '公開状態を確認できませんでした。最新の状態を取得してから操作してください。',
  },
} as const;

@Component({
  selector: 'app-aq-workspace-publication',
  imports: [AqQrShare, AqWorkspacePublicationHistory, NgTemplateOutlet],
  styleUrls: ['./aq-page.css', './aq-workspace-publication.css'],
  template: `
    <ng-template #reviewQuestions let-fields>
      <ol>
        @for (field of fields; track field.fieldKey) {
          <li>
            {{ field.label }} @if (field.required) { <small>({{ labels().required }})</small> }
            @if (field.options?.length) {
              <ul>@for (option of field.options; track option.optionKey) { <li>{{ option.label }}</li> }</ul>
            }
          </li>
        }
      </ol>
    </ng-template>
    <section class="aq-page aq-panel aq-workspace-publication" [attr.aria-label]="labels().heading">
      <h3>{{ labels().heading }}</h3>
      @if (busy()) { <p role="status">{{ labels().loading }}</p> }
      @if (failed()) {
        <p role="alert">{{ labels().failed }}</p>
        <button type="button" [disabled]="busy() || windowDirty()" (click)="load()">{{ labels().retry }}</button>
      }
      @if (publication(); as current) {
        <p class="aq-reception-state" role="status">
          {{ !current.formVersionId ? labels().draft : !current.hasActivePublicCode ? labels().awaitingLink
            : current.receptionReason === 'notStarted' ? labels().notStarted
            : current.receptionReason === 'windowExpired' ? labels().windowExpired
            : current.receptionOpen ? labels().open : labels().closed }}
        </p>
        <div class="aq-publication-stages">
          <section class="aq-publication-stage">
            <h4>{{ labels().questionVersions }}</h4>
            @if (!versions().length && !current.formVersionId) { <p>{{ labels().noVersions }}</p> }
            <label>{{ labels().version }}
              <select [value]="selected()" [disabled]="busy() || failed()"
                (change)="chooseVersion($any($event.target).value)">
                <option value="">{{ labels().select }}</option>
                @if (activeVersionOutsidePage(); as activeId) {
                  <option [value]="activeId" [selected]="activeId === selected()">{{ labels().activeVersion }}</option>
                }
                @for (version of versions(); track version.id) {
                  <option [value]="version.id" [selected]="version.id === selected()">
                    {{ version.id === current.formVersionId ? labels().activeNumber(version.versionNo) : labels().number(version.versionNo) }}
                  </option>
                }
              </select>
            </label>
            <div class="aq-publication-actions">
              @if (nextCursor()) {
                <button type="button" [disabled]="busy() || failed()" (click)="loadMore()">{{ labels().more }}</button>
              }
              <button type="button" class="aq-primary" [disabled]="busy() || failed() || !selected()"
                (click)="reviewVersion()">{{ labels().publish }}</button>
            </div>
          </section>
          @if (current.formVersionId) {
            <section class="aq-publication-stage">
              <h4>{{ labels().distribution }}</h4>
              <div class="aq-publication-actions">
                <button type="button" [disabled]="busy() || failed()" (click)="beginReview('entry')">
                  {{ current.hasActivePublicCode ? labels().rotate : labels().issue }}
                </button>
                @if (current.hasActivePublicCode) {
                  <button type="button" [disabled]="busy() || failed()" (click)="showShare.set(!showShare())"
                    [attr.aria-expanded]="showShare()">{{ labels().view }}</button>
                  <button type="button" [disabled]="busy() || failed()" (click)="beginReview('reception')">
                    {{ current.receptionOpen ? labels().close : labels().reopen }}
                  </button>
                }
                @if (current.headerImageRef && managerControls()) {
                  <button type="button" [disabled]="busy() || failed()" (click)="beginReview('revokeHeader')">
                    {{ labels().removeHeader }}
                  </button>
                }
              </div>
            </section>
          }
        </div>
        @if (review(); as action) {
          <div class="aq-publication-review">
            @if (action === 'publish' && reviewedVersion(); as version) {
              <div class="aq-publication-comparison">
                @if (reviewedBaseline(); as baseline) {
                  <section [attr.aria-label]="labels().activeNumber(baseline.versionNo)">
                    <h4>{{ labels().activeNumber(baseline.versionNo) }}</h4>
                    <ng-container *ngTemplateOutlet="reviewQuestions; context: { $implicit: baseline.fields }" />
                  </section>
                }
                <section [attr.aria-label]="version.id === current.formVersionId
                  ? labels().activeNumber(version.versionNo) : labels().selectedNumber(version.versionNo)">
                  <h4>{{ version.id === current.formVersionId ? labels().activeNumber(version.versionNo) : labels().selectedNumber(version.versionNo) }}</h4>
                  <ng-container *ngTemplateOutlet="reviewQuestions; context: { $implicit: version.fields }" />
                </section>
              </div>
              @if (managerControls()) {
                <button type="button" [disabled]="busy() || failed()" (click)="requestHeaderReview(version.id)">
                  {{ labels().reviewHeader }}
                </button>
              }
              @if (headerUnavailable()) { <p role="status">{{ labels().headerUnavailable }}</p> }
              @if (reviewedHeader(); as image) {
                <h5>{{ labels().headerReview }}</h5>
                <img class="aq-publication-header-image" [attr.data-placement]="image.placement"
                  [src]="'data:image/webp;base64,' + image.imageBase64" [alt]="image.isDecorative ? '' : (image.alternativeText ?? '')" />
                <p>{{ labels().headerApproval }}</p>
                <button type="button" [disabled]="busy() || failed()" (click)="confirm('publish', current, image)">
                  {{ labels().confirmHeader }}
                </button>
              }
              @if (!reviewedHeader() && version.id !== current.formVersionId) {
                <p>{{ current.hasActivePublicCode ? labels().reviewReplacement : labels().review }}</p>
                <button type="button" [disabled]="busy() || failed()" (click)="confirm(action, current)">{{ labels().confirm }}</button>
              }
            } @else if (action === 'revokeHeader') {
              <p>{{ labels().removeHeaderReview }}</p>
              <button type="button" [disabled]="busy() || failed()" (click)="confirm(action, current)">
                {{ labels().confirmRemoveHeader }}
              </button>
            } @else if (action === 'entry') {
              <p>{{ current.hasActivePublicCode ? labels().reviewRotation : labels().reviewIssue }}</p>
              <button type="button" [disabled]="busy() || failed()" (click)="confirm(action, current)">
                {{ current.hasActivePublicCode ? labels().confirmRotate : labels().confirmIssue }}
              </button>
            } @else if (action === 'reception') {
              <p>{{ current.receptionOpen ? labels().reviewClose : labels().reviewReopen }}</p>
              <button type="button" [disabled]="busy() || failed()" (click)="confirm(action, current)">{{ labels().confirmReception }}</button>
            }
            <button type="button" [disabled]="busy()" (click)="beginReview(null)">{{ labels().cancel }}</button>
          </div>
        }
        @if (showShare() && current.hasActivePublicCode && !failed()) {
          <app-aq-qr-share [workspaceSurveyId]="formId()" [programRevision]="current.versionNo" [suspended]="busy()" />
        }
        @if (current.formVersionId) {
          <details class="aq-panel aq-reception-window">
            <summary>{{ labels().window }}</summary>
            <form (submit)="saveWindow($event, current)">
              <p>{{ labels().windowHint }}</p>
              <div class="aq-reception-dates">
                <label>{{ labels().start }}
                  <input type="datetime-local" step="1" [value]="startDraft()"
                    (input)="startDraft.set($any($event.target).value)" [disabled]="busy() || failed()" />
                </label>
                <label>{{ labels().end }}
                  <input type="datetime-local" step="1" [value]="endDraft()"
                    (input)="endDraft.set($any($event.target).value)" [disabled]="busy() || failed()" />
                </label>
              </div>
              @if (windowInvalid()) { <p role="alert">{{ labels().invalidWindow }}</p> }
              <div class="aq-publication-actions">
                <button type="submit" [disabled]="busy() || failed() || !windowDirty()">{{ labels().saveWindow }}</button>
                @if (windowDirty()) {
                  <button type="button" [disabled]="busy()" (click)="discardWindow()">{{ labels().discardWindow }}</button>
                }
                <button type="button" [disabled]="busy() || windowDirty()" (click)="load()">{{ labels().refreshWindow }}</button>
              </div>
            </form>
          </details>
          <div class="aq-panel">
            <button type="button" [attr.aria-pressed]="current.requiresConfirmation === true"
              [disabled]="busy() || failed() || windowDirty()" (click)="toggleSubmissionReview(current)">
              {{ labels().requireSubmissionReview }}
            </button>
            <p>{{ labels().submissionReviewHint }}</p>
          </div>
        }
        @if (!failed() && managerControls()) {
          <app-aq-workspace-publication-history [formId]="formId()" [revision]="current.versionNo" [versions]="versions()" />
        }
      }
    </section>
  `,
})
export class AqWorkspacePublication {
  readonly formId = input.required<string>();
  readonly managerControls = input(true);
  readonly reviewRecovery = input<AqPublicationReviewRecovery>();
  readonly reviewRecoveryConsumed = output<void>();
  private readonly api = inject(AqApi);
  private readonly destroy = inject(DestroyRef);
  protected readonly i18n = inject(I18nService);
  private readonly formPath = computed(() => 'forms/' + aqSegment(this.formId()));
  private readonly path = computed(() => this.formPath() + '/workspace-publication');
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  protected readonly publication = signal<Publication | null>(null);
  protected readonly versions = signal<QuestionVersion[]>([]);
  protected readonly activeVersionOutsidePage = computed(() => {
    const id = this.publication()?.formVersionId;
    return id && !this.versions().some(version => version.id === id) ? id : null;
  });
  protected readonly selected = signal('');
  protected readonly nextCursor = signal<string | null>(null);
  protected readonly review = signal<'publish' | 'entry' | 'reception' | 'revokeHeader' | null>(null);
  protected readonly reviewedVersion = signal<QuestionVersionDetail | null>(null);
  protected readonly reviewedBaseline = signal<QuestionVersionDetail | null>(null);
  protected readonly reviewedHeader = signal<HeaderReview | null>(null);
  protected readonly headerUnavailable = signal(false);
  protected readonly showShare = signal(false);
  protected readonly busy = signal(false);
  protected readonly failed = signal(false);
  protected readonly windowInvalid = signal(false);
  private readonly startSaved = computed(() => this.utcInput(this.publication()?.receptionOpensAtUtc));
  private readonly endSaved = computed(() => this.utcInput(this.publication()?.receptionClosesAtUtc));
  protected readonly startDraft = linkedSignal(() => this.startSaved());
  protected readonly endDraft = linkedSignal(() => this.endSaved());
  protected readonly windowDirty = computed(() => this.startDraft() !== this.startSaved() || this.endDraft() !== this.endSaved());
  private readonly receptionSaving = signal(false);

  hasUnsavedChanges(): boolean {
    return this.windowDirty() || this.receptionSaving();
  }

  captureReview(): AqPublicationReviewRecovery | undefined {
    const current = this.publication();
    const action = this.review();
    if (this.busy() || this.failed() || !current?.formVersionId || (action !== 'entry' && action !== 'reception')) return undefined;
    return { formId: this.formId(), formVersionId: current.formVersionId, publicationRevision: current.versionNo, action };
  }

  ngOnInit(): void { this.load(); }

  protected load(): void {
    const recovery = this.reviewRecovery();
    if (recovery) this.reviewRecoveryConsumed.emit();
    this.publication.set(null);
    this.windowInvalid.set(false);
    this.showShare.set(false);
    this.beginReview(null);
    this.run(forkJoin({
      publication: this.api.read<Publication>(this.path()),
      versions: this.api.read<Page<QuestionVersion>>(this.formPath() + '/versions'),
    }), value => {
      this.publication.set(value.publication);
      this.versions.set(value.versions.items);
      this.nextCursor.set(value.versions.nextCursor ?? null);
      this.selected.set(value.publication.formVersionId ?? '');
      if (recovery?.formId === this.formId() && recovery.formVersionId === value.publication.formVersionId &&
          recovery.publicationRevision === value.publication.versionNo &&
          (recovery.action === 'entry' || value.publication.hasActivePublicCode)) this.beginReview(recovery.action);
    });
  }

  private utcInput(value?: string | null): string {
    if (!value) return '';
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 19) : '';
  }

  protected discardWindow(): void {
    this.startDraft.set(this.startSaved());
    this.endDraft.set(this.endSaved());
    this.windowInvalid.set(false);
  }

  protected saveWindow(event: Event, current: Publication): void {
    event.preventDefault();
    if (this.busy() || this.failed() || this.publication() !== current || !current.formVersionId) return;
    const start = this.startDraft();
    const end = this.endDraft();
    const opensAt = start ? new Date(start + 'Z') : null;
    const closesAt = end ? new Date(end + 'Z') : null;
    const invalid = (opensAt !== null && !Number.isFinite(opensAt.getTime())) ||
      (closesAt !== null && !Number.isFinite(closesAt.getTime())) ||
      (opensAt !== null && closesAt !== null && opensAt >= closesAt);
    this.windowInvalid.set(invalid);
    if (invalid) return;
    this.review.set(null);
    this.receptionSaving.set(true);
    this.run(this.api.command<Publication>('PATCH', this.path() + '/reception', {
      expectedVersionNo: current.versionNo,
      window: { opensAtUtc: opensAt?.toISOString() ?? null, closesAtUtc: closesAt?.toISOString() ?? null },
    }), this.setCurrent);
  }

  protected toggleSubmissionReview(current: Publication): void {
    if (this.busy() || this.failed() || this.windowDirty() || this.publication() !== current || !current.formVersionId) return;
    this.beginReview(null);
    this.receptionSaving.set(true);
    this.run(this.api.command<Publication>('PATCH', this.path() + '/reception', {
      expectedVersionNo: current.versionNo,
      requiresConfirmation: current.requiresConfirmation !== true,
    }), this.setCurrent);
  }

  protected chooseVersion(versionId: string): void {
    this.selected.set(versionId);
    this.beginReview(null);
  }

  protected reviewVersion(): void {
    const current = this.publication();
    const versionId = this.selected();
    if (!current || !versionId ||
        (current.formVersionId !== versionId && !this.versions().some(version => version.id === versionId))) return;
    this.beginReview(null);
    const baselineId = current.formVersionId !== versionId ? current.formVersionId : null;
    const readVersion = (id: string) => this.api.read<QuestionVersionDetail>(this.formPath() + '/versions/' + aqSegment(id));
    this.run(forkJoin({
      version: readVersion(versionId),
      baseline: baselineId ? readVersion(baselineId) : of(null),
    }), ({ version, baseline }) => {
      if (this.publication() !== current || this.selected() !== versionId) return;
      if (version.id !== versionId || (baselineId && baseline?.id !== baselineId)) {
        this.failed.set(true);
        return;
      }
      this.reviewedBaseline.set(baseline);
      this.reviewedVersion.set(version);
      this.review.set('publish');
    });
  }

  protected requestHeaderReview(formVersionId: string): void {
    if (this.busy() || this.failed() || this.reviewedVersion()?.id !== formVersionId) return;
    this.reviewedHeader.set(null);
    this.headerUnavailable.set(false);
    const path = this.path();
    const result = this.api.read<HeaderReview>(path + '/header-review', { formVersionId }).pipe(
      catchError(error => normalizeApiError(error).httpStatus === 404 ? of(null) : throwError(() => error)),
    );
    this.run(result, image => {
      if (this.path() !== path || this.reviewedVersion()?.id !== formVersionId) return;
      if (image?.contentType === 'image/webp' && /^[a-z0-9_-]{32,1024}$/i.test(image.reviewDigest) &&
          /^[a-z0-9+/]+={0,2}$/i.test(image.imageBase64)) this.reviewedHeader.set(image);
      else this.headerUnavailable.set(true);
    });
  }

  protected beginReview(action: 'entry' | 'reception' | 'revokeHeader' | null): void {
    this.reviewedVersion.set(null);
    this.reviewedBaseline.set(null);
    this.reviewedHeader.set(null);
    this.headerUnavailable.set(false);
    this.review.set(action);
  }

  protected loadMore(): void {
    const cursor = this.nextCursor();
    if (!cursor) return;
    this.run(this.api.read<Page<QuestionVersion>>(this.formPath() + '/versions', { cursor }), page => {
      this.versions.update(existing => [...existing, ...page.items]);
      this.nextCursor.set(page.nextCursor ?? null);
    });
  }

  protected confirm(action: 'publish' | 'entry' | 'reception' | 'revokeHeader', current: Publication, header?: HeaderReview): void {
    if (this.failed() || this.busy() || this.review() !== action || this.publication() !== current) return;
    const expectedVersionNo = current.versionNo;
    if (action === 'publish') {
      const formVersionId = this.selected();
      if (this.reviewedVersion()?.id !== formVersionId ||
          (header ? this.reviewedHeader() !== header : formVersionId === current.formVersionId)) return;
      this.beginReview(null);
      this.run(this.api.command<Publication>('PUT', this.path(), {
        formVersionId, expectedVersionNo, ...(header ? { headerReviewDigest: header.reviewDigest } : {}),
      }), this.setCurrent);
    } else if (action === 'revokeHeader') {
      if (!current.headerImageRef) return;
      this.beginReview(null);
      this.run(this.api.command<Publication>('DELETE', this.path() + '/header?' +
        new URLSearchParams({ expectedVersionNo: String(expectedVersionNo) }), null), this.setCurrent);
    } else if (action === 'reception') {
      this.beginReview(null);
      this.run(this.api.command<Publication>('PATCH', this.path() + '/reception', {
        expectedVersionNo, receptionOpen: !current.receptionOpen,
      }), this.setCurrent);
    } else {
      this.beginReview(null);
      this.run(this.api.command<RotatedCode>('POST', this.path() + '/public-code/rotate', { expectedVersionNo }), value => {
        this.setCurrent({ ...current, versionNo: value.versionNo, hasActivePublicCode: value.state === 'active' });
        this.showShare.set(true);
      });
    }
  }

  private readonly setCurrent = (value: Publication) => {
    if (this.review() === 'publish') this.beginReview(null);
    this.publication.set(value);
    const selected = value.formVersionId ?? '';
    this.selected.set(selected);
  };

  private run<T>(operation: Observable<T>, accept: (value: T) => void): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.failed.set(false);
    operation.pipe(throwIfEmpty(), takeUntilDestroyed(this.destroy)).subscribe({
      next: value => {
        this.busy.set(false);
        this.receptionSaving.set(false);
        accept(value);
      },
      error: error => {
        this.busy.set(false);
        this.receptionSaving.set(false);
        this.failed.set(true);
        const { httpStatus } = normalizeApiError(error);
        if (httpStatus && [401, 403, 404].includes(httpStatus)) this.publication.set(null);
      },
    });
  }
}
