import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { distinctUntilChanged, forkJoin, map, Subscription } from 'rxjs';
import { normalizeApiError } from '../../core/api/api-error.adapter';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { createLocalOpaqueId } from '../../core/security/client-id';
import { AQ_FEEDBACK_WORKSPACES_PAGE_SIZE, AqApi, AqEventScope, AqFeedbackWorkspaceRef, Page } from './aq-api';

const labels = {
  en: {
    navigation: 'Event navigation', back: 'Event management', title: 'Event exports', loading: 'Loading export access…',
    unavailable: 'Event exports are unavailable.', retry: 'Reload exports',
    empty: 'No presentations with export access were found for this event.',
    moreUnavailable: 'More presentations could not be loaded.', retryPage: 'Retry loading more presentations',
    more: 'Show more presentations', open: 'Open exports', aggregate: 'Summary', detail: 'Individual responses',
  },
  ja: {
    navigation: '発表イベントのナビゲーション', back: 'イベント管理', title: 'イベントのエクスポート',
    loading: 'エクスポートの権限を確認しています…', unavailable: 'イベントのエクスポートを取得できません。',
    retry: 'エクスポートを再読み込み', empty: 'このイベントにはエクスポートできる発表がありません。',
    moreUnavailable: '追加の発表を取得できませんでした。', retryPage: '追加の発表を再読み込み',
    more: '他の発表を表示', open: 'エクスポートを開く', aggregate: '集計', detail: '個別回答',
  },
} as const;

interface ExportPresentation {
  id: string;
  title: string;
  aggregate: boolean;
  detail: boolean;
  cursor?: string;
}

@Component({
  selector: 'app-aq-event-exports',
  imports: [RouterLink],
  templateUrl: './aq-event-exports.html',
  styleUrl: './aq-page.css',
})
export class AqEventExports {
  private readonly api = inject(AqApi);
  private readonly destroy = inject(DestroyRef);
  private readonly i18n = inject(I18nService);
  private request?: Subscription;
  protected readonly eventId = signal('');
  protected readonly event = signal<AqEventScope | null>(null);
  protected readonly items = signal<ExportPresentation[]>([]);
  protected readonly nextCursor = signal<string | undefined>(undefined);
  protected readonly loading = signal(false);
  protected readonly unavailable = signal(false);
  protected readonly pageFailed = signal(false);
  protected readonly localeTag = this.i18n.localeTag;
  protected readonly copy = computed(() => labels[this.i18n.locale()]);

  constructor() {
    const realtime = inject(RealtimeFacade);
    this.destroy.onDestroy(realtime.registerProtectedStateClearer(createLocalOpaqueId('event-exports'), () => {
      this.clear();
      this.unavailable.set(true);
    }));
    this.destroy.onDestroy(realtime.registerCatchUp(createLocalOpaqueId('event-exports-refresh'), () => this.load()));
    inject(ActivatedRoute).paramMap.pipe(
      map(params => params.get('eventId') ?? ''), distinctUntilChanged(), takeUntilDestroyed(this.destroy),
    ).subscribe(id => {
      this.eventId.set(id);
      this.load();
    });
  }

  protected load(cursor?: string, trigger?: HTMLButtonElement, heading?: HTMLElement): void {
    if (cursor && this.loading()) return;
    if (!cursor) this.clear();
    const id = this.eventId();
    if (!id) return;
    const restoreFocus = () => {
      if (trigger?.ownerDocument.activeElement === trigger) heading?.focus();
    };
    this.unavailable.set(false);
    this.pageFailed.set(false);
    this.loading.set(true);
    this.request = forkJoin({
      event: this.api.eventScope(id),
      feedback: this.api.read<Page<AqFeedbackWorkspaceRef>>('me/presentation-feedback',
        { pageSize: AQ_FEEDBACK_WORKSPACES_PAGE_SIZE, ...(cursor ? { cursor } : {}) }),
    }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: ({ event, feedback }) => {
        if (event.id !== id || !event.projectId) {
          restoreFocus();
          this.fail();
          return;
        }
        const byId = new Map(this.items().map(item => [item.id, item]));
        for (const { presentation, capabilities } of feedback.items) {
          if (presentation.eventId !== id) continue;
          const aggregate = capabilities?.exportAggregate === true;
          const detail = capabilities?.exportDetail === true;
          if (aggregate || detail) byId.set(presentation.id, { id: presentation.id, title: presentation.title, aggregate, detail, cursor });
          else byId.delete(presentation.id);
        }
        this.event.set(event);
        this.items.set([...byId.values()]);
        const next = feedback.nextCursor === cursor ? undefined : feedback.nextCursor;
        if (!next) restoreFocus();
        this.nextCursor.set(next);
        this.loading.set(false);
      },
      error: error => {
        const status = normalizeApiError(error).httpStatus ?? 0;
        if (cursor && (status === 0 || status === 408 || status === 429 || status >= 500)) {
          this.loading.set(false);
          this.pageFailed.set(true);
          return;
        }
        restoreFocus();
        this.fail();
      },
    });
  }

  private clear(): void {
    this.request?.unsubscribe();
    this.event.set(null);
    this.items.set([]);
    this.nextCursor.set(undefined);
    this.loading.set(false);
    this.pageFailed.set(false);
  }

  private fail(): void {
    this.clear();
    this.unavailable.set(true);
  }
}
