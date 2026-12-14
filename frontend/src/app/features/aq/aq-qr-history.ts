import { Component, effect, inject, input, linkedSignal, signal } from '@angular/core';
import { I18nService } from '../../core/i18n/i18n.service';
import { AqApi, type Page } from './aq-api';

interface QrGeneration {
  generatedAtUtc: string;
  format: 'preview' | 'png' | 'svg' | 'pdf' | 'url' | null;
  outcome: 'generated' | 'browser-reported-copy';
  actorRef?: string | null;
}

const historyCopy = {
  ja: {
    program: '発表一覧のQR作成履歴',
    target: 'この発表のQR作成履歴',
    batch: '一括QR資料の作成履歴',
    loading: '履歴を読み込み中…',
    failed: 'QR資料の作成履歴を取得できませんでした。',
    retry: '再読み込み',
    preview: 'プレビュー',
    unknownFormat: '形式不明',
    copied: 'ブラウザーがコピーを報告',
    generated: '生成済み',
    actor: (ref: string) => `操作者 ${ref}`,
    empty: 'QR資料の作成履歴はありません。',
    first: '最初のページ',
    next: '次のページ',
  },
  en: {
    program: 'Program QR history',
    target: 'Presentation QR and link history',
    batch: 'Batch QR history',
    loading: 'Loading history…',
    failed: 'Could not load the QR history.',
    retry: 'Retry',
    preview: 'Preview',
    unknownFormat: 'Unknown format',
    copied: 'Copy reported by browser',
    generated: 'Generated',
    actor: (ref: string) => `Operator ${ref}`,
    empty: 'No QR or link history entries.',
    first: 'First page',
    next: 'Next page',
  },
};

@Component({
  selector: 'app-aq-qr-history',
  template: `
    <div>
      <button type="button" [attr.aria-expanded]="open()" (click)="toggle()">{{ copy[kind()] }}</button>
      @if (open()) {
        @if (loading()) { <p role="status">{{ copy.loading }}</p> }
        @if (failed()) {
          <p role="alert">{{ copy.failed }}</p>
          <button type="button" (click)="refresh()">{{ copy.retry }}</button>
        }
        @if (page(); as history) {
          <ul>
            @for (entry of history.items; track $index) {
              <li>
                <time [attr.datetime]="entry.generatedAtUtc">{{ i18n.formatDateTime(entry.generatedAtUtc, dateOptions) }}</time>
                · {{ entry.format === 'preview' ? copy.preview : (entry.format?.toUpperCase() ?? copy.unknownFormat) }}
                · {{ entry.outcome === 'browser-reported-copy' ? copy.copied : copy.generated }}
                @if (entry.actorRef; as actor) { <span> · {{ copy.actor(actor) }}</span> }
              </li>
            } @empty { <li>{{ copy.empty }}</li> }
          </ul>
          @if (selectedCursor()) { <button type="button" (click)="selectPage()">{{ copy.first }}</button> }
          @if (history.nextCursor; as next) { <button type="button" (click)="selectPage(next)">{{ copy.next }}</button> }
        }
      }
    </div>
  `,
  host: { '[attr.lang]': 'i18n.localeTag()' }
})
export class AqQrHistory {
  readonly path = input.required<string>();
  readonly kind = input.required<'program' | 'target' | 'batch'>();
  readonly targetId = input('');
  protected readonly i18n = inject(I18nService);
  protected readonly dateOptions = { dateStyle: 'medium', timeStyle: 'medium' } as const;
  protected get copy() { return historyCopy[this.i18n.locale()]; }
  protected readonly open = signal(false);
  protected readonly loading = signal(false);
  protected readonly failed = signal(false);
  protected readonly page = signal<Page<QrGeneration> | null>(null);
  protected readonly selectedCursor = linkedSignal<readonly string[], string | null>({
    source: () => [this.path(), this.targetId()],
    computation: () => null,
  });
  private readonly refreshVersion = signal(0);
  private readonly api = inject(AqApi);

  constructor() {
    effect(onCleanup => {
      const path = this.path();
      const targetId = this.targetId();
      const cursor = this.selectedCursor();
      this.refreshVersion();
      this.page.set(null);
      this.failed.set(false);
      const open = this.open();
      this.loading.set(open);
      if (!open) {return;}

      const params: Record<string, string> = {};
      if (targetId) {params['targetId'] = targetId;}
      if (cursor) {params['cursor'] = cursor;}
      const subscription = this.api.read<Page<QrGeneration>>(path, params).subscribe({
        next: page => { this.page.set(page); this.loading.set(false); },
        error: () => { this.failed.set(true); this.loading.set(false); },
      });
      onCleanup(() => subscription.unsubscribe());
    });
  }

  protected toggle(): void {
    this.selectedCursor.set(null);
    this.open.update(open => !open);
  }

  protected selectPage(cursor?: string): void {
    this.selectedCursor.set(cursor ?? null);
  }

  protected refresh(): void {
    this.refreshVersion.update(value => value + 1);
  }
}
