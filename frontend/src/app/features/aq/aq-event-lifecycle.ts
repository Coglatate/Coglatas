import { Component, DestroyRef, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { normalizeApiError } from '../../core/api/api-error.adapter';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { createLocalOpaqueId } from '../../core/security/client-id';
import { AqApi, aqSegment } from './aq-api';

interface EventLifecycle { title: string; state: string; revision: string; workspaceId: string }
type HistoryKind = 'created' | 'edited' | 'archived' | 'restored' | 'published' | 'settings-updated' |
  'appearance-updated' | 'program-link-issued' | 'program-link-revoked' |
  'presentation-created' | 'presentation-edited' | 'presentation-assignments-updated' | 'presentation-results-settings-updated' |
  'campaign-created' | 'campaign-updated' | 'target-created' | 'target-updated' |
  'survey-link-issued' | 'survey-link-revoked' | 'qr-generated' | 'survey-link-copied' |
  'feedback-access-invited' | 'feedback-access-approved' | 'feedback-access-accepted' |
  'feedback-access-declined' | 'feedback-access-revoked' | 'feedback-access-expired' |
  'feedback-access-eligibility-ended' | 'feedback-report-opened' | 'feedback-report-disposed' |
  'feedback-report-follow-up-created' | 'feedback-visibility-changed' | 'feedback-submission-voided' |
  'feedback-export-requested' | 'feedback-export-grant-issued' | 'feedback-export-delivery-authorized' | 'feedback-export-cancelled';
interface HistoryEntry { id: string; kind: HistoryKind; recordedAtUtc: string; actorRef?: string; targetRef?: string }
interface HistoryPage { items: HistoryEntry[]; nextCursor?: string }

const copy = {
  en: {
    archive: 'Archive Event', restore: 'Restore as draft', cancel: 'Cancel',
    archiveNotice: 'Archive this Event? Public links will be revoked and reception will close.',
    restoreNotice: 'Restore this Event as a draft? Reception will stay closed.',
    analytics: 'View archived Event analytics',
    history: 'Event management history', emptyHistory: 'No Event management activity recorded.',
    historyFailed: 'Could not load Event management history.', loadingHistory: 'Loading history…', retry: 'Retry', more: 'Load more',
    actor: 'Actor ID', target: 'Record ID',
    actions: {
      created: 'Event created', edited: 'Event edited', archived: 'Event archived', restored: 'Event restored',
      published: 'Event published', 'settings-updated': 'Feedback settings updated', 'appearance-updated': 'Appearance updated',
      'program-link-issued': 'Program link issued', 'program-link-revoked': 'Program link revoked',
      'presentation-created': 'Presentation created', 'presentation-edited': 'Presentation edited',
      'presentation-assignments-updated': 'Presentation assignments updated',
      'presentation-results-settings-updated': 'Presentation results settings updated',
      'campaign-created': 'Survey campaign created', 'campaign-updated': 'Survey campaign settings updated',
      'target-created': 'Survey target created', 'target-updated': 'Survey target settings updated',
      'survey-link-issued': 'Survey link issued', 'survey-link-revoked': 'Survey link revoked',
      'qr-generated': 'QR code generated', 'survey-link-copied': 'Survey link copy reported',
      'feedback-access-invited': 'Feedback access invited', 'feedback-access-approved': 'Feedback access approved',
      'feedback-access-accepted': 'Feedback invitation accepted', 'feedback-access-declined': 'Feedback invitation declined',
      'feedback-access-revoked': 'Feedback access revoked', 'feedback-access-expired': 'Feedback access expired',
      'feedback-access-eligibility-ended': 'Feedback access eligibility ended',
      'feedback-report-opened': 'Feedback report opened', 'feedback-report-disposed': 'Feedback report closed',
      'feedback-report-follow-up-created': 'Feedback report follow-up created',
      'feedback-visibility-changed': 'Feedback answer visibility changed', 'feedback-submission-voided': 'Feedback submission voided',
      'feedback-export-requested': 'Feedback export requested', 'feedback-export-grant-issued': 'Feedback export grant issued',
      'feedback-export-delivery-authorized': 'Feedback export delivery authorized', 'feedback-export-cancelled': 'Feedback export canceled',
    },
    archived: 'Event archived.', restored: 'Event restored as a draft.',
    failed: 'The Event lifecycle could not be changed. Review the refreshed state and try again.',
  },
  ja: {
    archive: 'イベントをアーカイブ', restore: '下書きとして復元', cancel: 'キャンセル',
    archiveNotice: 'イベントをアーカイブしますか？公開リンクが無効になり、回答受付が停止します。',
    restoreNotice: 'イベントを下書きとして復元しますか？回答受付は停止したままです。',
    analytics: 'アーカイブ済みイベントの分析を表示',
    history: 'イベントの管理履歴', emptyHistory: 'イベントの管理履歴はありません。',
    historyFailed: 'イベントの管理履歴を読み込めませんでした。', loadingHistory: '履歴を読み込み中…', retry: '再試行', more: 'さらに読み込む',
    actor: '実行者ID', target: 'レコードID',
    actions: {
      created: 'イベントを作成', edited: 'イベントを編集', archived: 'イベントをアーカイブ', restored: 'イベントを復元',
      published: 'イベントを公開', 'settings-updated': 'フィードバックの設定を更新', 'appearance-updated': '外観を更新',
      'program-link-issued': 'プログラムのリンクを発行', 'program-link-revoked': 'プログラムのリンクを無効化',
      'presentation-created': '発表を作成', 'presentation-edited': '発表を編集',
      'presentation-assignments-updated': '発表の担当者を更新', 'presentation-results-settings-updated': '発表結果の設定を更新',
      'campaign-created': 'アンケートキャンペーンを作成', 'campaign-updated': 'アンケートキャンペーンの設定を更新',
      'target-created': 'アンケートの割り当てを作成', 'target-updated': 'アンケートの割り当て設定を更新',
      'survey-link-issued': 'アンケートのリンクを発行', 'survey-link-revoked': 'アンケートのリンクを無効化',
      'qr-generated': 'QRコードを生成', 'survey-link-copied': 'アンケートリンクのコピーを記録',
      'feedback-access-invited': 'フィードバックへのアクセスを招待', 'feedback-access-approved': 'フィードバックへのアクセスを承認',
      'feedback-access-accepted': 'フィードバックの招待を承諾', 'feedback-access-declined': 'フィードバックの招待を辞退',
      'feedback-access-revoked': 'フィードバックへのアクセスを取り消し', 'feedback-access-expired': 'フィードバックへのアクセスが期限切れ',
      'feedback-access-eligibility-ended': 'フィードバックへのアクセス資格が終了',
      'feedback-report-opened': 'フィードバックの報告を受理', 'feedback-report-disposed': 'フィードバックの報告を終了',
      'feedback-report-follow-up-created': 'フィードバック報告の対応タスクを作成',
      'feedback-visibility-changed': 'フィードバック回答の表示状態を変更', 'feedback-submission-voided': 'フィードバックの回答を無効化',
      'feedback-export-requested': 'フィードバックの書き出しを申請', 'feedback-export-grant-issued': 'フィードバックの書き出し権限を発行',
      'feedback-export-delivery-authorized': 'フィードバックの書き出しデータの提供を承認', 'feedback-export-cancelled': 'フィードバックの書き出しをキャンセル',
    },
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
      <button #action type="button" [disabled]="busy()" [attr.aria-disabled]="revalidating() ? 'true' : null"
        [attr.aria-describedby]="reviewed ? 'aq-event-lifecycle-confirmation' : null"
        (click)="!revalidating() && (reviewed ? apply(reviewed) : review.set(item))">
        {{ restoring ? labels().restore : labels().archive }}
      </button>
      @if (reviewed) {
        <button type="button" [disabled]="busy()" (click)="review.set(null); action.focus()">{{ labels().cancel }}</button>
      }
      <details (toggle)="openHistory($event)">
        <summary #historySummary>{{ labels().history }}</summary>
        @if (history().length) {
          <ul>
            @for (entry of history(); track entry.id) {
              <li>
                {{ labels().actions[entry.kind] }}
                <time [attr.datetime]="entry.recordedAtUtc">{{ formatHistoryTime(entry.recordedAtUtc) }}</time>
                @if (entry.actorRef) { <div>{{ labels().actor }} {{ entry.actorRef }}</div> }
                @if (entry.targetRef) { <div>{{ labels().target }} {{ entry.targetRef }}</div> }
              </li>
            }
          </ul>
        } @else if (historyState() === 'ready') {
          <p>{{ labels().emptyHistory }}</p>
        }
        @if (historyState() === 'loading') { <p role="status">{{ labels().loadingHistory }}</p> }
        @if (historyState() === 'failed') {
          <p role="alert">{{ labels().historyFailed }}</p>
        }
        @if (historyCursor() || historyState() === 'failed') {
          <button #historyPager type="button" [attr.aria-disabled]="historyState() === 'loading' ? 'true' : null"
            (click)="loadHistory(historyPager, historySummary)">{{ historyState() === 'failed' ? labels().retry : labels().more }}</button>
        }
      </details>
    }
  `,
})
export class AqEventLifecycleControls {
  readonly eventId = input.required<string>();
  readonly archived = output<boolean>();
  readonly workspace = output<string>();
  readonly changed = output<void>();

  private readonly api = inject(AqApi);
  private readonly destroy = inject(DestroyRef);
  private readonly i18n = inject(I18nService);
  private readonly refresh = signal(0);
  private generation = 0;
  private historyGeneration = 0;
  private loadedEventId = '';
  private historyOpen = false;
  protected readonly language = this.i18n.localeTag;
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  protected readonly lifecycle = signal<EventLifecycle | null>(null);
  protected readonly review = signal<EventLifecycle | null>(null);
  protected readonly busy = signal(false);
  protected readonly revalidating = signal(false);
  protected readonly history = signal<HistoryEntry[]>([]);
  protected readonly historyState = signal<'idle' | 'loading' | 'ready' | 'failed'>('idle');
  protected readonly historyCursor = signal<string | undefined>(undefined);
  protected readonly message = signal<'archived' | 'restored' | 'failed' | null>(null);

  constructor() {
    const realtime = inject(RealtimeFacade);
    const owner = createLocalOpaqueId('event-lifecycle');
    this.destroy.onDestroy(realtime.registerProtectedStateClearer(owner, () => {
      ++this.generation;
      this.lifecycle.set(null);
      this.review.set(null);
      this.busy.set(false);
      this.revalidating.set(false);
      this.message.set(null);
      this.historyOpen = false;
      this.clearHistory();
      this.workspace.emit('');
      this.archived.emit(false);
    }));
    this.destroy.onDestroy(realtime.registerCatchUp(owner, () => { this.refresh.update(value => value + 1); }));

    effect(onCleanup => {
      const id = this.eventId();
      this.refresh();
      if (id !== this.loadedEventId) {
        this.loadedEventId = id;
        this.lifecycle.set(null);
        this.review.set(null);
        this.busy.set(false);
        this.revalidating.set(false);
        this.historyOpen = false;
        this.clearHistory();
        this.message.set(null);
        this.workspace.emit('');
        this.archived.emit(false);
      } else if (untracked(this.busy)) {
        return;
      }

      if (!id) return;
      const generation = ++this.generation;
      this.revalidating.set(true);
      const request = this.api.read<EventLifecycle>(this.path(id)).subscribe({
        next: item => {
          if (generation !== this.generation) return;
          const previous = untracked(this.lifecycle);
          if (previous?.revision !== item.revision || previous?.state !== item.state) this.clearHistory();
          this.review.update(reviewed => reviewed && reviewed.revision === item.revision && reviewed.state === item.state ? item : null);
          this.lifecycle.set(item);
          this.revalidating.set(false);
          this.workspace.emit(item.workspaceId ?? '');
          this.archived.emit(item.state === 'archived');
          if (this.historyOpen && untracked(this.historyState) === 'idle') untracked(() => this.loadHistory());
        },
        error: () => {
          if (generation !== this.generation) return;
          this.lifecycle.set(null);
          this.review.set(null);
          this.revalidating.set(false);
          this.historyOpen = false;
          this.clearHistory();
          this.workspace.emit('');
          this.archived.emit(false);
        },
      });
      onCleanup(() => request.unsubscribe());
    });
  }

  protected apply(reviewed: EventLifecycle): void {
    if (this.busy() || this.revalidating() || this.lifecycle() !== reviewed) return;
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
        this.busy.set(false);
        this.revalidating.set(true);
        this.review.set(null);
        this.message.set(restoring ? 'restored' : 'archived');
        this.refresh.update(value => value + 1);
        this.changed.emit();
      },
      error: () => {
        if (generation !== this.generation || id !== this.eventId()) return;
        this.busy.set(false);
        this.revalidating.set(true);
        this.review.set(null);
        this.message.set('failed');
        this.refresh.update(value => value + 1);
      },
    });
  }

  protected openHistory(event: Event): void {
    this.historyOpen = (event.currentTarget as HTMLDetailsElement).open;
    if (this.historyOpen && this.historyState() === 'idle') this.loadHistory();
  }

  protected loadHistory(trigger?: HTMLButtonElement, summary?: HTMLElement): void {
    if (!this.lifecycle() || this.historyState() === 'loading') return;
    const id = this.eventId();
    const generation = this.historyGeneration;
    const cursor = this.historyCursor();
    const recoverFocus = () => {
      if (trigger?.ownerDocument.activeElement === trigger) summary?.focus();
    };
    if (!cursor) recoverFocus();
    this.historyState.set('loading');
    this.api.read<HistoryPage>('events/' + aqSegment(id) + '/management-history', cursor ? { cursor } : {})
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: page => {
          if (generation !== this.historyGeneration || id !== this.eventId()) return;
          this.history.update(items => {
            const byId = new Map(items.map(item => [item.id, item]));
            for (const entry of page.items) byId.set(entry.id, entry);
            return [...byId.values()];
          });
          const nextCursor = page.nextCursor === cursor ? undefined : page.nextCursor;
          if (!nextCursor) recoverFocus();
          this.historyCursor.set(nextCursor);
          this.historyState.set('ready');
        },
        error: error => {
          if (generation !== this.historyGeneration || id !== this.eventId()) return;
          const status = normalizeApiError(error).httpStatus ?? 0;
          const transient = status === 0 || status === 408 || status === 429 || status >= 500;
          if (!cursor || !transient) this.clearHistory();
          this.historyState.set('failed');
        },
      });
  }

  protected formatHistoryTime(value: string): string {
    return this.i18n.formatDateTime(value, { dateStyle: 'medium', timeStyle: 'short' });
  }

  private clearHistory(): void {
    ++this.historyGeneration;
    this.history.set([]);
    this.historyCursor.set(undefined);
    this.historyState.set('idle');
  }

  private path(id: string): string {
    return 'events/' + aqSegment(id) + '/lifecycle';
  }
}
