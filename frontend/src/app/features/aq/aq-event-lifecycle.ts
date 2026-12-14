import { Component, DestroyRef, computed, effect, inject, input, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { createLocalOpaqueId } from '../../core/security/client-id';
import { AqApi, aqSegment } from './aq-api';

interface EventLifecycle { title: string; state: string; revision: string }

const copy = {
  en: {
    archive: 'Archive Event', restore: 'Restore as draft', cancel: 'Cancel',
    archiveNotice: 'Archive this Event? Public links will be revoked and reception will close.',
    restoreNotice: 'Restore this Event as a draft? Reception will stay closed.',
    analytics: 'View archived Event analytics',
    archived: 'Event archived.', restored: 'Event restored as a draft.',
    failed: 'The Event lifecycle could not be changed. Review the refreshed state and try again.',
  },
  ja: {
    archive: 'イベントをアーカイブ', restore: '下書きとして復元', cancel: 'キャンセル',
    archiveNotice: 'イベントをアーカイブしますか？公開リンクが無効になり、回答受付が停止します。',
    restoreNotice: 'イベントを下書きとして復元しますか？回答受付は停止したままです。',
    analytics: 'アーカイブ済みイベントの分析を表示',
    archived: 'イベントをアーカイブしました。', restored: 'イベントを下書きとして復元しました。',
    failed: 'イベントの状態を変更できませんでした。更新後の状態を確認して再試行してください。',
  },
} as const;

@Component({
  selector: 'app-aq-event-lifecycle',
  imports: [RouterLink],
  host: { '[attr.lang]': 'language()' },
  template: `
    @if (message(); as outcome) { <p role="status">{{ labels()[outcome] }}</p> }
    @if (lifecycle(); as item) {
      @let restoring = item.state === 'archived';
      @if (restoring) {
        <h2>{{ item.title }}</h2>
        <p><a [routerLink]="['/aq/manage', eventId(), 'analytics']">{{ labels().analytics }}</a></p>
      }
      @let reviewed = review();
      @if (reviewed) {
        <p id="aq-event-lifecycle-confirmation">{{ restoring ? labels().restoreNotice : labels().archiveNotice }}</p>
      }
      <button #action type="button" [disabled]="busy()"
        [attr.aria-describedby]="reviewed ? 'aq-event-lifecycle-confirmation' : null"
        (click)="reviewed ? apply(reviewed) : review.set(item)">
        {{ restoring ? labels().restore : labels().archive }}
      </button>
      @if (reviewed) {
        <button type="button" [disabled]="busy()" (click)="review.set(null); action.focus()">{{ labels().cancel }}</button>
      }
    }
  `,
})
export class AqEventLifecycleControls {
  readonly eventId = input.required<string>();
  readonly archived = output<boolean>();
  readonly changed = output<void>();

  private readonly api = inject(AqApi);
  private readonly destroy = inject(DestroyRef);
  private readonly i18n = inject(I18nService);
  private readonly refresh = signal(0);
  private generation = 0;
  private loadedEventId = '';
  protected readonly language = this.i18n.localeTag;
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  protected readonly lifecycle = signal<EventLifecycle | null>(null);
  protected readonly review = signal<EventLifecycle | null>(null);
  protected readonly busy = signal(false);
  protected readonly message = signal<'archived' | 'restored' | 'failed' | null>(null);

  constructor() {
    const realtime = inject(RealtimeFacade);
    const owner = createLocalOpaqueId('event-lifecycle');
    this.destroy.onDestroy(realtime.registerProtectedStateClearer(owner, () => {
      ++this.generation;
      this.lifecycle.set(null);
      this.review.set(null);
      this.busy.set(false);
      this.message.set(null);
      this.archived.emit(false);
    }));
    this.destroy.onDestroy(realtime.registerCatchUp(owner, () => { this.refresh.update(value => value + 1); }));

    effect(onCleanup => {
      const id = this.eventId();
      this.refresh();
      if (id !== this.loadedEventId) {
        this.loadedEventId = id;
        this.message.set(null);
        this.archived.emit(false);
      }
      const generation = ++this.generation;
      this.lifecycle.set(null);
      this.review.set(null);
      this.busy.set(false);
      if (!id) return;
      const request = this.api.read<EventLifecycle>(this.path(id)).subscribe({
        next: item => {
          if (generation !== this.generation) return;
          this.lifecycle.set(item);
          this.archived.emit(item.state === 'archived');
        },
        error: () => { if (generation === this.generation) this.archived.emit(false); },
      });
      onCleanup(() => request.unsubscribe());
    });
  }

  protected apply(reviewed: EventLifecycle): void {
    if (this.busy() || this.lifecycle() !== reviewed) return;
    const id = this.eventId();
    const generation = this.generation;
    const restoring = reviewed.state === 'archived';
    this.busy.set(true);
    this.message.set(null);
    this.api.command<boolean>('PATCH', this.path(id), {
      state: restoring ? 'draft' : 'archived', expectedRevision: reviewed.revision,
    }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: () => {
        if (generation !== this.generation || id !== this.eventId()) return;
        this.archived.emit(!restoring);
        this.message.set(restoring ? 'restored' : 'archived');
        this.refresh.update(value => value + 1);
        this.changed.emit();
      },
      error: () => {
        if (generation !== this.generation || id !== this.eventId()) return;
        this.message.set('failed');
        this.refresh.update(value => value + 1);
      },
    });
  }

  private path(id: string): string {
    return 'events/' + aqSegment(id) + '/lifecycle';
  }
}
