import { Component, DestroyRef, effect, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { normalizeApiError } from '../../core/api/api-error.adapter';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { createLocalOpaqueId } from '../../core/security/client-id';
import { I18nService } from '../../core/i18n/i18n.service';
import { AqApi, aqSegment } from './aq-api';

interface ReceptionNoticePreference {
  versionNo: number;
  enabled: boolean;
  available: boolean;
}

const copy = {
  en: {
    title: 'Notify me when survey reception stops',
    conflict: 'Your preference changed. The current setting is shown below.',
    error: 'Could not update your preference. Reload the page to check it.',
  },
  ja: {
    title: 'アンケートの回答受付が停止されたら通知を受け取る',
    conflict: '通知設定が変更されました。現在の設定を表示しています。',
    error: '通知設定を更新できませんでした。ページを再読み込みして確認してください。',
  },
} as const;

@Component({
  selector: 'app-aq-reception-notice-toggle',
  template: `
    @if (preference(); as current) {
      <button type="button" role="switch" [attr.aria-checked]="current.enabled"
        [disabled]="saving() || feedback() === 'error'" (click)="toggle()">{{ labels.title }}</button>
      @if (feedback(); as status) {
        <p role="status">{{ labels[status] }}</p>
      }
    }
  `,
})
export class AqReceptionNoticeToggle {
  readonly eventId = input.required<string>();
  protected readonly preference = signal<ReceptionNoticePreference | null>(null);
  protected readonly saving = signal(false);
  protected readonly feedback = signal<'conflict' | 'error' | null>(null);
  private readonly api = inject(AqApi);
  private readonly i18n = inject(I18nService);
  private readonly destroy = inject(DestroyRef);
  private activeEvent = '';
  private generation = 0;

  constructor() {
    const realtime = inject(RealtimeFacade);
    this.destroy.onDestroy(realtime.registerProtectedStateClearer(createLocalOpaqueId('aq-reception-notice'), () => {
      ++this.generation;
      this.preference.set(null);
      this.saving.set(false);
      this.feedback.set(null);
    }));
    effect(onCleanup => {
      const eventId = this.eventId();
      this.activeEvent = eventId;
      const generation = ++this.generation;
      this.preference.set(null);
      this.saving.set(false);
      this.feedback.set(null);
      if (eventId) {
        const request = this.read(eventId, generation);
        onCleanup(() => request.unsubscribe());
      }
    });
  }

  protected get labels() { return copy[this.i18n.locale()]; }

  protected toggle(): void {
    const eventId = this.eventId();
    const current = this.preference();
    const {generation} = this;
    if (!current || this.saving() || this.feedback() === 'error' || this.activeEvent !== eventId) {return;}

    this.saving.set(true);
    this.feedback.set(null);
    this.api.command<ReceptionNoticePreference>('PUT', this.path(eventId), {
      expectedVersionNo: current.versionNo,
      enabled: !current.enabled,
    }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: preference => {
        if (generation !== this.generation || this.eventId() !== eventId) {return;}
        this.accept(preference);
        this.saving.set(false);
      },
      error: error => {
        if (generation !== this.generation || this.eventId() !== eventId) {return;}
        const { httpStatus } = normalizeApiError(error);
        if (httpStatus === 409) {
          this.read(eventId, generation, 'conflict');
        } else if (httpStatus === 401 || httpStatus === 403 || httpStatus === 404) {
          this.preference.set(null);
          this.saving.set(false);
        } else {
          this.feedback.set('error');
          this.saving.set(false);
        }
      },
    });
  }

  private read(eventId: string, generation: number, feedback: 'conflict' | null = null) {
    return this.api.read<ReceptionNoticePreference>(this.path(eventId))
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: preference => {
          if (generation !== this.generation || this.eventId() !== eventId) {return;}
          this.accept(preference);
          this.feedback.set(feedback);
          this.saving.set(false);
        },
        error: () => {
          if (generation !== this.generation || this.eventId() !== eventId) {return;}
          this.preference.set(null);
          this.saving.set(false);
        },
      });
  }

  private accept(value: ReceptionNoticePreference): void {
    this.preference.set(value?.available === true && typeof value.enabled === 'boolean' &&
      Number.isSafeInteger(value.versionNo) && value.versionNo >= 0 ? value : null);
  }

  private path(eventId: string): string {
    return 'events/' + aqSegment(eventId) + '/reception-notice-subscription';
  }
}
