import { afterNextRender, Component, computed, DestroyRef, ElementRef, inject, Injector, signal, viewChild, viewChildren } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { distinctUntilChanged, firstValueFrom, forkJoin, map } from 'rxjs';
import { normalizeApiError } from '../../core/api/api-error.adapter';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { createLocalOpaqueId } from '../../core/security/client-id';
import { AqApi, AqEventScope, Page, aqSegment } from './aq-api';
import { AqEventDetailsEditor } from './aq-event-details-editor';
import { AQ_PRESENTATION_COPY } from './aq-presentation-copy';

interface ScheduledPresentation {
  presentation: { id: string; eventId: string; title: string; startAt: string; endAt: string; venue: string | null };
  versionNo: number;
}

const copy = {
  en: {
    navigation: 'Event navigation', management: 'Event management', title: 'Event schedule',
    dates: 'Event dates', agenda: 'Presentation agenda', loading: 'Loading schedule…',
    unavailable: 'The event schedule is unavailable.',
    retry: 'Reload schedule', saved: 'Event dates saved.', reschedule: 'Reschedule',
  },
  ja: {
    navigation: '発表イベントのナビゲーション', management: 'イベント管理', title: 'イベントスケジュール',
    dates: 'イベントの開催日時', agenda: '発表スケジュール', loading: 'スケジュールを読み込んでいます…',
    unavailable: 'イベントのスケジュールを取得できません。',
    retry: 'スケジュールを再読み込み', saved: 'イベントの開催日時を保存しました。', reschedule: '発表日時を変更',
  },
} as const;

function utcInput(value: string): string {
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString().slice(0, -1) : '';
}

@Component({
  selector: 'app-aq-event-schedule',
  imports: [RouterLink, AqEventDetailsEditor],
  templateUrl: './aq-event-schedule.html',
  styleUrl: './aq-page.css',
})
export class AqEventSchedule {
  private readonly api = inject(AqApi);
  private readonly destroy = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly i18n = inject(I18nService);
  private readonly eventDatesEditor = viewChild(AqEventDetailsEditor);
  private readonly agendaHeading = viewChild<ElementRef<HTMLHeadingElement>>('agendaHeading');
  private readonly editStart = viewChild<ElementRef<HTMLInputElement>>('editStart');
  private generation = 0;
  private readonly editButtons = viewChildren<ElementRef<HTMLButtonElement>>('trigger');
  protected readonly eventId = signal('');
  protected readonly scope = signal<AqEventScope | null>(null);
  protected readonly agenda = signal<Page<ScheduledPresentation> | null>(null);
  protected readonly initialLoading = signal(false);
  protected readonly agendaLoading = signal(false);
  protected readonly unavailable = signal(false);
  protected readonly saving = signal(false);
  protected readonly editing = signal<ScheduledPresentation | null>(null);
  protected readonly status = signal<'saved' | 'presentationSaved' | null>(null);
  protected readonly error = signal<'presentationConflict' | 'presentationInvalid' | 'presentationFailed' | null>(null);
  protected readonly localeTag = this.i18n.localeTag;
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  protected readonly presentationLabels = computed(() => AQ_PRESENTATION_COPY[this.i18n.locale()]);
  protected readonly editDates = computed(() => {
    const active = this.editing()?.presentation;
    return active ? { start: utcInput(active.startAt), end: utcInput(active.endAt) } : null;
  });

  private readonly dateFormat = computed(() => new Intl.DateTimeFormat(this.i18n.localeTag(), {
    timeZone: 'UTC', timeZoneName: 'short', year: 'numeric', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit',
  }));

  constructor() {
    const realtime = inject(RealtimeFacade);
    this.destroy.onDestroy(realtime.registerProtectedStateClearer(createLocalOpaqueId('event-schedule'), () => {
      this.reset();
      this.unavailable.set(true);
    }));
    this.destroy.onDestroy(realtime.registerCatchUp(createLocalOpaqueId('event-schedule-catch-up'), async () => {
      if (!this.saving() && !this.editing() && !this.eventDatesEditor()?.hasOpenEdit()) await this.load();
    }));
    inject(ActivatedRoute).paramMap.pipe(
      map(params => params.get('eventId') ?? ''), distinctUntilChanged(), takeUntilDestroyed(this.destroy),
    ).subscribe(id => {
      this.eventId.set(id);
      void this.load();
    });
  }

  protected display(value: string | undefined): string {
    const time = Date.parse(value ?? '');
    return Number.isFinite(time) ? this.dateFormat().format(time) : '—';
  }

  protected async load(preserveStatus = false): Promise<void> {
    const id = this.eventId();
    this.reset(preserveStatus);
    if (!id) return;
    const generation = this.generation;
    this.initialLoading.set(true);
    try {
      const { scope, agenda } = await firstValueFrom(forkJoin({
        scope: this.api.eventScope(id),
        agenda: this.readAgenda(id),
      }).pipe(takeUntilDestroyed(this.destroy)));
      if (generation !== this.generation) return;
      if (scope.id !== id || !scope.projectId) {
        this.unavailable.set(true);
        return;
      }
      this.scope.set(scope);
      this.agenda.set(agenda);
    } catch {
      if (generation === this.generation) this.unavailable.set(true);
    } finally {
      if (generation === this.generation) this.initialLoading.set(false);
    }
  }

  protected reloadSavedEvent(): void {
    this.status.set('saved');
    void this.load(true);
  }

  protected loadNext(): void {
    const id = this.eventId();
    const current = this.agenda();
    const cursor = current?.nextCursor;
    if (!cursor || this.agendaLoading() || this.saving()) return;
    const generation = this.generation;
    this.agendaLoading.set(true);
    this.error.set(null);
    this.readAgenda(id, cursor).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: page => {
        if (generation !== this.generation) return;
        const seen = new Set(current.items.map(item => item.presentation.id));
        this.agenda.set({ ...page, items: [...current.items, ...page.items.filter(item => !seen.has(item.presentation.id))] });
        this.agendaLoading.set(false);
      },
      error: error => {
        if (generation !== this.generation) return;
        this.agendaLoading.set(false);
        this.handleError(error);
      },
    });
  }

  protected startEdit(row: ScheduledPresentation): void {
    if (row.presentation.eventId !== this.eventId() || this.saving() || this.error() === 'presentationConflict') return;
    this.error.set(null);
    this.status.set(null);
    this.editing.set(row);
    afterNextRender(() => this.editStart()?.nativeElement.focus(), { injector: this.injector });
  }

  protected cancelEdit(): void {
    if (this.saving()) return;
    const id = this.editing()?.presentation.id;
    this.editing.set(null);
    if (this.error() !== 'presentationConflict') this.error.set(null);
    afterNextRender(() => {
      const trigger = this.editButtons().find(button => !button.nativeElement.disabled &&
        button.nativeElement.dataset['presentationId'] === id);
      (trigger?.nativeElement ?? this.agendaHeading()?.nativeElement)?.focus();
    }, { injector: this.injector });
  }

  protected savePresentation(event: SubmitEvent, start: string, end: string, venue: string): void {
    event.preventDefault();
    const row = this.editing();
    const id = this.eventId();
    if (!row || row.presentation.eventId !== id || this.saving() || this.error() === 'presentationConflict') return;
    const current = row.presentation;
    const enteredStart = Date.parse(start + 'Z');
    const enteredEnd = Date.parse(end + 'Z');
    if (!(enteredStart < enteredEnd) || venue.trim().length > 300) {
      this.error.set('presentationInvalid');
      return;
    }
    const startAt = enteredStart === Date.parse(current.startAt) ? current.startAt : new Date(enteredStart).toISOString();
    const endAt = enteredEnd === Date.parse(current.endAt) ? current.endAt : new Date(enteredEnd).toISOString();
    const nextVenue = venue.trim() || null;
    if (startAt === current.startAt && endAt === current.endAt && nextVenue === (current.venue ?? null)) {
      this.cancelEdit();
      return;
    }
    const generation = this.generation;
    this.error.set(null);
    this.saving.set(true);
    this.api.command<ScheduledPresentation>('PATCH', this.presentationsPath(id) + '/' + aqSegment(current.id), {
      expectedVersionNo: row.versionNo, schedule: { title: current.title, startAt, endAt, venue: nextVenue },
    }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: saved => {
        if (generation !== this.generation) return;
        this.saving.set(false);
        if (saved?.presentation.id !== current.id || saved.presentation.eventId !== id || saved.versionNo <= row.versionNo) {
          this.error.set('presentationConflict');
          return;
        }
        this.status.set('presentationSaved');
        void this.load(true).then(() => afterNextRender(
          () => this.agendaHeading()?.nativeElement.focus(), { injector: this.injector },
        ));
      },
      error: error => {
        if (generation !== this.generation) return;
        this.saving.set(false);
        this.handleError(error);
      },
    });
  }

  private readAgenda(eventId: string, cursor?: string) {
    return this.api.read<Page<ScheduledPresentation>>(this.presentationsPath(eventId),
      { order: 'schedule', ...(cursor ? { cursor } : {}) }).pipe(map(page => {
        if (page.items.some(item => item.presentation.eventId !== eventId)) throw new Error('Unexpected Event agenda response.');
        return page;
      }));
  }

  private presentationsPath(eventId: string): string {
    return 'events/' + aqSegment(eventId) + '/presentations';
  }

  private reset(preserveStatus = false): void {
    ++this.generation;
    this.initialLoading.set(false);
    this.agendaLoading.set(false);
    this.saving.set(false);
    this.unavailable.set(false);
    this.scope.set(null);
    this.agenda.set(null);
    this.editing.set(null);
    this.error.set(null);
    if (!preserveStatus) this.status.set(null);
  }

  private handleError(error: unknown): void {
    const { httpStatus } = normalizeApiError(error);
    if (httpStatus === 401 || httpStatus === 403 || httpStatus === 404) {
      this.reset();
      this.unavailable.set(true);
      return;
    }
    this.error.set(httpStatus === 409 ? 'presentationConflict' : 'presentationFailed');
  }
}
