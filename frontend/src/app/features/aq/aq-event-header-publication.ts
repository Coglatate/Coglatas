import { Component, DestroyRef, computed, inject, input, linkedSignal, output } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { I18nService } from '../../core/i18n/i18n.service';
import { AqApi, aqSegment } from './aq-api';

interface HeaderReview {
  reviewDigest: string;
  imageBase64: string;
  contentType: string;
  isDecorative: boolean;
  alternativeText: string;
  placement: 'start' | 'center' | 'end';
  draftRevision: number;
}

interface HeaderPublication { targetVersionNo: number; headerImageRef?: string }

const copy = {
  en: {
    review: 'Review header for publication',
    notice: 'Anyone with the current survey link can see this cropped image after you publish it.',
    publish: 'Publish reviewed header',
    dismiss: 'Cancel review',
    revoke: 'Revoke public header',
    error: 'The header action could not be completed. Reload the draft and publication, then try again.',
    previewError: 'The reviewed header image could not be displayed.',
  },
  ja: {
    review: 'ヘッダー画像の公開内容を確認',
    notice: '公開すると、有効なアンケートリンクを持つ人はこの切り抜き画像を表示できます。',
    publish: '確認したヘッダー画像を公開',
    dismiss: '確認をキャンセル',
    revoke: 'ヘッダー画像の公開を取り消す',
    error: 'ヘッダー画像の操作を完了できませんでした。下書きと公開情報を再読み込みして、もう一度お試しください。',
    previewError: '確認用のヘッダー画像を表示できませんでした。',
  },
} as const;

@Component({
  selector: 'app-aq-event-header-publication',
  template: `
    <div class="aq-actions">
      @if (hasDraft() && !review()) {
        <button type="button" [disabled]="disabled() || pending()" (click)="reviewHeader()">{{ labels().review }}</button>
      }
      @if (hasPublishedHeader()) {
        <button type="button" [disabled]="disabled() || pending()" (click)="revoke()">{{ labels().revoke }}</button>
      }
    </div>
    @if (review(); as image) {
      <div class="aq-panel header-review">
        <p>{{ labels().notice }}</p>
        <div class="header-preview" [style.justify-content]="image.placement">
          <img [src]="imageSource()" [alt]="image.isDecorative ? '' : image.alternativeText"
               (load)="imageReady.set(true)" (error)="previewFailed()">
        </div>
        <div class="aq-actions">
          <button type="button" [disabled]="disabled() || pending() || !imageReady()" (click)="publish()">{{ labels().publish }}</button>
          <button type="button" [disabled]="pending()" (click)="dismiss()">{{ labels().dismiss }}</button>
        </div>
      </div>
    }
    @if (error(); as message) { <p role="status">{{ labels()[message] }}</p> }
  `,
  styles: `
    :host { display: block; }
    .header-review { display: grid; gap: .75rem; }
    .header-review p { margin: 0; }
    .aq-actions { display: flex; flex-wrap: wrap; gap: .5rem; }
    .header-preview { display: flex; }
    img { display: block; max-inline-size: 100%; max-block-size: 12rem; }
  `,
})
export class AqEventHeaderPublication {
  readonly targetId = input.required<string>();
  readonly targetVersionNo = input.required<number>();
  readonly draftRevision = input.required<number>();
  readonly hasDraft = input.required<boolean>();
  readonly hasPublishedHeader = input(false);
  readonly disabled = input(false);
  readonly changed = output<HeaderPublication>();

  private readonly api = inject(AqApi);
  private readonly i18n = inject(I18nService);
  private readonly destroy = inject(DestroyRef);
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  private readonly binding = computed(() => this.targetId() + ':' + this.targetVersionNo() + ':' + this.draftRevision());
  protected readonly review = linkedSignal({ source: this.binding, computation: (): HeaderReview | null => null });
  protected readonly pending = linkedSignal({ source: this.binding, computation: () => false });
  protected readonly error = linkedSignal({ source: this.binding, computation: (): 'error' | 'previewError' | null => null });
  protected readonly imageReady = linkedSignal({ source: this.review, computation: () => false });
  protected readonly imageSource = computed(() => this.review() ? 'data:image/webp;base64,' + this.review()!.imageBase64 : '');
  private readonly route = computed(() => 'survey-targets/' + aqSegment(this.targetId()));

  protected reviewHeader(): void {
    if (this.pending() || this.disabled() || !this.hasDraft()) return;
    const scope = this.binding();
    this.pending.set(true);
    this.error.set(null);
    this.api.read<HeaderReview>(this.route() + '/header-review', { expectedVersionNo: String(this.targetVersionNo()) })
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: result => {
          if (scope !== this.binding()) return;
          this.pending.set(false);
          if (result.draftRevision !== this.draftRevision() || result.contentType !== 'image/webp')
            this.error.set('error');
          else this.review.set(result);
        },
        error: () => this.fail(scope),
      });
  }

  protected publish(): void {
    const review = this.review();
    if (!review || !this.imageReady()) return;
    this.change('PUT', this.route() + '/header',
      { expectedVersionNo: this.targetVersionNo(), headerReviewDigest: review.reviewDigest });
  }

  protected revoke(): void {
    if (!this.hasPublishedHeader()) return;
    this.change('DELETE', this.route() + '/header?expectedVersionNo=' + this.targetVersionNo(), null);
  }

  protected dismiss(): void {
    this.review.set(null);
    this.error.set(null);
  }

  protected previewFailed(): void {
    this.imageReady.set(false);
    this.error.set('previewError');
  }

  private change(method: 'PUT' | 'DELETE', path: string, body: unknown): void {
    if (this.pending() || this.disabled()) return;
    const scope = this.binding();
    this.pending.set(true);
    this.error.set(null);
    this.api.command<HeaderPublication>(method, path, body).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: result => {
        if (scope !== this.binding()) return;
        this.pending.set(false);
        this.review.set(null);
        this.changed.emit(result);
      },
      error: () => this.fail(scope),
    });
  }

  private fail(scope: string): void {
    if (scope !== this.binding()) return;
    this.pending.set(false);
    this.error.set('error');
  }
}
