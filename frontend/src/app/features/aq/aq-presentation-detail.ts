import { afterNextRender, Component, computed, DestroyRef, ElementRef, inject, Injector, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { distinctUntilChanged, forkJoin, map } from 'rxjs';
import { normalizeApiError } from '../../core/api/api-error.adapter';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { createLocalOpaqueId } from '../../core/security/client-id';
import { AqApi, AqEventScope, aqSegment } from './aq-api';
import { AqParticipantEditor } from './aq-participant-editor';
import { AQ_PARTICIPANT_COPY } from './aq-participant-copy';
import { AQ_PRESENTATION_COPY } from './aq-presentation-copy';

interface PresentationDetail {
  versionNo: number;
  presentation: { id: string; eventId: string; title: string; startAt: string; endAt: string; venue: string | null };
}

const copy = {
  en: {
    navigation: 'Presentation navigation', management: 'Event management', schedule: 'Event schedule',
    heading: 'Presentation details', loading: 'Loading presentation…', unavailable: 'The presentation is unavailable.',
    reload: 'Reload presentation', rename: 'Edit presentation title', participants: 'Participants',
    participantUnavailable: 'Participant management is unavailable for this presentation.',
  },
  ja: {
    navigation: '発表のナビゲーション', management: 'イベント管理', schedule: 'イベントスケジュール',
    heading: '発表の詳細', loading: '発表を読み込んでいます…', unavailable: '発表の詳細を取得できません。',
    reload: '発表を再読み込み', rename: '発表名を変更', participants: '参加者',
    participantUnavailable: 'この発表の参加者管理を利用できません。',
  },
} as const;

@Component({
  selector: 'app-aq-presentation-detail',
  imports: [RouterLink, AqParticipantEditor],
  templateUrl: './aq-presentation-detail.html',
  styleUrl: './aq-page.css',
})
export class AqPresentationDetail {
  private readonly api = inject(AqApi);
  private readonly i18n = inject(I18nService);
  private readonly destroy = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private generation = 0;
  protected readonly ids = signal({ eventId: '', presentationId: '' });
  protected readonly detail = signal<{ event: AqEventScope; current: PresentationDetail } | null>(null);
  protected readonly loading = signal(false);
  protected readonly unavailable = signal(false);
  protected readonly editorOpen = signal(false);
  protected readonly participantsOpen = signal(false);
  protected readonly participantsUnavailable = signal(false);
  protected readonly saving = signal(false);
  protected readonly feedback = signal<'presentationSaved' | 'presentationInvalid' | 'presentationConflict' | 'presentationFailed' | null>(null);
  protected readonly localeTag = this.i18n.localeTag;
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  protected readonly presentationLabels = computed(() => AQ_PRESENTATION_COPY[this.i18n.locale()]);
  protected readonly assignmentLabels = computed(() => AQ_PARTICIPANT_COPY[this.i18n.locale()]);
  private readonly titleInput = viewChild<ElementRef<HTMLInputElement>>('titleInput');
  private readonly editTitleButton = viewChild<ElementRef<HTMLButtonElement>>('editTitleButton');
  private readonly participantButton = viewChild<ElementRef<HTMLButtonElement>>('participantButton');
  private readonly heading = viewChild<ElementRef<HTMLHeadingElement>>('heading');
  private readonly dateFormat = computed(() => new Intl.DateTimeFormat(this.i18n.localeTag(), {
    timeZone: 'UTC', timeZoneName: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  }));

  constructor() {
    const realtime = inject(RealtimeFacade);
    this.destroy.onDestroy(realtime.registerProtectedStateClearer(createLocalOpaqueId('presentation-detail'), () => {
      this.reset();
      this.unavailable.set(true);
    }));
    this.destroy.onDestroy(realtime.registerCatchUp(createLocalOpaqueId('presentation-detail-catch-up'), () => {
      // An authorization reset removes the detail before catch-up. A regular
      // reconnect can refresh the same presentation without replacing its controls.
      if (!this.editorOpen() && !this.participantsOpen()) this.load({ retainCurrent: !!this.detail() });
    }));
    inject(ActivatedRoute).paramMap.pipe(
      map(params => ({ eventId: (params.get('eventId') ?? '').toLowerCase(),
        presentationId: (params.get('presentationId') ?? '').toLowerCase() })),
      distinctUntilChanged((a, b) => a.eventId === b.eventId && a.presentationId === b.presentationId),
      takeUntilDestroyed(this.destroy),
    ).subscribe(ids => {
      this.ids.set(ids);
      this.load();
    });
  }

  protected load({ restoreParticipantFocus = false, retainCurrent = false } = {}): void {
    if (retainCurrent) ++this.generation;
    else this.reset();
    const ids = this.ids();
    if (!ids.eventId || !ids.presentationId) return;
    const generation = this.generation;
    this.loading.set(true);
    forkJoin({ event: this.api.eventScope(ids.eventId), current: this.api.read<PresentationDetail>(this.path()) })
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: detail => {
          if (generation !== this.generation) return;
          this.loading.set(false);
          if (detail.event.id !== ids.eventId || !detail.event.projectId || !this.matches(detail.current)) {
            this.reset();
            this.unavailable.set(true);
            return;
          }
          if (retainCurrent && this.editorOpen()) return;
          const current = this.detail()?.current;
          if (!current || detail.current.versionNo >= current.versionNo) this.detail.set(detail);
          if (restoreParticipantFocus) this.focusParticipants();
        },
        error: () => {
          if (generation !== this.generation) return;
          this.reset();
          this.unavailable.set(true);
        },
      });
  }

  protected display(value: string): string {
    const time = Date.parse(value);
    return Number.isFinite(time) ? this.dateFormat().format(time) : '—';
  }

  protected startTitle(): void {
    if (this.participantsOpen()) return;
    this.feedback.set(null);
    this.editorOpen.set(true);
    afterNextRender(() => this.titleInput()?.nativeElement.focus(), { injector: this.injector });
  }

  protected closeTitle(): void {
    this.editorOpen.set(false);
    afterNextRender(() => this.editTitleButton()?.nativeElement.focus(), { injector: this.injector });
  }

  protected saveTitle(event: SubmitEvent, value: string): void {
    event.preventDefault();
    const detail = this.detail();
    if (!detail || this.saving() || this.feedback() === 'presentationConflict') return;
    const title = value.trim();
    if (!title || title.length > 200) {
      this.feedback.set('presentationInvalid');
      return;
    }
    const { current } = detail;
    if (title === current.presentation.title) {
      this.closeTitle();
      return;
    }

    const { startAt, endAt, venue } = current.presentation;
    const generation = this.generation;
    this.saving.set(true);
    this.feedback.set(null);
    this.api.command<PresentationDetail>('PATCH', this.path(), {
      expectedVersionNo: current.versionNo, schedule: { title, startAt, endAt, venue },
    }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: updated => {
        if (generation !== this.generation) return;
        this.saving.set(false);
        if (!this.matches(updated) || updated.versionNo <= current.versionNo) {
          this.feedback.set('presentationConflict');
          return;
        }
        this.detail.set({ ...detail, current: updated });
        this.feedback.set('presentationSaved');
        this.closeTitle();
      },
      error: error => {
        if (generation !== this.generation) return;
        this.saving.set(false);
        const { httpStatus } = normalizeApiError(error);
        if (httpStatus === 401 || httpStatus === 403 || httpStatus === 404) {
          this.reset();
          this.unavailable.set(true);
        } else {
          this.feedback.set(httpStatus === 409 ? 'presentationConflict' : 'presentationFailed');
        }
      },
    });
  }

  protected openParticipants(): void {
    if (this.editorOpen() || this.saving()) return;
    this.participantsUnavailable.set(false);
    this.participantsOpen.set(true);
  }

  protected closeParticipants(accessLost = false): void {
    if (!accessLost) {
      this.load({ restoreParticipantFocus: true });
      return;
    }
    this.participantsOpen.set(false);
    this.participantsUnavailable.set(true);
    this.focusParticipants();
  }

  private focusParticipants(): void {
    afterNextRender(() => (this.participantButton()?.nativeElement ?? this.heading()?.nativeElement)?.focus(),
      { injector: this.injector });
  }

  private path(): string {
    const { eventId, presentationId } = this.ids();
    return 'events/' + aqSegment(eventId) + '/presentations/' + aqSegment(presentationId);
  }

  private matches(detail: PresentationDetail): boolean {
    return detail?.presentation?.id === this.ids().presentationId && detail.presentation.eventId === this.ids().eventId;
  }

  private reset(): void {
    ++this.generation;
    this.detail.set(null);
    this.loading.set(false);
    this.unavailable.set(false);
    this.editorOpen.set(false);
    this.participantsOpen.set(false);
    this.participantsUnavailable.set(false);
    this.saving.set(false);
    this.feedback.set(null);
  }
}
