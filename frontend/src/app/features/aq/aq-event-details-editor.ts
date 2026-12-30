import { Component, computed, DestroyRef, inject, input, linkedSignal, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { finalize } from 'rxjs';

import { I18nService } from '../../core/i18n/i18n.service';
import { AqApi, AqEventDetailsPatch, AqEventScope } from './aq-api';

const copy = {
  en: {
    edit: 'Edit event details', title: 'Event title', description: 'Description', location: 'Location',
    start: 'Start (UTC)', end: 'End (UTC)', save: 'Save event details', cancel: 'Cancel',
    editSchedule: 'Edit event dates', saveSchedule: 'Save event dates', invalidSchedule: 'Enter an end time after the start time.',
    invalid: 'Enter an event title and an end time after the start time.', invalidGeneral: 'Enter an event title.',
    failed: 'The update could not be confirmed. Refresh event management before making another change.',
  },
  ja: {
    edit: 'イベントの詳細を編集', title: 'イベント名', description: '説明', location: '場所',
    start: '開始日時（UTC）', end: '終了日時（UTC）', save: 'イベントの詳細を保存', cancel: 'キャンセル',
    editSchedule: '開催日時を変更', saveSchedule: '開催日時を保存', invalidSchedule: '終了日時を開始日時より後にしてください。',
    invalid: 'イベント名を入力し、終了日時を開始日時より後にしてください。', invalidGeneral: 'イベント名を入力してください。',
    failed: '更新結果を確認できませんでした。再編集する前にイベント管理を更新してください。',
  },
} as const;

function utcInput(value: string | undefined): string {
  const ms = Date.parse(value ?? '');
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, -1) : '';
}

@Component({
  selector: 'app-aq-event-details-editor',
  styleUrl: './aq-page.css',
  template: `
    <section class="aq-panel" [attr.lang]="i18n.localeTag()">
      @if (!open()) {
        <button type="button" [disabled]="failed()" (click)="invalid.set(false); open.set(true)">{{ scheduleOnly() ? labels().editSchedule : labels().edit }}</button>
      } @else {
        <form (submit)="save($event)">
          <fieldset class="aq-grid" [disabled]="pending() || failed()">
            @if (!scheduleOnly()) {
              <label>{{ labels().title }} <input name="title" required maxlength="240" [value]="event().title ?? ''"></label>
              <label>{{ labels().description }} <textarea name="description" maxlength="4000" [value]="event().description ?? ''"></textarea></label>
              <label>{{ labels().location }} <input name="location" maxlength="500" [value]="event().location ?? ''"></label>
            }
            @if (!generalOnly()) {
              <label>{{ labels().start }} <input name="start" type="datetime-local" step="0.001" required [value]="startsAt()"></label>
              <label>{{ labels().end }} <input name="end" type="datetime-local" step="0.001" required [value]="endsAt()"></label>
            }
            <button type="submit">{{ scheduleOnly() ? labels().saveSchedule : labels().save }}</button>
          </fieldset>
          <button type="button" [disabled]="pending()" (click)="open.set(false)">{{ labels().cancel }}</button>
        </form>
      }
      @if (invalid() && open()) {
        <p role="alert">{{ generalOnly() ? labels().invalidGeneral : scheduleOnly() ? labels().invalidSchedule : labels().invalid }}</p>
      }
      @if (failed()) { <p role="alert">{{ labels().failed }}</p> }
    </section>
  `,
})
export class AqEventDetailsEditor {
  readonly event = input.required<AqEventScope>();
  readonly scheduleOnly = input(false);
  readonly generalOnly = input(false);
  readonly saved = output<void>();
  protected readonly i18n = inject(I18nService);
  private readonly api = inject(AqApi);
  private readonly destroy = inject(DestroyRef);
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  protected readonly open = linkedSignal({ source: this.event, computation: () => false });
  protected readonly failed = linkedSignal({ source: this.event, computation: () => false });
  protected readonly invalid = signal(false);
  protected readonly pending = signal(false);
  protected readonly startsAt = computed(() => utcInput(this.event().startsAt));
  protected readonly endsAt = computed(() => utcInput(this.event().endsAt));

  hasOpenEdit(): boolean {
    return this.open() || this.pending();
  }

  protected save(submit: SubmitEvent): void {
    submit.preventDefault();
    const event = this.event();
    if (!event.id || event.canManage !== true || this.pending() || this.failed()) return;
    const details = new FormData(submit.currentTarget as HTMLFormElement);
    const patch: AqEventDetailsPatch = {};
    this.invalid.set(false);
    if (!this.generalOnly()) {
      const startsAt = Date.parse(String(details.get('start')) + 'Z');
      const endsAt = Date.parse(String(details.get('end')) + 'Z');
      if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt) || startsAt >= endsAt) {
        this.invalid.set(true);
        return;
      }
      if (startsAt !== Date.parse(event.startsAt ?? '')) patch.startsAt = new Date(startsAt).toISOString();
      if (endsAt !== Date.parse(event.endsAt ?? '')) patch.endsAt = new Date(endsAt).toISOString();
    }
    if (!this.scheduleOnly()) {
      const title = String(details.get('title') ?? '').trim();
      const description = String(details.get('description') ?? '').trim();
      const location = String(details.get('location') ?? '').trim();
      if (!title) {
        this.invalid.set(true);
        return;
      }
      if (title !== event.title) patch.title = title;
      if (description !== (event.description ?? '')) patch.description = description;
      if (location !== (event.location ?? '')) patch.location = location;
    }
    if (!Object.keys(patch).length) {
      this.open.set(false);
      return;
    }

    this.pending.set(true);
    this.api.updateEventDetails(event.id, patch).pipe(
      takeUntilDestroyed(this.destroy),
      finalize(() => this.pending.set(false)),
    ).subscribe({
      next: () => {
        if (this.event() === event) this.saved.emit();
      },
      error: () => {
        if (this.event() === event) this.failed.set(true);
      },
    });
  }
}
