import { Component, DestroyRef, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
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
    done: 'Survey lifecycle updated.', error: 'Could not update the Survey. Review its current state before trying again.',
    empty: 'No archived Surveys.', loading: 'Loading archived Surveys…', more: 'Load more',
    failed: 'Could not load archived Surveys.', retry: 'Retry',
  },
  ja: {
    archive: 'アンケートをアーカイブ', restore: 'アンケートを復元', cancel: 'キャンセル', archived: 'アーカイブ済みプロジェクト・グループアンケート',
    archiveNotice: 'このアンケートをアーカイブし、所属するプロジェクトまたはグループ内のキャンペーンを停止しますか？',
    restoreNotice: 'このアンケートを復元しますか？キャンペーンは停止したままです。',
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
    @if (active()?.lifecycleRevision) {
      <button type="button" [disabled]="busy()" (click)="review.set({ row: active()!, archive: true })">{{ labels().archive }}</button>
    }
    <details (toggle)="openArchives($event)">
      <summary>{{ labels().archived }}</summary>
      @if (rows().length > 0) {
        <ul>
          @for (row of rows(); track row.id) {
            <li>
              {{ row.title }}
              <app-aq-form-history [formId]="row.id" [title]="row.title" />
              <button type="button" [disabled]="busy()" (click)="review.set({ row, archive: false })">{{ labels().restore }}</button>
            </li>
          }
        </ul>
      } @else if (readState() === 'ready') {
        <p>{{ labels().empty }}</p>
      }
      @if (readState() === 'loading') { <p role="status">{{ labels().loading }}</p> }
      @if (readState() === 'failed') {
        <p role="alert">{{ labels().failed }}</p>
        <button type="button" (click)="readArchives()">{{ labels().retry }}</button>
      } @else if (cursor() && readState() === 'ready') {
        <button type="button" (click)="readArchives()">{{ labels().more }}</button>
      }
    </details>
    @if (review(); as checked) {
      @if (!checked.archive || checked.row === active()) {
        <p id="aq-project-form-lifecycle-confirm">{{ checked.row.title }} — {{ checked.archive ? labels().archiveNotice : labels().restoreNotice }}</p>
        <button type="button" [disabled]="busy()" aria-describedby="aq-project-form-lifecycle-confirm"
          (click)="apply(checked.row, checked.archive)">{{ checked.archive ? labels().archive : labels().restore }}</button>
        <button type="button" [disabled]="busy()" (click)="review.set(null)">{{ labels().cancel }}</button>
      }
    }
  `,
})
export class AqProjectFormLifecycle {
  readonly eventId = input.required<string>();
  readonly active = input<FormRow | null>(null);
  readonly catalogueRevision = input(0);
  readonly changed = output<void>();
  private readonly api = inject(AqApi);
  private readonly destroy = inject(DestroyRef);
  private readonly i18n = inject(I18nService);
  private generation = 0;
  private archivesOpen = false;
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  protected readonly rows = signal<FormRow[]>([]);
  protected readonly cursor = signal<string | undefined>(undefined);
  protected readonly readState = signal<'idle' | 'loading' | 'ready' | 'failed'>('idle');
  protected readonly busy = signal(false);
  protected readonly review = signal<{ row: FormRow; archive: boolean } | null>(null);
  protected readonly outcome = signal<'done' | 'error' | null>(null);

  constructor() {
    const realtime = inject(RealtimeFacade);
    const owner = createLocalOpaqueId('aq-project-form-lifecycle');
    this.destroy.onDestroy(realtime.registerProtectedStateClearer(owner, () => this.clear()));
    effect(() => {
      this.eventId();
      this.catalogueRevision();
      this.clear();
      if (this.archivesOpen) untracked(() => this.readArchives());
    });
  }

  protected openArchives(event: Event): void {
    this.archivesOpen = (event.currentTarget as HTMLDetailsElement).open;
    if (this.archivesOpen && this.readState() === 'idle') this.readArchives();
  }

  protected readArchives(): void {
    const id = this.eventId();
    if (!id || this.readState() === 'loading') return;
    const generation = this.generation;
    const cursor = this.cursor();
    this.readState.set('loading');
    this.api.read<ArchivedPage>('forms', { eventId: id, state: 'archived', ...(cursor ? { cursor } : {}) })
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: page => {
          if (generation !== this.generation || id !== this.eventId()) return;
          this.rows.update(rows => [...rows, ...page.items]);
          this.cursor.set(page.nextCursor);
          this.readState.set('ready');
        },
        error: () => {
          if (generation !== this.generation || id !== this.eventId()) return;
          this.resetArchivePage();
          this.review.set(null);
          this.readState.set('failed');
        },
      });
  }

  protected apply(row: FormRow, archive: boolean): void {
    const id = this.eventId();
    if (!id || !row.lifecycleRevision || this.busy()) return;
    const generation = this.generation;
    this.busy.set(true);
    this.api.command<boolean>('PATCH', 'events/' + aqSegment(id) + '/forms/' + aqSegment(row.id) + '/lifecycle',
      { state: archive ? 'archived' : 'active', expectedRevision: row.lifecycleRevision })
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: () => this.finish(id, generation, 'done'),
        error: () => this.finish(id, generation, 'error'),
      });
  }

  private finish(id: string, generation: number, outcome: 'done' | 'error'): void {
    if (generation !== this.generation || id !== this.eventId()) return;
    this.clear();
    this.outcome.set(outcome);
    this.changed.emit();
    if (this.archivesOpen) this.readArchives();
  }

  private clear(): void {
    ++this.generation;
    this.resetArchivePage();
    this.busy.set(false);
    this.review.set(null);
    this.outcome.set(null);
  }

  private resetArchivePage(): void {
    this.rows.set([]);
    this.cursor.set(undefined);
    this.readState.set('idle');
  }
}
