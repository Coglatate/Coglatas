import { Component, DestroyRef, computed, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Observable, map, switchMap, throwIfEmpty } from 'rxjs';
import { I18nService } from '../../core/i18n/i18n.service';
import { createCryptographicUuid } from '../../core/security/client-id';
import { AqApi, aqSegment } from './aq-api';

type ExportState = 'queued' | 'building' | 'ready' | 'failed' | 'cancelled' | 'revoked' | 'expired';
interface ExportStatus { exportRequestId: string; state: ExportState; attemptCount?: number }
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const states = new Set<ExportState>(['queued', 'building', 'ready', 'failed', 'cancelled', 'revoked', 'expired']);
const copy = {
  en: {
    heading: 'CSV export', request: 'Prepare CSV', generate: 'Generate or retry CSV', refresh: 'Check CSV status', save: 'Download CSV',
    error: 'The CSV operation could not be confirmed. Check the current state and try again.',
    states: { queued: 'Queued', building: 'Generating', ready: 'Ready', failed: 'Failed', cancelled: 'Cancelled',
      revoked: 'Access revoked', expired: 'Expired' },
  },
  ja: {
    heading: 'CSV出力', request: 'CSVを準備', generate: 'CSVを生成・再試行', refresh: 'CSVの状態を確認', save: 'CSVをダウンロード',
    error: 'CSVの操作を確認できませんでした。状態を確認してから操作してください。',
    states: { queued: '待機中', building: '生成中', ready: 'ダウンロード可能', failed: '生成失敗', cancelled: 'キャンセル済み',
      revoked: 'アクセス取り消し済み', expired: '期限切れ' },
  },
} as const;

@Component({
  selector: 'app-aq-workspace-survey-export',
  styles: [`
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
      @if (failed()) { <p role="alert">{{ labels().error }}</p> }
      @if (status(); as current) {
        <p role="status">{{ labels().states[current.state] }}</p>
        <button type="button" [disabled]="busy()" (click)="check()">{{ labels().refresh }}</button>
        @if (current.state === 'queued' || current.state === 'building') {
          <button type="button" [disabled]="busy()" (click)="generate()">{{ labels().generate }}</button>
        }
        @if (current.state === 'ready') {
          <button type="button" [disabled]="busy()" (click)="download()">{{ labels().save }}</button>
        }
      }
      @if (!status() || terminal()) {
        <button type="button" [disabled]="busy()" (click)="request()">{{ labels().request }}</button>
      }
    </section>
  `,
})
export class AqWorkspaceSurveyExport {
  readonly formId = input.required<string>();
  readonly versionId = input.required<string>();
  private readonly api = inject(AqApi);
  private readonly destroy = inject(DestroyRef);
  private readonly i18n = inject(I18nService);
  private readonly path = computed(() => 'forms/' + aqSegment(this.formId()) + '/workspace-publication/exports');
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  protected readonly status = signal<ExportStatus | null>(null);
  protected readonly terminal = computed(() => ['failed', 'cancelled', 'revoked', 'expired'].includes(this.status()?.state ?? ''));
  protected readonly busy = signal(false);
  protected readonly failed = signal(false);
  private creationKey?: string;
  private grantKey?: string;

  protected request(): void {
    if (this.busy() || (this.status() && !this.terminal())) return;
    this.grantKey = undefined;
    const key = this.creationKey ??= createCryptographicUuid();
    this.run(this.api.command<ExportStatus & { execution?: string }>(
      'POST', this.path() + '?versionId=' + aqSegment(this.versionId()),
      { mode: 'aggregate', columns: ['questionLabel', 'responseCount', 'choiceLabel', 'choiceCount'] }, key,
    ), receipt => {
      if (receipt?.execution !== 'durable' || receipt.state !== 'queued' || !uuid.test(receipt.exportRequestId)) return false;
      this.status.set(receipt);
      this.creationKey = undefined;
      return true;
    });
  }

  protected check(): void {
    const status = this.status();
    if (!status) return;
    this.run(this.api.read<ExportStatus>(this.exportPath(status.exportRequestId)), result => this.acceptStatus(status, result));
  }

  protected generate(): void {
    const status = this.status();
    if (!status || (status.state !== 'queued' && status.state !== 'building')) return;
    this.run(this.api.command<ExportStatus>('POST', this.exportPath(status.exportRequestId) + '/retry', {}),
      result => this.acceptStatus(status, result));
  }

  protected download(): void {
    const status = this.status();
    if (status?.state !== 'ready' || this.busy()) return;
    const path = this.exportPath(status.exportRequestId) + '/download-grants';
    const key = this.grantKey ??= createCryptographicUuid();
    this.run(this.api.command<{ grantId: string; expiresAt: string }>('POST', path, {}, key).pipe(switchMap(grant => {
      const expires = Date.parse(grant?.expiresAt);
      if (Number.isFinite(expires) && expires <= Date.now()) this.grantKey = undefined;
      if (!uuid.test(grant?.grantId) || !Number.isFinite(expires) || expires <= Date.now())
        throw new Error('Invalid CSV download grant');
      return this.api.download(path + '/' + aqSegment(grant.grantId) + '/content');
    })), blob => {
      if (!(blob instanceof Blob) || !blob.size || !blob.type.startsWith('text/csv')) return false;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'workspace-survey.csv';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      this.grantKey = undefined;
      return true;
    });
  }

  private exportPath(id: string): string { return this.path() + '/' + aqSegment(id); }

  private acceptStatus(current: ExportStatus, result: ExportStatus): boolean {
    if (result?.exportRequestId !== current.exportRequestId || !states.has(result.state) ||
        (result.attemptCount !== undefined && (!Number.isSafeInteger(result.attemptCount) || result.attemptCount < 0))) return false;
    this.status.set(result);
    return true;
  }

  private run<T>(operation: Observable<T>, accept: (value: T) => boolean): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.failed.set(false);
    operation.pipe(throwIfEmpty(), map(accept), takeUntilDestroyed(this.destroy)).subscribe({
      next: accepted => { this.busy.set(false); this.failed.set(!accepted); },
      error: () => { this.busy.set(false); this.failed.set(true); },
    });
  }
}
