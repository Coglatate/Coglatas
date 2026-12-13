import { Component, computed, inject, input } from '@angular/core';
import { I18nService } from '../../core/i18n/i18n.service';
import type { AqEventScope } from './aq-api';

const statuses = ['draft', 'published', 'cancelled', 'completed', 'archived'] as const;
const copy = {
  en: {
    overview: 'Event overview', status: 'Status', location: 'Location', schedule: 'Event schedule',
    reception: 'Response reception', program: 'Public presentation program',
    paused: 'Paused', scheduled: 'Follows reception schedule',
    liveProgram: 'Published', unpublishedProgram: 'Unpublished',
    draft: 'Draft', published: 'Published', cancelled: 'Cancelled', completed: 'Completed', archived: 'Archived',
  },
  ja: {
    overview: 'イベント概要', status: '状態', location: '場所', schedule: '開催日時',
    reception: '回答受付', program: '公開発表一覧',
    paused: '一時停止中', scheduled: '受付期間に従う',
    liveProgram: '公開済み', unpublishedProgram: '未公開',
    draft: '下書き', published: '公開済み', cancelled: '中止', completed: '終了', archived: 'アーカイブ済み',
  },
};

@Component({
  selector: 'app-aq-event-overview',
  styleUrl: './aq-page.css',
  template: `
    <section class="aq-panel" [attr.lang]="i18n.localeTag()" aria-labelledby="aq-event-overview-heading">
      <h2 id="aq-event-overview-heading">{{ labels().overview }}</h2>
      <dl>
        @if (statusLabel(); as status) {
          <dt>{{ labels().status }}</dt><dd>{{ status }}</dd>
        }
        @if (event().location; as location) {
          <dt>{{ labels().location }}</dt><dd>{{ location }}</dd>
        }
        @if (schedule(); as interval) {
          <dt>{{ labels().schedule }}</dt>
          <dd>
            <time [attr.datetime]="event().startsAt">{{ interval.start }}</time> –
            <time [attr.datetime]="event().endsAt">{{ interval.end }}</time>
          </dd>
        }
        @if (receptionStopped() !== null) {
          <dt>{{ labels().reception }}</dt><dd>{{ receptionStopped() ? labels().paused : labels().scheduled }}</dd>
        }
        @if (programPublished() !== null) {
          <dt>{{ labels().program }}</dt><dd>{{ programPublished() ? labels().liveProgram : labels().unpublishedProgram }}</dd>
        }
      </dl>
    </section>
  `,
})
export class AqEventOverview {
  readonly event = input.required<AqEventScope>();
  readonly receptionStopped = input<boolean | null>(null);
  readonly programPublished = input<boolean | null>(null);
  protected readonly i18n = inject(I18nService);
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  protected readonly statusLabel = computed(() => {
    const status = this.event().status;
    const key = typeof status === 'number' ? statuses[status] : statuses.find(item => item === status?.toLowerCase());
    return key ? this.labels()[key] : undefined;
  });
  protected readonly schedule = computed(() => {
    const { startsAt, endsAt } = this.event();
    const start = Date.parse(startsAt ?? '');
    const end = Date.parse(endsAt ?? '');
    if (!Number.isFinite(start) || !Number.isFinite(end)) return undefined;
    const format = new Intl.DateTimeFormat(this.i18n.localeTag(), {
      dateStyle: 'medium', timeStyle: 'short',
    });
    return { start: format.format(start), end: format.format(end) };
  });
}
