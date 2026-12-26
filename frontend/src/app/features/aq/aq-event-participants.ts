import { afterNextRender, Component, computed, DestroyRef, inject, Injector, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { distinctUntilChanged, finalize, forkJoin, map, Subscription } from 'rxjs';
import { normalizeApiError } from '../../core/api/api-error.adapter';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { createLocalOpaqueId } from '../../core/security/client-id';
import { AqApi, AqEventScope, aqSegment, Page } from './aq-api';
import { AQ_PARTICIPANT_COPY } from './aq-participant-copy';
import { AqParticipantEditor } from './aq-participant-editor';
import { AQ_PRESENTATION_COPY } from './aq-presentation-copy';

interface Presentation {
  presentation: { id: string; eventId: string; title: string; startAt: string; venue: string | null };
}

const copy = {
  en: {
    navigation: 'Event navigation', management: 'Event management', heading: 'Event participants',
    presentations: 'Choose a presentation', loading: 'Loading presentations…', retry: 'Reload presentations',
    unavailable: 'The Event participants workspace is unavailable.',
    pageFailed: 'More presentations could not be loaded. Try again.',
    assignmentUnavailable: 'Participant management is unavailable for this presentation.',
  },
  ja: {
    navigation: '発表イベントのナビゲーション', management: 'イベント管理', heading: 'イベント参加者',
    presentations: '発表を選択', loading: '発表を読み込んでいます…', retry: '発表を再読み込み',
    unavailable: 'イベントの参加者管理を利用できません。',
    pageFailed: '発表を追加で読み込めませんでした。もう一度お試しください。',
    assignmentUnavailable: 'この発表の参加者管理を利用できません。',
  },
} as const;

@Component({
  selector: 'app-aq-event-participants',
  imports: [RouterLink, AqParticipantEditor],
  templateUrl: './aq-event-participants.html',
  styleUrl: './aq-page.css',
})
export class AqEventParticipants {
  private readonly api = inject(AqApi);
  private readonly destroy = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly i18n = inject(I18nService);
  private request?: Subscription;
  private trigger?: HTMLButtonElement;
  protected readonly eventId = signal('');
  protected readonly scope = signal<AqEventScope | null>(null);
  protected readonly presentations = signal<Page<Presentation> | null>(null);
  protected readonly active = signal<Presentation['presentation'] | null>(null);
  protected readonly loading = signal(false);
  protected readonly unavailable = signal(false);
  protected readonly pageFailed = signal(false);
  protected readonly assignmentUnavailable = signal(false);
  protected readonly localeTag = this.i18n.localeTag;
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  protected readonly participantLabels = computed(() => AQ_PARTICIPANT_COPY[this.i18n.locale()]);
  protected readonly presentationLabels = computed(() => AQ_PRESENTATION_COPY[this.i18n.locale()]);
  private readonly dateFormat = computed(() => new Intl.DateTimeFormat(this.localeTag(), {
    dateStyle: 'medium', timeStyle: 'short',
  }));

  constructor() {
    const realtime = inject(RealtimeFacade);
    this.destroy.onDestroy(realtime.registerProtectedStateClearer(createLocalOpaqueId('event-participants'), () => {
      this.clear();
      this.unavailable.set(true);
    }));
    this.destroy.onDestroy(realtime.registerCatchUp(createLocalOpaqueId('event-participants-catch-up'), async () => {
      if (!this.active()) await this.load();
    }));
    inject(ActivatedRoute).paramMap.pipe(
      map(params => (params.get('eventId') ?? '').toLowerCase()),
      distinctUntilChanged(),
      takeUntilDestroyed(this.destroy),
    ).subscribe(id => {
      this.eventId.set(id);
      void this.load();
    });
  }

  protected displayDate(value: string): string {
    const time = Date.parse(value);
    return Number.isFinite(time) ? this.dateFormat().format(time) : '—';
  }

  protected load(): Promise<void> {
    this.clear();
    const id = this.eventId();
    if (!id) return Promise.resolve();
    this.loading.set(true);
    return new Promise(resolve => {
      this.request = forkJoin({ scope: this.api.eventScope(id), page: this.readPage(id) })
        .pipe(takeUntilDestroyed(this.destroy), finalize(resolve)).subscribe({
          next: ({ scope, page }) => {
            this.loading.set(false);
            if (scope.id !== id || !scope.projectId) {
              this.unavailable.set(true);
              return;
            }
            this.scope.set(scope);
            this.presentations.set(page);
          },
          error: () => {
            this.loading.set(false);
            this.unavailable.set(true);
          },
        });
    });
  }

  protected loadNext(): void {
    const current = this.presentations();
    if (!current?.nextCursor || this.loading() || this.active()) return;
    this.loading.set(true);
    this.pageFailed.set(false);
    this.request = this.readPage(this.eventId(), current.nextCursor).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: page => {
        this.loading.set(false);
        const seen = new Set(current.items.map(row => row.presentation.id));
        this.presentations.set({ ...page, items: [...current.items, ...page.items.filter(row => !seen.has(row.presentation.id))] });
      },
      error: error => {
        this.loading.set(false);
        const { httpStatus } = normalizeApiError(error);
        if (httpStatus === 401 || httpStatus === 403 || httpStatus === 404) {
          this.clear();
          this.unavailable.set(true);
        } else {
          this.pageFailed.set(true);
        }
      },
    });
  }

  protected select(item: Presentation['presentation'], button: HTMLButtonElement): void {
    if (this.active() || this.loading()) return;
    this.trigger = button;
    this.assignmentUnavailable.set(false);
    this.active.set(item);
  }

  protected close(accessLost = false): void {
    const trigger = this.trigger;
    this.trigger = undefined;
    this.active.set(null);
    this.assignmentUnavailable.set(accessLost);
    afterNextRender(() => trigger?.focus(), { injector: this.injector });
  }

  private readPage(eventId: string, cursor?: string) {
    return this.api.read<Page<Presentation>>('events/' + aqSegment(eventId) + '/presentations',
      { order: 'schedule', ...(cursor ? { cursor } : {}) }).pipe(map(page => {
        if (page.items.some(row => row.presentation.eventId !== eventId)) {
          throw new Error('Unexpected Event presentation response.');
        }
        return page;
      }));
  }

  private clear(): void {
    this.request?.unsubscribe();
    this.trigger = undefined;
    this.scope.set(null);
    this.presentations.set(null);
    this.active.set(null);
    this.loading.set(false);
    this.unavailable.set(false);
    this.pageFailed.set(false);
    this.assignmentUnavailable.set(false);
  }
}
