import { Component, effect, inject, input, linkedSignal, signal } from '@angular/core';
import { throwIfEmpty } from 'rxjs';
import { I18nService } from '../../core/i18n/i18n.service';
import { AqApi, Page, aqSegment } from './aq-api';

const copy = {
  en: {
    heading: 'Publication history', loading: 'Loading publication history…',
    empty: 'No publication changes have been recorded.', failed: 'Could not load publication history.',
    retry: 'Retry', latest: 'Latest page', older: 'Older changes',
    version: (number: number) => `Question version ${number} activated`,
    revision: (number: number) => `Publication revision ${number}`,
    'version-activated': 'Question version activated',
    'reception-opened': 'Reception opened', 'reception-closed': 'Reception closed', 'reception-changed': 'Reception changed',
    'reception-window-changed': 'Reception window updated',
    'submission-review-changed': 'Submission review updated',
    'link-replaced': 'Response link replaced', 'link-issued': 'Response link issued',
    'link-issued-or-replaced': 'Response link issued or replaced',
  },
  ja: {
    heading: '公開履歴', loading: '公開履歴を読み込み中…',
    empty: '公開状態の変更履歴はありません。', failed: '公開履歴を読み込めませんでした。',
    retry: '再試行', latest: '最新の履歴', older: '以前の変更',
    version: (number: number) => `設問の第${number}版を公開`,
    revision: (number: number) => `公開設定の更新番号：${number}`,
    'version-activated': '設問の版を公開',
    'reception-opened': '回答受付を開始', 'reception-closed': '回答受付を終了', 'reception-changed': '回答受付の状態を変更',
    'reception-window-changed': '回答受付期間を変更',
    'submission-review-changed': '送信前の回答確認を変更',
    'link-replaced': '回答リンクを更新', 'link-issued': '回答リンクを発行',
    'link-issued-or-replaced': '回答リンクを発行または更新',
  },
} as const;

interface PublicationChange {
  id: string;
  recordedAtUtc: string;
  kind: 'version-activated' | 'reception-opened' | 'reception-closed' | 'reception-changed'
    | 'reception-window-changed' | 'submission-review-changed' | 'link-replaced' | 'link-issued' | 'link-issued-or-replaced';
  publicationRevision?: number | null;
  questionVersionId?: string | null;
  questionVersionNo?: number | null;
}

@Component({
  selector: 'app-aq-workspace-publication-history',
  styles: `
    :host { display: block; margin-block-start: var(--coglatas-space-4); }
    button {
      font: inherit;
      padding: .4rem .9rem;
      min-block-size: 2.75rem;
      border: 1px solid var(--coglatas-color-border-strong);
      border-radius: .4rem;
      background: var(--coglatas-color-bg-control);
      color: inherit;
    }
    button:not(:disabled) { cursor: pointer; }
    button:not(:disabled):hover { background: var(--coglatas-color-bg-hover); }
    button:focus-visible { outline: 2px solid var(--coglatas-color-focus); outline-offset: 3px; }
    section { margin-block-start: var(--coglatas-space-3); }
    ul {
      list-style: none;
      padding: 0;
      margin-block: 0 var(--coglatas-space-3);
      border: 1px solid var(--coglatas-color-border-default);
      border-radius: .5rem;
    }
    li { padding: var(--coglatas-space-3); overflow-wrap: anywhere; }
    li + li { border-block-start: 1px solid var(--coglatas-color-border-default); }
    small { display: block; color: var(--coglatas-color-text-secondary); }
    .history-actions { display: flex; flex-wrap: wrap; gap: var(--coglatas-space-2); }
  `,
  template: `
    <button type="button" [attr.aria-expanded]="open()" (click)="open.set(!open())">{{ labels.heading }}</button>
    @if (open()) {
      <section [attr.aria-label]="labels.heading">
        @if (loading()) { <p role="status">{{ labels.loading }}</p> }
        @if (failed()) {
          <p role="alert">{{ labels.failed }}</p>
          <button type="button" (click)="refresh.set(refresh() + 1)">{{ labels.retry }}</button>
        }
        @if (page(); as current) {
          @if (current.items.length) {
            <ul>
              @for (change of current.items; track change.id) {
                <li>
                  <strong>{{ label(change) }}</strong>
                  <small><time [attr.datetime]="change.recordedAtUtc">{{ i18n.formatDateTime(change.recordedAtUtc, dateOptions) }}</time></small>
                  @if (change.publicationRevision; as revision) { <small>{{ labels.revision(revision) }}</small> }
                </li>
              }
            </ul>
          } @else { <p>{{ labels.empty }}</p> }
        }
        <div class="history-actions">
          @if (cursor()) {
            <button type="button" [disabled]="loading()" (click)="cursor.set(null)">{{ labels.latest }}</button>
          }
          @if (page()?.nextCursor; as next) {
            <button type="button" (click)="cursor.set(next)">{{ labels.older }}</button>
          }
        </div>
      </section>
    }
  `,
})
export class AqWorkspacePublicationHistory {
  readonly formId = input.required<string>();
  readonly revision = input.required<number>();
  readonly versions = input<readonly { id: string; versionNo: number }[]>([]);
  protected readonly i18n = inject(I18nService);
  private readonly api = inject(AqApi);
  protected readonly open = signal(false);
  protected readonly loading = signal(false);
  protected readonly failed = signal(false);
  protected readonly page = signal<Page<PublicationChange> | null>(null);
  protected readonly refresh = signal(0);
  protected readonly dateOptions = { dateStyle: 'medium', timeStyle: 'short' } as const;
  protected readonly cursor = linkedSignal(() => {
    this.formId();
    this.revision();
    return null as string | null;
  });

  protected get labels() { return copy[this.i18n.locale()]; }

  constructor() {
    effect(onCleanup => {
      this.page.set(null);
      this.failed.set(false);
      const open = this.open();
      this.loading.set(open);
      if (!open) return;
      this.refresh();
      const cursor = this.cursor();
      const path = 'forms/' + aqSegment(this.formId()) + '/workspace-publication/history';
      const subscription = this.api.read<Page<PublicationChange>>(path, cursor ? { cursor } : {}).pipe(throwIfEmpty()).subscribe({
        next: page => { this.page.set(page); this.loading.set(false); },
        error: () => { this.failed.set(true); this.loading.set(false); },
      });
      onCleanup(() => subscription.unsubscribe());
    });
  }

  protected label(change: PublicationChange): string {
    const version = change.questionVersionNo ?? this.versions().find(item => item.id === change.questionVersionId)?.versionNo;
    return change.kind === 'version-activated' && version ? this.labels.version(version) : this.labels[change.kind];
  }
}
