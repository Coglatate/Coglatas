import { afterNextRender, Component, computed, DestroyRef, ElementRef, inject, Injector, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { distinctUntilChanged, firstValueFrom, forkJoin, map } from 'rxjs';
import { normalizeApiError } from '../../core/api/api-error.adapter';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { createLocalOpaqueId } from '../../core/security/client-id';
import { AqApi, aqSegment } from './aq-api';
import { RECEPTION_DATE_COPY } from './aq-reception-copy';
import { formatReceptionTime, receptionInstant } from './aq-reception-time';

interface Reception {
  versionNo: number;
  settings: { startAt: string; endAt: string; timeZone: string; receptionStopped: boolean };
}

const labels = {
  en: {
    back: 'Event management', loading: 'Loading reception settings…', unavailable: 'Reception settings are unavailable.',
    failed: 'Reception settings could not be saved.', navigation: 'Event navigation', retry: 'Reload reception settings',
  },
  ja: {
    back: 'イベント管理', loading: '受付設定を読み込んでいます…', unavailable: '受付設定を取得できません。',
    failed: '受付設定を保存できませんでした。', navigation: 'イベントのナビゲーション', retry: '受付設定を再読み込み',
  },
};

@Component({
  selector: 'app-aq-event-reception',
  imports: [RouterLink],
  templateUrl: './aq-event-reception.html',
  styleUrl: './aq-page.css',
})
export class AqEventReception {
  private readonly api = inject(AqApi);
  private readonly destroy = inject(DestroyRef);
  private readonly i18n = inject(I18nService);
  private readonly injector = inject(Injector);
  private readonly reviewTrigger = viewChild<ElementRef<HTMLButtonElement>>('reviewTrigger');
  private readonly confirmTrigger = viewChild<ElementRef<HTMLButtonElement>>('confirmTrigger');
  private generation = 0;
  protected readonly eventId = signal('');
  protected readonly title = signal('');
  protected readonly reception = signal<Reception | null>(null);
  protected readonly loading = signal(false);
  protected readonly saving = signal(false);
  protected readonly reviewing = signal<Reception | null>(null);
  protected readonly start = signal('');
  protected readonly end = signal('');
  protected readonly status = signal<'unavailable' | 'invalid' | 'conflict' | 'failed' | 'saved' | null>(null);
  protected readonly copy = computed(() => RECEPTION_DATE_COPY[this.i18n.locale()]);
  protected readonly pageCopy = computed(() => labels[this.i18n.locale()]);
  protected readonly localeTag = this.i18n.localeTag;
  private readonly savedWindow = computed(() => {
    const settings = this.reception()?.settings;
    if (!settings) return null;
    return { start: formatReceptionTime(settings.startAt, settings.timeZone), end: formatReceptionTime(settings.endAt, settings.timeZone) };
  });

  constructor() {
    const realtime = inject(RealtimeFacade);
    this.destroy.onDestroy(realtime.registerProtectedStateClearer(createLocalOpaqueId('event-reception'), () => {
      this.clear();
      this.status.set('unavailable');
    }));
    this.destroy.onDestroy(realtime.registerCatchUp(createLocalOpaqueId('event-reception-catch-up'), async () => {
      if (!this.hasUnsavedChanges() && !this.reviewing()) await this.load();
    }));
    inject(ActivatedRoute).paramMap.pipe(
      map(params => (params.get('eventId') ?? '').toLowerCase()), distinctUntilChanged(), takeUntilDestroyed(this.destroy),
    ).subscribe(eventId => {
      this.eventId.set(eventId);
      void this.load();
    });
  }

  hasUnsavedChanges(): boolean {
    const window = this.savedWindow();
    return this.saving() || !!window && (this.start() !== window.start || this.end() !== window.end);
  }

  protected async load(): Promise<void> {
    const eventId = this.eventId();
    this.clear();
    if (!eventId) return;
    const generation = this.generation;
    this.loading.set(true);
    try {
      const current = await firstValueFrom(forkJoin({
        event: this.api.eventScope(eventId),
        reception: this.api.read<Reception>(this.path()),
      }).pipe(takeUntilDestroyed(this.destroy)));
      if (generation !== this.generation) return;
      if (current.event.id !== eventId) throw new Error('Unexpected Event scope.');
      this.title.set(current.event.title);
      this.apply(current.reception);
    } catch {
      if (generation === this.generation) this.status.set('unavailable');
    } finally {
      if (generation === this.generation) this.loading.set(false);
    }
  }

  protected review(): void {
    this.reviewing.set(this.reception());
    afterNextRender(() => this.confirmTrigger()?.nativeElement.focus(), { injector: this.injector });
  }

  protected cancelReview(): void {
    this.reviewing.set(null);
    this.focusReview();
  }

  protected confirmReview(): void {
    const reviewed = this.reviewing();
    if (reviewed && reviewed === this.reception() && !this.hasUnsavedChanges()) {
      this.reviewing.set(null);
      this.save(reviewed, { receptionStopped: !reviewed.settings.receptionStopped });
    }
  }

  protected saveWindow(event: SubmitEvent): void {
    event.preventDefault();
    const current = this.reception();
    if (!current || this.reviewing()) return;
    const startAt = this.start().trim();
    const endAt = this.end().trim();
    const start = receptionInstant(startAt, current.settings.timeZone);
    const end = receptionInstant(endAt, current.settings.timeZone);
    if (start === null || end === null || start >= end) {
      this.status.set('invalid');
      return;
    }
    this.save(current, { startAt, endAt });
  }

  private save(current: Reception, changes: { receptionStopped: boolean } | { startAt: string; endAt: string }): void {
    if (this.saving() || this.status() === 'conflict') return;
    const generation = this.generation;
    this.status.set(null);
    this.saving.set(true);
    this.api.command<Reception>('PATCH', this.path(), { expectedVersionNo: current.versionNo, ...changes })
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: saved => {
          if (generation !== this.generation) return;
          this.saving.set(false);
          if (!saved || saved.versionNo <= current.versionNo) {
            this.status.set('conflict');
            return;
          }
          this.apply(saved);
          this.status.set('saved');
          if ('receptionStopped' in changes) this.focusReview();
        },
        error: error => {
          if (generation !== this.generation) return;
          this.saving.set(false);
          const status = normalizeApiError(error).httpStatus;
          if (status === 401 || status === 403 || status === 404) {
            this.clear();
            this.status.set('unavailable');
          } else {
            this.status.set(status === 409 ? 'conflict' : 'failed');
          }
        },
      });
  }

  private apply(value: Reception): void {
    this.reception.set(value);
    this.start.set(formatReceptionTime(value.settings.startAt, value.settings.timeZone));
    this.end.set(formatReceptionTime(value.settings.endAt, value.settings.timeZone));
  }

  private focusReview(): void {
    afterNextRender(() => this.reviewTrigger()?.nativeElement.focus(), { injector: this.injector });
  }

  private clear(): void {
    ++this.generation;
    this.title.set('');
    this.reception.set(null);
    this.reviewing.set(null);
    this.start.set('');
    this.end.set('');
    this.loading.set(false);
    this.saving.set(false);
    this.status.set(null);
  }

  private path(): string {
    return 'events/' + aqSegment(this.eventId()) + '/feedback-settings';
  }
}
