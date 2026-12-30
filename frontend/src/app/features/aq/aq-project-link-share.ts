import { Component, DestroyRef, computed, effect, inject, input, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { type Observable, switchMap } from 'rxjs';
import { AuthSessionFacade } from '../../core/auth/auth-session.facade';
import { I18nService } from '../../core/i18n/i18n.service';
import { ActiveWorkspaceFacade } from '../../core/workspace/active-workspace.facade';
import { type ConversationDto, MessagingApi } from '../messaging/messaging.api';

interface ProjectChannel {
  id: string;
  title: string;
}

interface ShareScope {
  tenantId: string;
  userId: string;
  workspaceId: string;
  projectId: string;
  url: string;
}

const ja = {
  title: 'Coglatasのプロジェクトチャンネルで共有',
  loading: '共有先を読み込み中…',
  empty: 'このページに共有できるチャンネルはありません。',
  destination: '共有先',
  choose: 'チャンネルを選択してください',
  confirm: (channel: string) => `${channel} に次の公開リンクを送信します。`,
  send: '公開リンクを送信',
  sending: '送信を確認しています…',
  sent: 'チャンネルに公開リンクを投稿しました。',
  previous: '前の共有先',
  next: '次の共有先',
  close: '閉じる',
  cancel: 'キャンセル',
  scopeRequired: '共有には、プロジェクトのワークスペースへのアクセスが必要です。',
  loadFailed: '共有先を取得できませんでした。',
  unconfirmed: '投稿を確認できませんでした。同じ共有先で再試行できます。',
  sendFailed: '共有できませんでした。公開リンクとチャンネルの権限を確認してください。',
};

const en: typeof ja = {
  title: 'Share to a Coglatas project channel',
  loading: 'Loading channels…',
  empty: 'No channels are available for sharing this page.',
  destination: 'Destination',
  choose: 'Choose a channel',
  confirm: channel => `Send this public link to ${channel}.`,
  send: 'Send public link',
  sending: 'Confirming the post…',
  sent: 'Public link posted to the channel.',
  previous: 'Previous channels',
  next: 'Next channels',
  close: 'Close',
  cancel: 'Cancel',
  scopeRequired: 'Sharing requires access to the project workspace.',
  loadFailed: 'Could not load channels.',
  unconfirmed: 'Could not confirm the post. You can retry to the same channel.',
  sendFailed: 'Could not share the link. Check that it is current and you have permission to post.',
};

const copyByLocale = { ja, en };
type ShareError = 'scopeRequired' | 'loadFailed' | 'unconfirmed' | 'sendFailed';

@Component({
  selector: 'app-aq-project-link-share',
  template: `
    @let labels = copy();
    <fieldset class="qr-poster">
      <legend>{{ labels.title }}</legend>
      @if (loading()) { <p role="status">{{ labels.loading }}</p> }
      @if (!loading() && !channels().length && !error()) { <p>{{ labels.empty }}</p> }
      @if (channels().length) {
        <label>{{ labels.destination }}
          <select [value]="selection()?.channel.id || ''" [disabled]="sending() || sent()" (change)="choose($event)">
            <option value="">{{ labels.choose }}</option>
            @for (channel of channels(); track channel.id) { <option [value]="channel.id">{{ channel.title }}</option> }
          </select>
        </label>
      }
      @if (selection(); as destination) {
        <p>{{ labels.confirm(destination.channel.title) }}</p>
        <p>{{ url() }}</p>
        <button type="button" [disabled]="sending() || sent()" (click)="send()">{{ labels.send }}</button>
      }
      @if (error(); as reason) { <p role="alert">{{ labels[reason] }}</p> }
      @if (sending()) { <p role="status">{{ labels.sending }}</p> }
      @if (sent()) { <p role="status">{{ labels.sent }}</p> }
      <div class="qr-actions">
        @if (pageNumber() > 1) {
          <button type="button" [disabled]="loading() || sending() || sent()" (click)="pageNumber.update(page => page - 1)">{{ labels.previous }}</button>
        }
        @if (hasMore()) {
          <button type="button" [disabled]="loading() || sending() || sent()" (click)="pageNumber.update(page => page + 1)">{{ labels.next }}</button>
        }
        <button type="button" [disabled]="sending()" (click)="dismissed.emit()">{{ sent() ? labels.close : labels.cancel }}</button>
      </div>
    </fieldset>
  `,
  styles: `
    :host { flex: 0 0 100%; min-inline-size: 0; }
    fieldset { display: grid; gap: .65rem; min-inline-size: 0; overflow-wrap: anywhere; }
    select { display: block; max-inline-size: 100%; }
    .qr-actions { display: flex; flex-wrap: wrap; gap: .5rem; }
  `,
  host: { '[attr.lang]': 'i18n.localeTag()' }
})
export class AqProjectLinkShare {
  readonly projectId = input.required<string>();
  readonly url = input.required<string>();
  readonly refreshUrl = input.required<() => Observable<string>>();
  readonly dismissed = output();
  protected readonly i18n = inject(I18nService);
  protected readonly copy = computed(() => copyByLocale[this.i18n.locale()]);
  private readonly auth = inject(AuthSessionFacade);
  private readonly workspace = inject(ActiveWorkspaceFacade);
  private readonly messaging = inject(MessagingApi);
  private readonly destroyRef = inject(DestroyRef);
  private readonly scope = computed<ShareScope | null>(() => {
    const tenant = this.auth.currentTenant();
    const tenantId = tenant?.isAvailable && !tenant.isPlatformScope ? tenant.tenantId : null;
    const userId = this.auth.currentUser()?.userId;
    const workspaceId = this.workspace.activeWorkspace()?.id;
    const projectId = this.projectId();
    const url = this.url();
    return tenantId && userId && workspaceId && projectId && url ? { tenantId, userId, workspaceId, projectId, url } : null;
  });
  protected readonly channels = signal<ProjectChannel[]>([]);
  protected readonly pageNumber = signal(1);
  protected readonly hasMore = signal(false);
  protected readonly selection = signal<{ channel: ProjectChannel; requestId: string } | null>(null);
  protected readonly loading = signal(false);
  protected readonly sending = signal(false);
  protected readonly sent = signal(false);
  protected readonly error = signal<ShareError | null>(null);

  constructor() {
    effect(onCleanup => {
      const scope = this.scope();
      const page = this.pageNumber();
      this.channels.set([]);
      this.selection.set(null);
      this.hasMore.set(false);
      this.error.set(null);
      this.sent.set(false);
      this.loading.set(Boolean(scope));
      if (!scope) {
        this.error.set('scopeRequired');
        return;
      }
      const request = this.messaging.listConversations('All', page).subscribe({
        next: result => {
          if (this.scope() !== scope) {return;}
          this.channels.set((result.items ?? []).filter(row => this.matchesProject(row, scope)));
          this.hasMore.set(typeof result.totalCount === 'number' && typeof result.pageSize === 'number' &&
            result.pageSize > 0 && page * result.pageSize < result.totalCount);
          this.loading.set(false);
        },
        error: () => {
          this.error.set('loadFailed');
          this.loading.set(false);
        },
      });
      onCleanup(() => request.unsubscribe());
    });
  }

  protected choose(event: Event): void {
    const id = (event.target as HTMLSelectElement).value;
    const channel = this.channels().find(row => row.id === id);
    this.selection.set(channel ? { channel, requestId: crypto.randomUUID() } : null);
    this.error.set(null);
  }

  protected send(): void {
    const scope = this.scope();
    const selection = this.selection();
    if (!scope || !selection || this.sending() || this.sent()) {return;}
    this.error.set(null);
    this.sending.set(true);
    const channelId = selection.channel.id;
    const cancelled = () => this.scope() !== scope || this.selection() !== selection;
    this.messaging.getConversation(channelId).pipe(
      switchMap(channel => {
        const member = channel.members?.find(row => row.userId === scope.userId);
        if (cancelled() || !this.matchesProject(channel, scope) || channel.id !== channelId || channel.isLocked !== false ||
            channel.title !== selection.channel.title || member?.canRead !== true || member.canPost !== true ||
            member.leftAt || member.removedAt) {
          throw new Error('The project channel is unavailable');
        }
        return this.refreshUrl()();
      }),
      switchMap(url => {
        if (cancelled() || url !== scope.url) {throw new Error('The public link changed');}
        return this.messaging.sendMessage(channelId, url, selection.requestId);
      }),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe({
      next: message => {
        this.sending.set(false);
        if (cancelled()) {return;}
        if (typeof message.id === 'string' && message.id && message.conversationId === channelId &&
            message.workspaceId === scope.workspaceId && message.body === scope.url) {
          this.sent.set(true);
        } else {
          this.error.set('unconfirmed');
        }
      },
      error: () => {
        this.sending.set(false);
        if (!cancelled()) {this.error.set('sendFailed');}
      },
    });
  }

  private matchesProject(row: ConversationDto, scope: ShareScope): row is ConversationDto & ProjectChannel {
    return row.workspaceId === scope.workspaceId && row.projectId === scope.projectId &&
      (row.type === 'ProjectChannel' || row.type === 1) && row.isArchived === false &&
      typeof row.id === 'string' && row.id.length > 0 && typeof row.title === 'string' && row.title.trim().length > 0;
  }
}
