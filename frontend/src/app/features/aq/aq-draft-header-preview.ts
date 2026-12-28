import { HttpClient } from '@angular/common/http';
import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { I18nService } from '../../core/i18n/i18n.service';
import { boundedAqDesignImageHeader } from './aq-design-image-header';
import { AQ_DESIGN_IMAGE_NORMALIZER } from './aq-design-image-picker';
import { aqDesignImageCandidatePath, aqDesignImageHash, aqHeaderClip, type AqDraftHeader } from './aq-draft-header';

@Component({
  selector: 'app-aq-draft-header-preview',
  template: `
    @if (source(); as src) {
      <div class="header-preview" [style.justify-content]="header().selection.placement">
        <img [src]="src" [alt]="header().selection.alternativeText" [style.clip-path]="clip()">
      </div>
    } @else if (unavailable()) {
      <p role="status">{{ i18n.locale() === 'ja' ? 'ヘッダー画像を表示できません。' : 'The header image is unavailable.' }}</p>
    }
  `,
  styles: `
    .header-preview { display: flex; }
    img { display: block; max-inline-size: 100%; max-block-size: 12rem; }
  `,
})
export class AqDraftHeaderPreview {
  readonly formId = input<string>();
  readonly targetId = input<string>();
  readonly header = input.required<AqDraftHeader>();
  protected readonly i18n = inject(I18nService);
  protected readonly source = signal('');
  protected readonly unavailable = signal(false);
  protected readonly clip = computed(() => aqHeaderClip(this.header().selection.crop));
  private readonly http = inject(HttpClient);
  private readonly normalizeImage = inject(AQ_DESIGN_IMAGE_NORMALIZER);
  private readonly identity = computed(() => {
    const { selection, contentSha256 } = this.header();
    return { formId: this.formId(), targetId: this.targetId(), fileObjectId: selection.fileObjectId,
      versionId: selection.versionId, contentSha256 };
  }, { equal: (a, b) => a.formId === b.formId && a.targetId === b.targetId && a.fileObjectId === b.fileObjectId &&
    a.versionId === b.versionId && a.contentSha256 === b.contentSha256 });

  constructor() {
    effect(onCleanup => {
      const { formId, targetId, fileObjectId, versionId, contentSha256 } = this.identity();
      this.source.set('');
      this.unavailable.set(false);
      const ownerId = formId ?? targetId;
      if (!ownerId) return;
      let active = true;
      const subscription = this.http.get(aqDesignImageCandidatePath(formId ? 'forms' : 'survey-targets', ownerId, fileObjectId, versionId),
        { responseType: 'blob' }).subscribe({
        next: async blob => {
          try {
            if (blob.size > 2 * 1024 * 1024) throw new Error('Image exceeds the preview limit');
            const bytes = await blob.arrayBuffer();
            if (!active) return;
            if (!boundedAqDesignImageHeader(bytes, blob.type) || await aqDesignImageHash(bytes) !== contentSha256)
              throw new Error('Image version unavailable');
            if (!active) return;
            const image = await this.normalizeImage(new File([blob], 'header-image', { type: blob.type }));
            if (active) this.source.set(image);
          } catch {
            if (active) this.unavailable.set(true);
          }
        },
        error: () => this.unavailable.set(true),
      });
      onCleanup(() => {
        active = false;
        subscription.unsubscribe();
      });
    });
  }
}
