import { ChangeDetectorRef, Component, DestroyRef, ElementRef, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { normalizeApiError } from '../../core/api/api-error.adapter';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { createLocalOpaqueId } from '../../core/security/client-id';
import { AqApi, aqSegment } from './aq-api';
import { AqFormHistory } from './aq-form-history';

interface FormRow { id: string; title: string; lifecycleRevision?: string }
interface ArchivedPage { items: FormRow[]; nextCursor?: string }

const copy = {
  en: {
    archive: 'Archive Survey', restore: 'Restore Survey', cancel: 'Cancel', archived: 'Archived Project and Group Surveys',
    archiveNotice: 'Archive this Survey and close its campaigns across its owning Project or Group?',
    restoreNotice: 'Restore this Survey? Its campaigns will stay closed.',
    reviewChanged: 'The Survey catalogue changed. Review the current Survey before confirming again.',
    done: 'Survey lifecycle updated.', error: 'Could not update the Survey. Review its current state before trying again.',
    empty: 'No archived Surveys.', loading: 'Loading archived Surveys…', more: 'Load more',
    failed: 'Could not load archived Surveys.', retry: 'Retry',
  },
  ja: {
    archive: 'アンケートをアーカイブ', restore: 'アンケートを復元', cancel: 'キャンセル', archived: 'アーカイブ済みプロジェクト・グループアンケート',
    archiveNotice: 'このアンケートをアーカイブし、所属するプロジェクトまたはグループ内のキャンペーンを停止しますか？',
    restoreNotice: 'このアンケートを復元しますか？キャンペーンは停止したままです。',
    reviewChanged: 'アンケート一覧が更新されました。再度確定する前に、現在のアンケートを確認してください。',
    done: 'アンケートの状態を更新しました。', error: 'アンケートを更新できませんでした。現在の状態を確認してから再試行してください。',
    empty: 'アーカイブ済みアンケートはありません。', loading: 'アーカイブ済みアンケートを読み込み中…', more: 'さらに読み込む',
    failed: 'アーカイブ済みアンケートを読み込めませんでした。', retry: '再試行',
  },
} as const;

@Component({
  selector: 'app-aq-project-form-lifecycle',
  imports: [AqFormHistory],
  template: `
    @if (outcome(); as message) { <p role="status">{{ labels()[message] }}</p> }
    @if (active(); as row) {
      @if (row.lifecycleRevision) {
        <button #archiveAction type="button" [disabled]="busy()" aria-haspopup="dialog"
          (click)="openReview(row, true, archiveAction, reviewDialog, cancelAction)">{{ labels().archive }}</button>
      }
    }
    <details (toggle)="openArchives($event)">
      <summary #archiveSummary>{{ labels().archived }}</summary>
      @if (rows().length > 0) {
        <ul>
          @for (row of rows(); track row.id) {
            <li>
              {{ row.title }}
              <app-aq-form-history [formId]="row.id" [title]="row.title" />
              <button #restoreAction type="button" [disabled]="busy()" aria-haspopup="dialog"
                (click)="openReview(row, false, restoreAction, reviewDialog, cancelAction)">{{ labels().restore }}</button>
            </li>
          }
        </ul>
      } @else if (readState() === 'ready') {
        <p>{{ labels().empty }}</p>
      }
      @if (readState() === 'loading') { <p role="status">{{ labels().loading }}</p> }
      @if (readState() === 'failed') {
        <p role="alert">{{ labels().failed }}</p>
      }
      @if (cursor() || readState() === 'failed') {
        <button type="button" [attr.aria-disabled]="readState() === 'loading' ? 'true' : null"
          (click)="readArchives()">{{ readState() === 'failed' ? labels().retry : labels().more }}</button>
      }
    </details>
    <dialog #reviewDialog [attr.aria-labelledby]="titleId" [attr.aria-describedby]="noticeId"
      (cancel)="$event.preventDefault(); closeReview()">
      @if (review(); as checked) {
        <h3 [id]="titleId">{{ checked.archive ? labels().archive : labels().restore }} · {{ checked.row.title }}</h3>
        <p [id]="noticeId">{{ checked.archive ? labels().archiveNotice : labels().restoreNotice }}</p>
      }
      <button #cancelAction type="button" autofocus [attr.aria-disabled]="busy() ? 'true' : null"
        (click)="closeReview()">{{ labels().cancel }}</button>
      <button type="button" [disabled]="busy()" (click)="apply(archiveSummary)">
        {{ review()?.archive ? labels().archive : labels().restore }}
      </button>
    </dialog>
  `,
})
export class AqProjectFormLifecycle {
  readonly eventId = input.required<string>();
  readonly active = input<FormRow | null>(null);
  readonly catalogueRevision = input(0);
  readonly changed = output<string>();
  private readonly api = inject(AqApi);
  private readonly view = inject(ChangeDetectorRef);
  private readonly archiveSummary = viewChild<ElementRef<HTMLElement>>('archiveSummary');
  private readonly destroy = inject(DestroyRef);
  private readonly i18n = inject(I18nService);
  private generation = 0;
  private archivesOpen = false;
  private loadedEventId = '';
  private reviewDialog: HTMLDialogElement | null = null;
  private reviewTrigger: HTMLButtonElement | null = null;
  protected readonly titleId = createLocalOpaqueId('aq-form-review');
  protected readonly noticeId = this.titleId + '-notice';
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  protected readonly rows = signal<FormRow[]>([]);
  protected readonly cursor = signal<string | undefined>(undefined);
  protected readonly readState = signal<'idle' | 'loading' | 'ready' | 'failed'>('idle');
  protected readonly busy = signal(false);
  protected readonly review = signal<{ row: FormRow; archive: boolean } | null>(null);
  protected readonly outcome = signal<'done' | 'error' | 'reviewChanged' | null>(null);

  constructor() {
    const realtime = inject(RealtimeFacade);
    const owner = createLocalOpaqueId('aq-project-form-lifecycle');
    this.destroy.onDestroy(realtime.registerProtectedStateClearer(owner, () => this.clear()));
    effect(() => {
      const eventId = this.eventId();
      this.catalogueRevision();
      const sameEvent = eventId === this.loadedEventId;
      if (sameEvent && untracked(this.busy)) return;
      const checked = untracked(this.review);
      if (sameEvent && checked && !checked.archive && this.archivesOpen) {
        ++this.generation;
        this.readState.set('idle');
        untracked(() => this.readArchives(true));
        return;
      }
      const reviewChanged = sameEvent && checked !== null;
      this.loadedEventId = eventId;
      this.clear(reviewChanged ? untracked(this.archiveSummary)?.nativeElement : undefined);
      if (reviewChanged) this.outcome.set('reviewChanged');
      if (this.archivesOpen) untracked(() => this.readArchives());
    });
  }

  protected openArchives(event: Event): void {
    this.archivesOpen = (event.currentTarget as HTMLDetailsElement).open;
    if (this.archivesOpen && this.readState() === 'idle') this.readArchives();
  }

  protected readArchives(refresh = false): void {
    const id = this.eventId();
    if (!id || this.readState() === 'loading') return;
    const generation = this.generation;
    const cursor = refresh ? undefined : this.cursor();
    this.readState.set('loading');
    this.api.read<ArchivedPage>('forms', { eventId: id, state: 'archived', ...(cursor ? { cursor } : {}) })
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: page => {
          if (generation !== this.generation || id !== this.eventId()) return;
          this.rows.update(rows => {
            const byId = new Map((refresh ? [] : rows).map(row => [row.id, row]));
            for (const row of page.items) byId.set(row.id, row);
            return [...byId.values()];
          });
          const checked = this.review();
          if (refresh && checked && !checked.archive && !page.items.some(row =>
            row.id === checked.row.id && row.lifecycleRevision === checked.row.lifecycleRevision)) {
            this.dismissReview(this.archiveSummary()?.nativeElement);
            this.outcome.set('reviewChanged');
          }
          this.cursor.set(page.nextCursor === cursor ? undefined : page.nextCursor);
          this.readState.set('ready');
        },
        error: error => {
          if (generation !== this.generation || id !== this.eventId()) return;
          const status = normalizeApiError(error).httpStatus ?? 0;
          if (!cursor || (status !== 0 && status !== 408 && status !== 429 && status < 500)) {
            this.resetArchivePage();
            this.closeReview();
          }
          this.readState.set('failed');
        },
      });
  }

  protected openReview(row: FormRow, archive: boolean, trigger: HTMLButtonElement, dialog: HTMLDialogElement, cancel: HTMLButtonElement): void {
    if (!row.lifecycleRevision || this.busy() || dialog.open) return;
    this.review.set({ row, archive });
    this.reviewTrigger = trigger;
    this.reviewDialog = dialog;
    // Render the accessible name and description before the browser moves focus.
    this.view.detectChanges();
    dialog.showModal();
    cancel.focus();
  }

  protected closeReview(): void {
    if (!this.busy()) this.dismissReview();
  }

  protected apply(focusAfter: HTMLElement): void {
    const id = this.eventId();
    const checked = this.review();
    if (!id || !checked || this.busy()) return;
    const { row, archive } = checked;
    const current = archive ? this.active() : this.rows().find(item => item.id === row.id);
    if (!row.lifecycleRevision || current?.id !== row.id || current.lifecycleRevision !== row.lifecycleRevision) {
      this.dismissReview(focusAfter);
      this.outcome.set('reviewChanged');
      return;
    }
    const generation = this.generation;
    this.busy.set(true);
    this.api.command<boolean>('PATCH', 'events/' + aqSegment(id) + '/forms/' + aqSegment(row.id) + '/lifecycle',
      { state: archive ? 'archived' : 'active', expectedRevision: row.lifecycleRevision })
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: () => this.finish(id, generation, focusAfter, 'done', archive ? '' : row.id),
        error: () => this.finish(id, generation, focusAfter, 'error'),
      });
  }

  private finish(id: string, generation: number, focusAfter: HTMLElement, outcome: 'done' | 'error', restoredId = ''): void {
    if (generation !== this.generation || id !== this.eventId()) return;
    this.clear(focusAfter);
    this.outcome.set(outcome);
    this.changed.emit(restoredId);
    if (this.archivesOpen) this.readArchives();
  }

  private clear(focusAfter?: HTMLElement): void {
    ++this.generation;
    this.resetArchivePage();
    this.busy.set(false);
    this.dismissReview(focusAfter);
    this.outcome.set(null);
  }

  private dismissReview(focusAfter?: HTMLElement): void {
    this.reviewDialog?.close();
    const target = focusAfter ?? this.reviewTrigger;
    if (target?.isConnected) target.focus();
    this.reviewDialog = null;
    this.reviewTrigger = null;
    this.review.set(null);
  }

  private resetArchivePage(): void {
    this.rows.set([]);
    this.cursor.set(undefined);
    this.readState.set('idle');
  }
}
