import { Component, DestroyRef, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Observable, catchError, map, switchMap, throwError, throwIfEmpty } from 'rxjs';
import { normalizeApiError } from '../../core/api/api-error.adapter';
import { I18nService } from '../../core/i18n/i18n.service';
import { createCryptographicUuid } from '../../core/security/client-id';
import { AqApi, aqSegment } from './aq-api';

type ExportState = 'queued' | 'building' | 'ready' | 'failed' | 'cancelled' | 'revoked' | 'expired';
interface ExportStatus { exportRequestId: string; state: ExportState; attemptCount?: number; expiresAt?: string }
interface HistoryItem { exportRequestId: string; mode: 'aggregate' | 'detail'; createdAtUtc: string; recordedState: ExportState; attemptCount: number }
interface ExportHistory { items: HistoryItem[]; hasOlder: boolean }
const exportColumns = ['questionLabel', 'responseCount', 'choiceLabel', 'choiceCount', 'numericMean', 'eligibleDenominator'] as const;
type ExportColumn = typeof exportColumns[number];
const defaultColumns: readonly ExportColumn[] = ['questionLabel', 'responseCount', 'choiceLabel', 'choiceCount'];
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const states = new Set<ExportState>(['queued', 'building', 'ready', 'failed', 'cancelled', 'revoked', 'expired']);
const copy = {
  en: {
    heading: 'CSV export', request: 'Prepare CSV', generate: 'Generate or retry CSV', refresh: 'Check CSV status', save: 'Download CSV',
    columns: 'CSV columns', expires: 'Download available until',
    history: 'CSV export history', loadHistory: 'Show recent exports', refreshHistory: 'Refresh export history',
    emptyHistory: 'You have no exports for this version.', olderHistory: 'Showing your 20 most recent exports for this version.',
    recorded: 'Recorded status', requested: 'Requested', open: 'Check status', aggregate: 'Aggregate CSV', detail: 'Detailed CSV',
    cancel: 'Cancel CSV export', cancelPrompt: 'Stop this CSV export?', cancelConfirm: 'Confirm cancellation', keep: 'Keep export',
    attempts: (count: number) => `Generation attempts: ${count}`,
    grantExpired: 'The download link expired. Request a new link by downloading again.',
    column: { questionLabel: 'Question', responseCount: 'Responses', choiceLabel: 'Choice', choiceCount: 'Choice responses',
      numericMean: 'Average', eligibleDenominator: 'Eligible answers' },
    error: 'The CSV operation could not be confirmed. Check the current state and try again.',
    states: { queued: 'Queued', building: 'Generating', ready: 'Ready', failed: 'Failed', cancelled: 'Cancelled',
      revoked: 'Access revoked', expired: 'Expired' },
  },
  ja: {
    heading: 'CSV出力', request: 'CSVを準備', generate: 'CSVを生成・再試行', refresh: 'CSVの状態を確認', save: 'CSVをダウンロード',
    columns: 'CSV の列', expires: 'ダウンロード期限',
    history: 'CSV出力履歴', loadHistory: '最近の出力を表示', refreshHistory: '出力履歴を更新',
    emptyHistory: 'この版の出力はありません。', olderHistory: 'この版の最新20件の出力を表示しています。',
    recorded: '記録された状態', requested: 'リクエスト日時', open: '状態を確認', aggregate: '集計CSV', detail: '詳細CSV',
    cancel: 'CSV出力をキャンセル', cancelPrompt: 'このCSV出力を停止しますか？', cancelConfirm: 'キャンセルを確定', keep: '出力を続ける',
    attempts: (count: number) => `生成の試行回数: ${count}`,
    grantExpired: 'ダウンロードリンクの有効期限が切れました。もう一度ダウンロードすると、新しいリンクが発行されます。',
    column: { questionLabel: '設問', responseCount: '回答数', choiceLabel: '選択肢', choiceCount: '選択肢の回答数',
      numericMean: '平均', eligibleDenominator: '集計対象の回答数' },
    error: 'CSVの操作を確認できませんでした。状態を確認してから操作してください。',
    states: { queued: '待機中', building: '生成中', ready: 'ダウンロード可能', failed: '生成失敗', cancelled: 'キャンセル済み',
      revoked: 'アクセス取り消し済み', expired: '期限切れ' },
  },
} as const;

@Component({
  selector: 'app-aq-workspace-survey-export',
  styles: [`
    .aq-export-columns {
      display: flex;
      flex-wrap: wrap;
      gap: var(--coglatas-space-2) var(--coglatas-space-3);
      margin: 0 0 var(--coglatas-space-3);
      border: 1px solid var(--coglatas-color-border-default);
    }
    .aq-export-columns label { display: flex; align-items: center; gap: var(--coglatas-space-1); }
    .aq-export-history { padding-inline-start: 1.25rem; }
    .aq-export-history li { margin-block: .5rem; }
    button {
      min-block-size: var(--coglatas-touch-target);
      margin-inline-end: var(--coglatas-space-2);
      margin-block-end: var(--coglatas-space-2);
      padding-inline: var(--coglatas-space-3);
      border: 1px solid var(--coglatas-color-border-strong);
      border-radius: .5rem;
      background: var(--coglatas-color-bg-control);
      color: inherit;
      font: inherit;
    }
  `],
  template: `
    <section [attr.aria-label]="labels().heading">
      @if (failed()) { <p role="alert">{{ grantExpired() ? labels().grantExpired : labels().error }}</p> }
      @if (status(); as current) {
        <p role="status">{{ labels().states[current.state] }}</p>
        @if (current.attemptCount !== undefined) { <p>{{ labels().attempts(current.attemptCount) }}</p> }
        @if (current.expiresAt; as expires) {
          <p>{{ labels().expires }} <time [attr.datetime]="expires">{{ i18n.formatDateTime(expires, dateOptions) }}</time></p>
        }
        <button type="button" [disabled]="busy()" (click)="check()">{{ labels().refresh }}</button>
        @if (current.state === 'queued' || current.state === 'building') {
          <button type="button" [disabled]="busy() || confirmCancel()" (click)="generate()">{{ labels().generate }}</button>
          @if (confirmCancel()) {
            <p role="status">{{ labels().cancelPrompt }}</p>
            <button type="button" [disabled]="busy()" (click)="cancel()">{{ labels().cancelConfirm }}</button>
            <button type="button" [disabled]="busy()" (click)="confirmCancel.set(false)">{{ labels().keep }}</button>
          } @else {
            <button type="button" [disabled]="busy()" (click)="confirmCancel.set(true)">{{ labels().cancel }}</button>
          }
        }
        @if (current.state === 'ready') {
          <button type="button" [disabled]="busy()" (click)="download()">{{ labels().save }}</button>
        }
      }
      @if (!status() || terminal()) {
        <fieldset [disabled]="busy() || requestUncertain()" class="aq-export-columns">
          <legend>{{ labels().columns }}</legend>
          @for (column of columns; track column) {
            <label><input type="checkbox" [checked]="selectedColumns().includes(column)" (change)="toggleColumn(column)" />
              {{ labels().column[column] }}</label>
          }
        </fieldset>
        <button type="button" [disabled]="busy() || !selectedColumns().length" (click)="request()">{{ labels().request }}</button>
      }
      <section [attr.aria-label]="labels().history">
        <h5>{{ labels().history }}</h5>
        <button type="button" [disabled]="busy()" (click)="loadHistory()">
          {{ history() ? labels().refreshHistory : labels().loadHistory }}
        </button>
        @if (history(); as recent) {
          @if (!recent.items.length) { <p>{{ labels().emptyHistory }}</p> }
          @else {
            <ul class="aq-export-history">
              @for (item of recent.items; track item.exportRequestId) {
                <li>
                  {{ labels()[item.mode] }} · {{ labels().requested }}
                  <time [attr.datetime]="item.createdAtUtc">{{ i18n.formatDateTime(item.createdAtUtc, dateOptions) }}</time>
                  <span>{{ labels().recorded }} {{ labels().states[item.recordedState] }} · {{ labels().attempts(item.attemptCount) }}</span>
                  <button type="button" [disabled]="busy() || requestUncertain()" (click)="selectHistory(item.exportRequestId)">
                    {{ labels().open }}
                  </button>
                </li>
              }
            </ul>
          }
          @if (recent.hasOlder) { <p>{{ labels().olderHistory }}</p> }
        }
      </section>
    </section>
  `,
})
export class AqWorkspaceSurveyExport {
  readonly formId = input.required<string>();
  readonly versionId = input.required<string>();
  private readonly scope = computed(() => ({ formId: this.formId(), versionId: this.versionId() }));
  private readonly api = inject(AqApi);
  private readonly destroy = inject(DestroyRef);
  protected readonly i18n = inject(I18nService);
  protected readonly dateOptions = { dateStyle: 'medium', timeStyle: 'short' } as const;
  protected readonly columns = exportColumns;
  protected readonly selectedColumns = signal(defaultColumns);
  protected readonly requestUncertain = linkedSignal({ source: this.scope, computation: () => false });
  protected readonly grantExpired = linkedSignal({ source: this.scope, computation: () => false });
  private readonly path = computed(() => 'forms/' + aqSegment(this.formId()) + '/workspace-publication/exports');
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  protected readonly status = linkedSignal({ source: this.scope, computation: (): ExportStatus | null => null });
  protected readonly history = linkedSignal({ source: this.scope, computation: (): ExportHistory | null => null });
  protected readonly terminal = computed(() => ['failed', 'cancelled', 'revoked', 'expired'].includes(this.status()?.state ?? ''));
  protected readonly busy = linkedSignal({ source: this.scope, computation: () => false });
  protected readonly failed = linkedSignal({ source: this.scope, computation: () => false });
  protected readonly confirmCancel = linkedSignal({ source: this.scope, computation: () => false });
  private readonly keys = linkedSignal({ source: this.scope, computation: (): { creation?: string; grant?: string } => ({}) });

  protected toggleColumn(column: ExportColumn): void {
    if (this.busy() || this.requestUncertain()) return;
    this.selectedColumns.update(selected => selected.includes(column) ?
      selected.filter(item => item !== column) : exportColumns.filter(item => item === column || selected.includes(item)));
  }

  protected request(): void {
    const columns = this.selectedColumns();
    if (this.busy() || (this.status() && !this.terminal()) || !columns.length) return;
    this.requestUncertain.set(true);
    this.keys().grant = undefined;
    const key = this.keys().creation ??= createCryptographicUuid();
    this.run(this.api.command<ExportStatus & { execution?: string }>(
      'POST', this.path() + '?versionId=' + aqSegment(this.versionId()),
      { mode: 'aggregate', columns }, key,
    ), receipt => {
      if (receipt?.execution !== 'durable' || receipt.state !== 'queued' || !uuid.test(receipt.exportRequestId)) return false;
      this.status.set(receipt);
      this.keys().creation = undefined;
      this.requestUncertain.set(false);
      return true;
    });
  }

  protected loadHistory(): void {
    this.run(this.api.read<ExportHistory>(this.path() + '?versionId=' + aqSegment(this.versionId())), result => {
      if (!Array.isArray(result?.items) || result.items.length > 20 || typeof result.hasOlder !== 'boolean' ||
          !result.items.every(item => uuid.test(item?.exportRequestId) && (item.mode === 'aggregate' || item.mode === 'detail') &&
            states.has(item.recordedState) && Number.isFinite(Date.parse(item.createdAtUtc)) &&
            Number.isSafeInteger(item.attemptCount) && item.attemptCount >= 0)) return false;
      this.history.set(result);
      return true;
    });
  }

  protected selectHistory(id: string): void {
    if (this.requestUncertain() || !this.history()?.items.some(item => item.exportRequestId === id)) return;
    this.run(this.api.read<ExportStatus>(this.exportPath(id)), result => {
      if (!this.acceptStatus(id, result)) return false;
      this.confirmCancel.set(false);
      this.keys().grant = undefined;
      return true;
    });
  }

  protected check(): void {
    const status = this.status();
    if (!status) return;
    this.run(this.api.read<ExportStatus>(this.exportPath(status.exportRequestId)), result => this.acceptStatus(status.exportRequestId, result));
  }

  protected generate(): void {
    const status = this.status();
    if (!status || (status.state !== 'queued' && status.state !== 'building')) return;
    this.run(this.api.command<ExportStatus>('POST', this.exportPath(status.exportRequestId) + '/retry', {}),
      result => this.acceptStatus(status.exportRequestId, result));
  }

  protected cancel(): void {
    const current = this.status();
    if (!this.confirmCancel() || !current || (current.state !== 'queued' && current.state !== 'building')) return;
    this.run(this.api.command<ExportStatus>('POST', this.exportPath(current.exportRequestId) + '/cancel', {}),
      result => result?.state === 'cancelled' && this.acceptStatus(current.exportRequestId, result));
  }

  protected download(): void {
    const status = this.status();
    if (status?.state !== 'ready' || this.busy()) return;
    const path = this.exportPath(status.exportRequestId) + '/download-grants';
    const scope = this.scope();
    const key = this.keys().grant ??= createCryptographicUuid();
    this.grantExpired.set(false);
    this.run(this.api.command<{ grantId: string; expiresAt: string }>('POST', path, {}, key).pipe(switchMap(grant => {
      if (this.scope() !== scope) return throwError(() => new Error('CSV selection changed'));
      const expires = Date.parse(grant?.expiresAt);
      if (Number.isFinite(expires) && expires <= Date.now()) {
        this.keys().grant = undefined;
        this.grantExpired.set(true);
      }
      if (!uuid.test(grant?.grantId) || !Number.isFinite(expires) || expires <= Date.now())
        throw new Error('Invalid CSV download grant');
      return this.api.download(path + '/' + aqSegment(grant.grantId) + '/content');
    }), catchError(error => {
      const { httpStatus } = normalizeApiError(error);
      if (this.scope() === scope && (httpStatus === 404 || httpStatus === 410)) {
        this.keys().grant = undefined;
        this.grantExpired.set(true);
      }
      return throwError(() => error);
    })), blob => {
      if (!(blob instanceof Blob) || !blob.size || !blob.type.startsWith('text/csv')) return false;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'workspace-survey.csv';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      this.keys().grant = undefined;
      return true;
    });
  }

  private exportPath(id: string): string { return this.path() + '/' + aqSegment(id); }

  private acceptStatus(id: string, result: ExportStatus): boolean {
    if (result?.exportRequestId !== id || !states.has(result.state) ||
        (result.attemptCount !== undefined && (!Number.isSafeInteger(result.attemptCount) || result.attemptCount < 0)) ||
        (result.expiresAt !== undefined && !Number.isFinite(Date.parse(result.expiresAt)))) return false;
    this.status.set(result);
    if (result.state !== 'queued' && result.state !== 'building') this.confirmCancel.set(false);
    return true;
  }

  private run<T>(operation: Observable<T>, accept: (value: T) => boolean): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.failed.set(false);
    const scope = this.scope();
    operation.pipe(throwIfEmpty(), map(value => this.scope() === scope ? accept(value) : undefined),
      takeUntilDestroyed(this.destroy)).subscribe({
      next: accepted => {
        if (this.scope() !== scope) return;
        this.busy.set(false);
        this.failed.set(!accepted);
      },
      error: () => {
        if (this.scope() !== scope) return;
        this.busy.set(false);
        this.failed.set(true);
      },
    });
  }
}
