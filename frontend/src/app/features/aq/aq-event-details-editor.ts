import { Component, DestroyRef, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { finalize } from 'rxjs';

import { I18nService } from '../../core/i18n/i18n.service';
import { AqApi, type AqEventDetailsPatch, type AqEventScope } from './aq-api';

const copy = {
  en: {
    edit: 'Edit event details', title: 'Event title', description: 'Description', location: 'Location',
    start: 'Start (UTC)', end: 'End (UTC)', save: 'Save event details', cancel: 'Cancel',
    invalid: 'Enter an event title and an end time after the start time.',
    failed: 'The update could not be confirmed. Refresh event management before making another change.',
  },
  ja: {
    edit: 'イベントの詳細を編集', title: 'イベント名', description: '説明', location: '場所',
    start: '開始日時（UTC）', end: '終了日時（UTC）', save: 'イベントの詳細を保存', cancel: 'キャンセル',
    invalid: 'イベント名を入力し、終了日時を開始日時より後にしてください。',
    failed: '更新結果を確認できませんでした。再編集する前にイベント管理を更新してください。',
  },
} as const;

function utcInput(value: string | undefined): string {
  const ms = Date.parse(value ?? '');
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, -1) : '';
}

@Component({
  selector: 'app-aq-event-details-editor',
  template: `
    <section class="aq-panel" [attr.lang]="i18n.localeTag()">
      @if (!open()) {
        <button type="button" [disabled]="failed()" (click)="invalid.set(false); open.set(true)">{{ labels().edit }}</button>
      } @else {
        <form (submit)="save($event, title.value, description.value, location.value, start.value, end.value)">
          <fieldset [disabled]="pending() || failed()">
            <label>{{ labels().title }} <input #title required maxlength="240" [value]="event().title ?? ''"></label>
            <label>{{ labels().description }} <textarea #description maxlength="4000" [value]="event().description ?? ''"></textarea></label>
            <label>{{ labels().location }} <input #location maxlength="500" [value]="event().location ?? ''"></label>
            <label>{{ labels().start }} <input #start type="datetime-local" step="0.001" required [value]="startsAt()"></label>
            <label>{{ labels().end }} <input #end type="datetime-local" step="0.001" required [value]="endsAt()"></label>
            <button type="submit">{{ labels().save }}</button>
          </fieldset>
          <button type="button" [disabled]="pending()" (click)="open.set(false)">{{ labels().cancel }}</button>
        </form>
      }
      @if (invalid() && open()) { <p role="alert">{{ labels().invalid }}</p> }
      @if (failed()) { <p role="alert">{{ labels().failed }}</p> }
    </section>
  `,
  styleUrl: './aq-page.css'
})
export class AqEventDetailsEditor {
  readonly event = input.required<AqEventScope>();
  readonly saved = output();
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

  protected save(submit: Event, title: string, description: string, location: string, start: string, end: string): void {
    submit.preventDefault();
    const event = this.event();
    if (!event.id || event.canManage !== true || this.pending() || this.failed()) {return;}
    const startsAt = Date.parse(start + 'Z');
    const endsAt = Date.parse(end + 'Z');
    this.invalid.set(!title.trim() || !Number.isFinite(startsAt) || !Number.isFinite(endsAt) || startsAt >= endsAt);
    if (this.invalid()) {return;}

    const patch: AqEventDetailsPatch = {};
    if (title.trim() !== event.title) {patch.title = title.trim();}
    if (description.trim() !== (event.description ?? '')) {patch.description = description.trim();}
    if (location.trim() !== (event.location ?? '')) {patch.location = location.trim();}
    if (startsAt !== Date.parse(event.startsAt ?? '')) {patch.startsAt = new Date(startsAt).toISOString();}
    if (endsAt !== Date.parse(event.endsAt ?? '')) {patch.endsAt = new Date(endsAt).toISOString();}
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
        if (this.event() === event) {this.saved.emit();}
      },
      error: () => {
        if (this.event() === event) {this.failed.set(true);}
      },
    });
  }
}
