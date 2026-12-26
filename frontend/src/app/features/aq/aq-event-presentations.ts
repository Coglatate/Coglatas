import { afterNextRender, Component, computed, DestroyRef, ElementRef, inject, Injector, NgZone, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { distinctUntilChanged, finalize, forkJoin, map, Subscription, timer } from 'rxjs';
import { normalizeApiError } from '../../core/api/api-error.adapter';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { createLocalOpaqueId } from '../../core/security/client-id';
import { AqApi, AqEventScope, aqSegment, Page } from './aq-api';
import { AQ_PARTICIPANT_COPY } from './aq-participant-copy';
import { AqParticipantEditor } from './aq-participant-editor';
import { AQ_PRESENTATION_COPY } from './aq-presentation-copy';
import { aqPresentationSchedule } from './aq-presentation-schedule';

interface ManagedPresentation {
  presentation: { id: string; eventId: string; title: string; startAt: string; endAt: string; venue?: string | null };
}

const copy = {
  en: {
    navigation: 'Event navigation', management: 'Event management', details: 'Presentation details',
    loading: 'Loading presentations…', reload: 'Reload presentations', unavailable: 'Presentation catalogue unavailable.',
    loadMoreError: 'Could not load more presentations. Try again.', evaluation: 'Evaluation forms',
    assignmentUnavailable: 'Presenter assignment is unavailable for this presentation.',
    creationUnconfirmed: 'Creation could not be confirmed. Check the refreshed catalogue before trying again.',
    upcoming: 'Scheduled', inProgress: 'In progress', ended: 'Ended',
  },
  ja: {
    navigation: '発表イベントのナビゲーション', management: 'イベント管理', details: '発表の詳細',
    loading: '発表を読み込んでいます…', reload: '発表を再読み込み', unavailable: '発表一覧を利用できません。',
    loadMoreError: '発表を追加で読み込めませんでした。もう一度お試しください。', evaluation: '評価フォーム',
    assignmentUnavailable: 'この発表の発表者を割り当てられません。',
    creationUnconfirmed: '発表が追加されたか確認できませんでした。再試行する前に、更新した発表一覧を確認してください。',
    upcoming: '開催予定', inProgress: '開催中', ended: '終了',
  },
} as const;

@Component({
  selector: 'app-aq-event-presentations',
  imports: [RouterLink, AqParticipantEditor],
  templateUrl: './aq-event-presentations.html',
  styleUrls: ['./aq-page.css', './aq-event-presentations.css'],
})
export class AqEventPresentations {
  private readonly api = inject(AqApi);
  private readonly destroy = inject(DestroyRef);
  private readonly i18n = inject(I18nService);
  private readonly injector = inject(Injector);
  private readonly now = signal(Date.now());
  private pageRequest?: Subscription;
  private writeRequest?: Subscription;
  private assignmentTrigger?: HTMLButtonElement;
  private readonly createForm = viewChild<ElementRef<HTMLFormElement>>('createForm');
  protected readonly eventId = signal('');
  protected readonly scope = signal<AqEventScope | null>(null);
  protected readonly page = signal<Page<ManagedPresentation> | null>(null);
  protected readonly search = signal('');
  protected readonly loading = signal(false);
  protected readonly refreshingWhileCreating = signal(false);
  protected readonly creationBlocked = computed(() => this.saving() || this.unavailable() ||
    !!this.activeAssignment() || (this.loading() && !this.refreshingWhileCreating()));
  protected readonly unavailable = signal(false);
  protected readonly pageFailed = signal(false);
  protected readonly assignmentUnavailable = signal(false);
  protected readonly creationUnconfirmed = signal(false);
  protected readonly saving = signal(false);
  protected readonly activeAssignment = signal<ManagedPresentation['presentation'] | null>(null);
  protected readonly notice = signal<'presentationCreated' | 'presentationInvalid' | 'presentationFailed' | null>(null);
  protected readonly localeTag = this.i18n.localeTag;
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  protected readonly presentationLabels = computed(() => AQ_PRESENTATION_COPY[this.i18n.locale()]);
  protected readonly participantLabels = computed(() => AQ_PARTICIPANT_COPY[this.i18n.locale()]);
  private readonly dateFormat = computed(() => new Intl.DateTimeFormat(this.localeTag(), {
    dateStyle: 'medium', timeStyle: 'short',
  }));

  constructor() {
    const realtime = inject(RealtimeFacade);
    this.destroy.onDestroy(realtime.registerProtectedStateClearer(createLocalOpaqueId('event-presentations'), () => {
      this.clear();
      this.unavailable.set(true);
    }));
    this.destroy.onDestroy(realtime.registerCatchUp(createLocalOpaqueId('event-presentations-catch-up'), async () => {
      if (!this.saving() && !this.activeAssignment()) await this.load(this.hasActiveCreation());
    }));
    inject(NgZone).runOutsideAngular(() => {
      timer(30_000, 30_000).pipe(takeUntilDestroyed(this.destroy)).subscribe(() => this.now.set(Date.now()));
    });
    inject(ActivatedRoute).paramMap.pipe(
      map(params => (params.get('eventId') ?? '').toLowerCase()),
      distinctUntilChanged(),
      takeUntilDestroyed(this.destroy),
    ).subscribe(id => {
      this.clear();
      this.eventId.set(id);
      void this.load();
    });
  }

  protected displayDate(value: string): string {
    const time = Date.parse(value);
    return Number.isFinite(time) ? this.dateFormat().format(time) : '—';
  }

  protected scheduleStatus(item: ManagedPresentation['presentation']): string {
    if (this.now() < Date.parse(item.startAt)) return this.labels().upcoming;
    return this.now() < Date.parse(item.endAt) ? this.labels().inProgress : this.labels().ended;
  }

  protected submitSearch(event: Event, input: HTMLInputElement): void {
    event.preventDefault();
    this.search.set(input.value.trim());
    void this.load();
  }

  protected clearSearch(input: HTMLInputElement): void {
    input.value = '';
    this.search.set('');
    void this.load();
    input.focus();
  }

  protected load(preserveCreation = false): Promise<void> {
    const eventId = this.eventId();
    if (!eventId) return Promise.resolve();

    this.pageRequest?.unsubscribe();
    if (!preserveCreation) this.page.set(null);
    this.refreshingWhileCreating.set(preserveCreation);
    this.unavailable.set(false);
    this.pageFailed.set(false);
    this.loading.set(true);
    return new Promise(resolve => {
      this.pageRequest = forkJoin({ scope: this.api.eventScope(eventId), page: this.readPage(eventId) })
        .pipe(takeUntilDestroyed(this.destroy), finalize(() => {
          this.refreshingWhileCreating.set(false);
          resolve();
        })).subscribe({
          next: ({ scope, page }) => {
            if (scope.id !== eventId) {
              this.clear();
              this.unavailable.set(true);
              return;
            }
            this.scope.set(scope);
            this.page.set(page);
            this.loading.set(false);
          },
          error: error => {
            if (this.isAccessLost(error)) this.clear();
            this.loading.set(false);
            this.unavailable.set(true);
          },
        });
    });
  }

  protected loadNext(): void {
    const current = this.page();
    if (!current?.nextCursor || this.loading()) return;

    this.pageFailed.set(false);
    this.loading.set(true);
    this.pageRequest = this.readPage(this.eventId(), current.nextCursor)
      .pipe(takeUntilDestroyed(this.destroy), finalize(() => this.loading.set(false)))
      .subscribe({
        next: page => {
          const rows = new Map(current.items.map(row => [row.presentation.id, row]));
          for (const row of page.items) rows.set(row.presentation.id, row);
          this.page.set({ ...page, items: [...rows.values()] });
        },
        error: error => {
          if (this.isAccessLost(error)) {
            this.clear();
            this.unavailable.set(true);
          } else {
            this.pageFailed.set(true);
          }
        },
      });
  }

  protected create(event: Event, form: HTMLFormElement, title: string, venue: string, start: string, end: string): void {
    event.preventDefault();
    const eventId = this.eventId();
    if (!this.scope() || this.creationBlocked()) return;

    const schedule = aqPresentationSchedule(title, venue, start, end);
    if (!schedule) {
      this.notice.set('presentationInvalid');
      return;
    }

    this.saving.set(true);
    this.notice.set(null);
    this.creationUnconfirmed.set(false);
    this.writeRequest = this.api.command<ManagedPresentation>('POST', this.presentationPath(eventId), { schedule })
      .pipe(takeUntilDestroyed(this.destroy), finalize(() => this.saving.set(false)))
      .subscribe({
        next: () => {
          form.reset();
          this.notice.set('presentationCreated');
          void this.load();
        },
        error: error => {
          if (this.isAccessLost(error)) {
            this.clear();
            this.unavailable.set(true);
          } else {
            const { httpStatus } = normalizeApiError(error);
            if (!httpStatus || httpStatus >= 500) {
              this.creationUnconfirmed.set(true);
              void this.load();
            } else {
              this.notice.set('presentationFailed');
            }
          }
        },
      });
  }

  protected assign(item: ManagedPresentation['presentation'], trigger: HTMLButtonElement): void {
    if (!this.scope()?.projectId || this.activeAssignment()) return;
    this.assignmentUnavailable.set(false);
    this.assignmentTrigger = trigger;
    this.activeAssignment.set(item);
  }

  protected closeAssignments(unavailable = false): void {
    const trigger = this.assignmentTrigger;
    this.assignmentTrigger = undefined;
    this.activeAssignment.set(null);
    this.assignmentUnavailable.set(unavailable);
    afterNextRender(() => trigger?.focus(), { injector: this.injector });
  }

  private readPage(eventId: string, cursor?: string) {
    const search = this.search();
    return this.api.read<Page<ManagedPresentation>>(this.presentationPath(eventId), {
      order: 'schedule', ...(search ? { search } : {}), ...(cursor ? { cursor } : {}),
    }).pipe(map(page => {
      if (page.items.some(row => row.presentation.eventId !== eventId)) {
        throw new Error('Unexpected Event presentation response.');
      }
      return page;
    }));
  }

  private presentationPath(eventId: string): string {
    return 'events/' + aqSegment(eventId) + '/presentations';
  }

  private isAccessLost(error: unknown): boolean {
    const { httpStatus } = normalizeApiError(error);
    return httpStatus === 401 || httpStatus === 403 || httpStatus === 404;
  }

  private hasActiveCreation(): boolean {
    const form = this.createForm()?.nativeElement;
    return !!form && (form.matches(':focus-within') ||
      Array.from(form.querySelectorAll('input')).some(input => input.value !== ''));
  }

  private clear(): void {
    this.pageRequest?.unsubscribe();
    this.writeRequest?.unsubscribe();
    this.assignmentTrigger = undefined;
    this.activeAssignment.set(null);
    this.scope.set(null);
    this.page.set(null);
    this.search.set('');
    this.loading.set(false);
    this.saving.set(false);
    this.notice.set(null);
    this.pageFailed.set(false);
    this.assignmentUnavailable.set(false);
    this.creationUnconfirmed.set(false);
  }
}
