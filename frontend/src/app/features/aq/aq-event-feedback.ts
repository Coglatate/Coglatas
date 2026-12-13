import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { distinctUntilChanged, finalize, forkJoin, map, Subscription } from 'rxjs';
import { normalizeApiError } from '../../core/api/api-error.adapter';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { createLocalOpaqueId } from '../../core/security/client-id';
import { AQ_FEEDBACK_WORKSPACES_PAGE_SIZE, AqApi, AqEventScope, AqFeedbackWorkspaceRef, Page } from './aq-api';
import { AqFeedbackInbox } from './aq-feedback';

type Presentation = AqFeedbackWorkspaceRef['presentation'];

const copy = {
  en: {
    navigation: 'Event navigation', title: 'Event feedback', overview: 'Event management', analytics: 'Event analytics',
    choose: 'Presentation', placeholder: 'Select a presentation', more: 'Show more presentations',
    loading: 'Loading presentations…', unavailable: 'Event feedback is unavailable.', reload: 'Reload presentations',
    pageError: 'Could not load more presentations. Try again.', empty: 'No feedback presentations were found for this event.',
    reviewPrompt: 'Select a presentation to review its individual responses. For aggregate results, open Event analytics.',
  },
  ja: {
    navigation: '発表イベントのナビゲーション', title: 'イベントのフィードバック', overview: 'イベント管理', analytics: 'イベント分析',
    choose: '発表', placeholder: '発表を選択', more: '他の発表を表示',
    loading: '発表を読み込んでいます…', unavailable: 'イベントのフィードバックを利用できません。', reload: '発表を再読み込み',
    pageError: '発表を追加で読み込めませんでした。もう一度お試しください。', empty: 'このイベントに閲覧できる発表はありません。',
    reviewPrompt: '個別の回答を確認するには発表を選択します。集計結果はイベント分析で確認できます。',
  },
} as const;

@Component({
  selector: 'app-aq-event-feedback',
  imports: [RouterLink, AqFeedbackInbox],
  templateUrl: './aq-event-feedback.html',
  styleUrl: './aq-page.css',
})
export class AqEventFeedback {
  private readonly api = inject(AqApi);
  private readonly destroy = inject(DestroyRef);
  private readonly i18n = inject(I18nService);
  private request?: Subscription;
  private selectedPresentationId = '';
  protected readonly eventId = signal('');
  protected readonly event = signal<AqEventScope | null>(null);
  protected readonly presentations = signal<Presentation[]>([]);
  protected readonly cursor = signal<string | undefined>(undefined);
  protected readonly selected = signal<Presentation | null>(null);
  protected readonly loading = signal(false);
  protected readonly unavailable = signal(false);
  protected readonly pageError = signal(false);
  protected readonly localeTag = this.i18n.localeTag;
  protected readonly labels = computed(() => copy[this.i18n.locale()]);

  constructor() {
    const realtime = inject(RealtimeFacade);
    this.destroy.onDestroy(realtime.registerProtectedStateClearer(createLocalOpaqueId('event-feedback'), reason => {
      this.clear(reason === 'authorization' || reason === 'workspace');
      this.unavailable.set(true);
    }));
    this.destroy.onDestroy(realtime.registerCatchUp(createLocalOpaqueId('event-feedback-catch-up'), () => this.load(true)));
    inject(ActivatedRoute).paramMap.pipe(
      map(params => (params.get('eventId') ?? '').toLowerCase()),
      distinctUntilChanged(),
      takeUntilDestroyed(this.destroy),
    ).subscribe(id => {
      this.clear();
      this.eventId.set(id);
      void this.load();
    });
  }

  protected load(keepSelection = false): Promise<void> {
    const eventId = this.eventId();
    if (!eventId) return Promise.resolve();
    if (keepSelection) this.request?.unsubscribe();
    else this.clear();
    this.loading.set(true);
    return new Promise(resolve => {
      this.request = forkJoin({ event: this.api.eventScope(eventId), page: this.readPage() })
        .pipe(takeUntilDestroyed(this.destroy), finalize(resolve)).subscribe({
          next: ({ event, page }) => {
            this.loading.set(false);
            if (event.id !== eventId) {
              this.clear();
              this.unavailable.set(true);
              return;
            }
            this.event.set(event);
            this.acceptPage(page, eventId);
            this.select(this.selectedPresentationId);
            this.unavailable.set(false);
          },
          error: () => {
            this.clear();
            this.unavailable.set(true);
          },
        });
    });
  }

  protected loadMore(): void {
    const cursor = this.cursor();
    if (!cursor || this.loading()) return;
    const eventId = this.eventId();
    this.loading.set(true);
    this.pageError.set(false);
    this.request = this.readPage(cursor)
      .pipe(takeUntilDestroyed(this.destroy), finalize(() => this.loading.set(false))).subscribe({
        next: page => this.acceptPage(page, eventId, cursor),
        error: error => {
          const { httpStatus } = normalizeApiError(error);
          if (httpStatus === 401 || httpStatus === 403 || httpStatus === 404) {
            this.clear();
            this.unavailable.set(true);
          } else {
            this.pageError.set(true);
          }
        },
      });
  }

  protected select(id: string): void {
    const presentation = this.presentations().find(item => item.id === id) ?? null;
    this.selectedPresentationId = presentation?.id ?? '';
    this.selected.set(presentation);
  }

  private readPage(cursor?: string) {
    return this.api.read<Page<AqFeedbackWorkspaceRef>>('me/presentation-feedback', {
      pageSize: AQ_FEEDBACK_WORKSPACES_PAGE_SIZE, ...(cursor ? { cursor } : {}),
    });
  }

  private acceptPage(page: Page<AqFeedbackWorkspaceRef>, eventId: string, cursor?: string): void {
    const byId = new Map((cursor ? this.presentations() : []).map(row => [row.id, row]));
    for (const { presentation } of page.items) {
      if (presentation.eventId === eventId) byId.set(presentation.id, presentation);
    }
    this.presentations.set([...byId.values()]);
    this.cursor.set(page.nextCursor === cursor ? undefined : page.nextCursor);
  }

  private clear(keepSelection = false): void {
    if (!keepSelection) this.selectedPresentationId = '';
    this.request?.unsubscribe();
    this.event.set(null);
    this.presentations.set([]);
    this.selected.set(null);
    this.cursor.set(undefined);
    this.loading.set(false);
    this.unavailable.set(false);
    this.pageError.set(false);
  }
}
