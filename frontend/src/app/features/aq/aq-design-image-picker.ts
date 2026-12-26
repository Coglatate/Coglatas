import { HttpClient } from '@angular/common/http';
import { Component, DestroyRef, ElementRef, InjectionToken, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { map, of, switchMap } from 'rxjs';
import { I18nService } from '../../core/i18n/i18n.service';
import { aqSegment } from './aq-api';
import { boundedAqDesignImageHeader } from './aq-design-image-header';
import { aqDesignImageCandidatePath, aqDesignImageHash, type AqDraftHeader } from './aq-draft-header';
import { aqReadLogo } from './aq-qr-poster';

interface ImageFile { fileObjectId: string; workspaceId: string; originalFileName: string; contentType: string; createdAt: string; sizeBytes: number }
interface FilePage { items: ImageFile[]; page: number; pageSize: number; totalCount: number }
interface ImageVersion { versionId: string; versionNumber: number; fileName: string; contentType: string; sizeBytes: number; createdAt: string }
interface FileActivity { fileObjectId: string; items: { version?: ImageVersion }[] }
interface ImageUploadReceipt {
  fileObjectId: string;
  ownerId: string;
  originalFileName: string;
  contentType: string;
  fileSize: number;
  createdAt: string;
}

export const AQ_DESIGN_IMAGE_NORMALIZER = new InjectionToken<typeof aqReadLogo>('AQ design image normalization', {
  providedIn: 'root',
  factory: () => aqReadLogo,
});

const cropEdges = ['top', 'right', 'bottom', 'left'] as const;
const placements = ['start', 'center', 'end'] as const;
type CropEdge = typeof cropEdges[number];
type Placement = typeof placements[number];
const emptyCrop: Record<CropEdge, number> = { top: 0, right: 0, bottom: 0, left: 0 };

const imageTypes = ['image/png', 'image/jpeg'];
const maxImageBytes = 2 * 1024 * 1024;
const copy = {
  en: {
    title: 'Review an image from Files', only: 'The image is shown in this preview only.',
    chooseHeader: 'Choose a header image from Files', applyHeader: 'Use this image in the draft',
    uploadHeader: 'Upload a header image to Workspace Files', uploadHint: 'Choose a PNG or JPEG up to 2 MiB. The upload is kept in Workspace Files.',
    uploadWaiting: 'Uploading to Workspace Files…', uploaded: 'Image uploaded to Files. Choose its version to configure the draft header.',
    uploadInvalid: 'Choose a valid PNG or JPEG up to 2 MiB and 4,096 pixels per side.',
    uploadFailed: 'The upload could not be confirmed. Check Workspace Files before uploading again.',
    files: 'Workspace image', file: 'Choose an image', versions: 'File version', version: 'Choose a version', untitled: 'Image', versionNumber: 'Version',
    more: 'Load more files', retry: 'Reload files', waiting: 'Loading…', remove: 'Clear image',
    empty: 'No images found on this page.', noVersions: 'No compatible image versions were found.',
    crop: 'Crop edges (%)', cropError: 'Enter whole percentages that leave some of the image visible.',
    placement: 'Placement', alt: 'Alternative text', decorative: 'Decorative image', altRequired: 'Describe the image for assistive technology.',
    edges: { top: 'Top', right: 'Right', bottom: 'Bottom', left: 'Left' },
    placements: { start: 'Start', center: 'Center', end: 'End' },
    unavailable: 'The image could not be loaded for review.', preview: 'Selected image preview',
  },
  ja: {
    title: 'ファイルから画像を確認', only: '画像はこのプレビューにのみ表示されます。',
    chooseHeader: 'ファイルからヘッダー画像を選択', applyHeader: '下書きでこの画像を使用',
    uploadHeader: 'ヘッダー画像をワークスペースのファイルにアップロード',
    uploadHint: '2 MiB までの PNG または JPEG を選択してください。画像はワークスペースのファイルに保存されます。',
    uploadWaiting: 'ワークスペースのファイルにアップロード中…',
    uploaded: 'ファイルにアップロードしました。下書きのヘッダーに使う版を選んでください。',
    uploadInvalid: '2 MiB かつ縦横 4,096 ピクセルまでの有効な PNG または JPEG を選択してください。',
    uploadFailed: 'アップロードを確認できませんでした。再試行する前にワークスペースのファイルを確認してください。',
    files: 'ワークスペースの画像', file: '画像を選択', versions: 'ファイルの版', version: '版を選択', untitled: '画像', versionNumber: '版',
    more: 'さらに読み込む', retry: 'ファイルを再読み込み', waiting: '読み込み中…', remove: '画像を消去',
    empty: 'このページに画像はありません。', noVersions: '使用できる画像の版が見つかりませんでした。',
    crop: '切り抜く余白 (%)', cropError: '画像の一部が残るように整数の割合を入力してください。',
    placement: '配置', alt: '代替テキスト', decorative: '装飾画像', altRequired: '支援技術向けに画像の内容を説明してください。',
    edges: { top: '上', right: '右', bottom: '下', left: '左' },
    placements: { start: '開始側', center: '中央', end: '終了側' },
    unavailable: '確認用の画像を読み込めませんでした。', preview: '選択した画像のプレビュー',
  },
} as const;

@Component({
  selector: 'app-aq-design-image-picker',
  template: `
    <details class="aq-panel" [attr.lang]="i18n.localeTag()" #picker (toggle)="toggle(picker.open)">
      <summary>{{ canSaveHeader() ? labels().chooseHeader : labels().title }}</summary>
      @if (!canSaveHeader()) { <p>{{ labels().only }}</p> }
      @if (canSaveHeader() && uploadWorkspaceId()) {
        <label>{{ labels().uploadHeader }}
          <input type="file" accept="image/png,image/jpeg" [disabled]="pending()" (change)="chooseUpload($event)">
        </label>
        <p>{{ labels().uploadHint }}</p>
      }
      @if (uploadStatus(); as state) { <p role="status">{{ labels()[state] }}</p> }
      @if (pending() && uploadStatus() !== 'uploadWaiting') { <p role="status">{{ labels().waiting }}</p> }
      @if (unavailable()) { <p role="status">{{ labels().unavailable }}</p> }
      @if (page()) {
        @if (files().length) {
          <label>{{ labels().files }}
            <select #file [value]="selectedFile()" [disabled]="uploadStatus() === 'uploadWaiting'" (change)="selectFile(file.value)">
              <option value="">{{ labels().file }}</option>
              @for (item of files(); track item.fileObjectId; let index = $index) {
                <option [value]="item.fileObjectId">{{ fileLabel(item, index) }}</option>
              }
            </select>
          </label>
        } @else {
          <p>{{ labels().empty }}</p>
        }
        @if (hasMore()) {
          <button type="button" [disabled]="pending()" (click)="loadFiles(page() + 1)">{{ labels().more }}</button>
        }
      } @else if (unavailable()) {
        <button type="button" [disabled]="pending()" (click)="loadFiles(1)">{{ labels().retry }}</button>
      }
      @if (versions(); as choices) {
        @if (choices.length) {
          <label>{{ labels().versions }}
            <select #version [value]="selectedVersion()" [disabled]="uploadStatus() === 'uploadWaiting'" (change)="selectVersion(version.value)">
              <option value="">{{ labels().version }}</option>
              @for (item of choices; track item.versionId) {
                <option [value]="item.versionId">{{ versionLabel(item) }}</option>
              }
            </select>
          </label>
        } @else {
          <p>{{ labels().noVersions }}</p>
        }
      }
      @if (image(); as src) {
        <fieldset>
          <legend>{{ labels().crop }}</legend>
          @for (edge of cropEdges; track edge) {
            <label>{{ labels().edges[edge] }}
              <input type="number" min="0" max="99" step="1" [value]="crop()[edge]" #amount
                [attr.aria-invalid]="invalidCropEdges()[edge] || null"
                [attr.aria-describedby]="invalidCropEdges()[edge] ? cropErrorId() : null"
                (input)="setCrop(edge, amount.valueAsNumber)">
            </label>
          }
          <span role="status" [id]="cropErrorId()">{{ cropClip() === null ? labels().cropError : '' }}</span>
        </fieldset>
        <label>{{ labels().placement }}
          <select [value]="placement()" #position (change)="setPlacement(position.value)">
            @for (option of placements; track option) {
              <option [value]="option" [selected]="placement() === option">{{ labels().placements[option] }}</option>
            }
          </select>
        </label>
        <label><input type="checkbox" [checked]="decorative()" #decoration
          (change)="decorative.set(decoration.checked)"> {{ labels().decorative }}</label>
        @if (!decorative()) {
          <label>{{ labels().alt }}
            <input type="text" maxlength="500" required [value]="alternativeText()" #description
              [attr.aria-describedby]="alternativeText().trim() ? null : altHintId()"
              (input)="alternativeText.set(description.value)">
          </label>
          @if (!alternativeText().trim()) { <p [id]="altHintId()">{{ labels().altRequired }}</p> }
        }
        @if (cropClip(); as clip) {
          <div style="display:flex" [style.justify-content]="placement()">
            <img [src]="src" [alt]="decorative() ? '' : (alternativeText().trim() || labels().preview)"
              [style.clip-path]="clip" style="display:block;max-width:100%;max-height:12rem" (error)="imageFailed()">
          </div>
        }
        @if (canSaveHeader()) {
          <button type="button" [disabled]="uploadStatus() === 'uploadWaiting' || !imageHash() || !cropClip() || (!decorative() && !alternativeText().trim())"
            (click)="applyHeader()">{{ labels().applyHeader }}</button>
        }
        <button type="button" [disabled]="uploadStatus() === 'uploadWaiting'" (click)="selectVersion('')">{{ labels().remove }}</button>
      }
    </details>
  `,
})
export class AqDesignImagePicker {
  readonly projectId = input<string>();
  readonly targetId = input<string>();
  readonly workspaceId = input<string>();
  readonly formId = input<string>();
  readonly allowTargetSelection = input(false);
  readonly headerSelected = output<AqDraftHeader>();
  protected readonly i18n = inject(I18nService);
  private readonly http = inject(HttpClient);
  private readonly destroy = inject(DestroyRef);
  private readonly normalizeImage = inject(AQ_DESIGN_IMAGE_NORMALIZER);
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  protected readonly canSaveHeader = computed(() => !!this.formId() || (this.allowTargetSelection() && !!this.targetId()));
  private readonly projectWorkspaceId = signal<string | undefined>(undefined);
  protected readonly uploadWorkspaceId = computed(() => this.formId() ? this.workspaceId() : this.projectWorkspaceId());
  protected readonly files = signal<ImageFile[]>([]);
  protected readonly page = signal(0);
  protected readonly hasMore = signal(false);
  protected readonly pending = signal(false);
  protected readonly unavailable = signal(false);
  protected readonly uploadStatus = signal<'uploadWaiting' | 'uploaded' | 'uploadInvalid' | 'uploadFailed' | undefined>(undefined);
  protected readonly selectedFile = signal('');
  protected readonly versions = signal<ImageVersion[] | null>(null);
  protected readonly selectedVersion = signal('');
  protected readonly image = signal('');
  protected readonly imageHash = signal('');
  protected readonly cropEdges = cropEdges;
  protected readonly placements = placements;
  protected readonly crop = signal(emptyCrop);
  protected readonly placement = signal<Placement>('center');
  protected readonly decorative = signal(false);
  protected readonly alternativeText = signal('');
  protected readonly cropErrorId = computed(() => 'aq-image-crop-error-' + (this.formId() ?? this.targetId()));
  protected readonly altHintId = computed(() => 'aq-image-alt-hint-' + (this.formId() ?? this.targetId()));
  protected readonly invalidCropEdges = computed(() => {
    const { top, right, bottom, left } = this.crop();
    const outOfRange = (value: number) => !Number.isInteger(value) || value < 0 || value > 99;
    const invalidVerticalCrop = top + bottom >= 100;
    const invalidHorizontalCrop = left + right >= 100;
    return {
      top: outOfRange(top) || invalidVerticalCrop,
      right: outOfRange(right) || invalidHorizontalCrop,
      bottom: outOfRange(bottom) || invalidVerticalCrop,
      left: outOfRange(left) || invalidHorizontalCrop,
    };
  });
  protected readonly cropClip = computed(() => {
    const crop = this.crop();
    return cropEdges.every(edge => !this.invalidCropEdges()[edge])
      ? `inset(${crop.top}% ${crop.right}% ${crop.bottom}% ${crop.left}%)` : null;
  });
  private readonly picker = viewChild<ElementRef<HTMLDetailsElement>>('picker');
  private generation = 0;
  private request?: { unsubscribe(): void };

  constructor() {
    this.destroy.onDestroy(() => this.cancel());
    effect(() => {
      this.targetId();
      this.projectId();
      this.formId();
      this.workspaceId();
      this.allowTargetSelection();
      untracked(() => {
        this.toggle(false);
        if (this.picker()?.nativeElement.open) this.toggle(true);
      });
    });
  }

  protected setCrop(edge: CropEdge, amount: number): void {
    this.crop.update(crop => ({ ...crop, [edge]: amount }));
  }

  protected setPlacement(value: string): void {
    const placement = placements.find(option => option === value);
    if (placement) this.placement.set(placement);
  }

  protected imageFailed(): void {
    this.fail(this.generation);
  }

  private clearImage(): void {
    this.image.set('');
    this.imageHash.set('');
    this.crop.set(emptyCrop);
    this.placement.set('center');
    this.decorative.set(false);
    this.alternativeText.set('');
  }

  protected fileLabel(file: ImageFile, index: number): string {
    if (this.visibleName(file.originalFileName)) return file.originalFileName;
    return [this.labels().untitled + ' ' + (index + 1), ...this.choiceMetadata(file.createdAt, file.sizeBytes)].join(' · ');
  }

  protected versionLabel(version: ImageVersion): string {
    const number = this.labels().versionNumber + ' ' + version.versionNumber;
    return this.visibleName(version.fileName)
      ? version.fileName + ' · ' + number
      : [number, ...this.choiceMetadata(version.createdAt, version.sizeBytes)].join(' · ');
  }

  private visibleName(name: string): boolean {
    return !!name?.trim() && !name.includes('[redacted:');
  }

  private choiceMetadata(createdAt: string, sizeBytes: number): string[] {
    const date = new Date(createdAt);
    const locale = this.i18n.localeTag();
    const metadata: string[] = [];
    if (Number.isFinite(date.getTime())) metadata.push(new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(date));
    if (Number.isFinite(sizeBytes) && sizeBytes >= 0) {
      metadata.push(new Intl.NumberFormat(locale, { style: 'unit', unit: 'byte' }).format(sizeBytes));
    }
    return metadata;
  }

  protected toggle(open: boolean): void {
    if (open) {
      if (!this.page() && !this.pending()) this.loadFiles(1);
    } else {
      this.cancel();
      this.page.set(0);
      this.files.set([]);
      this.hasMore.set(false);
      this.selectedFile.set('');
      this.versions.set(null);
      this.selectedVersion.set('');
      this.clearImage();
      this.unavailable.set(false);
      this.uploadStatus.set(undefined);
      this.projectWorkspaceId.set(undefined);
    }
  }

  protected loadFiles(page: number): void {
    if (this.pending()) return;
    const workspace = this.workspaceId();
    const projectId = this.projectId();
    if ((!this.formId() || !workspace) && !projectId) return;
    const generation = this.start();
    const workspaceScope = this.formId() && workspace ? of(workspace)
      : this.http.get<{ id: string; workspaceId: string }>('/api/projects/' + aqSegment(projectId!)).pipe(map(project => {
        if (project.id !== projectId || !project.workspaceId) throw new Error('Project scope unavailable');
        return project.workspaceId;
      }));
    this.request = workspaceScope.pipe(switchMap(workspaceId => {
        return this.http.get<FilePage>('/api/files', {
          params: { workspaceId, page, pageSize: 20 },
        }).pipe(map(response => ({
          ...response, workspaceId, items: response.items.filter(item => item.workspaceId === workspaceId),
        })));
      }), takeUntilDestroyed(this.destroy)).subscribe({
        next: response => {
          if (this.generation !== generation) return;
          if (!this.formId()) this.projectWorkspaceId.set(response.workspaceId);
          const known = new Map(this.files().map(item => [item.fileObjectId, item]));
          for (const item of response.items) {
            if (item.fileObjectId && imageTypes.includes(item.contentType)) known.set(item.fileObjectId, item);
          }
          this.files.set([...known.values()]);
          this.page.set(response.page);
          this.hasMore.set(response.page * response.pageSize < response.totalCount);
          this.pending.set(false);
        },
        error: () => this.fail(generation),
      });
  }

  protected selectFile(fileId: string): void {
    if (this.uploadStatus() === 'uploadWaiting') return;
    const file = this.files().find(item => item.fileObjectId === fileId);
    const generation = this.start();
    this.selectedFile.set(file?.fileObjectId ?? '');
    this.versions.set(null);
    this.selectedVersion.set('');
    this.clearImage();
    if (!file) {
      this.pending.set(false);
      return;
    }
    this.request = this.http.get<FileActivity>('/api/files/' + aqSegment(file.fileObjectId) + '/activity')
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: activity => {
          if (this.generation !== generation) return;
          if (activity.fileObjectId !== file.fileObjectId) {
            this.fail(generation);
            return;
          }
          this.versions.set(activity.items.flatMap(({ version }) => version?.versionId && version.sizeBytes > 0 &&
            version.sizeBytes <= maxImageBytes && imageTypes.includes(version.contentType) ? [version] : []));
          this.pending.set(false);
        },
        error: () => this.fail(generation),
      });
  }

  protected selectVersion(versionId: string): void {
    if (this.uploadStatus() === 'uploadWaiting') return;
    const fileId = this.selectedFile();
    const version = this.versions()?.find(item => item.versionId === versionId);
    const generation = this.start();
    this.clearImage();
    this.selectedVersion.set(version?.versionId ?? '');
    const formId = this.formId();
    const ownerId = formId ?? this.targetId();
    if (!fileId || !version || !ownerId) {
      this.pending.set(false);
      return;
    }
    const path = aqDesignImageCandidatePath(formId ? 'forms' : 'survey-targets', ownerId, fileId, version.versionId);
    this.request = this.http.get(path, { responseType: 'blob' }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: blob => {
        if (this.generation !== generation) return;
        if (blob.type !== version.contentType || blob.size !== version.sizeBytes) {
          this.fail(generation);
          return;
        }
        void this.normalize(generation, blob, version.fileName);
      },
      error: () => this.fail(generation),
    });
  }

  private async normalize(generation: number, blob: Blob, name: string): Promise<void> {
    try {
      const header = await blob.arrayBuffer();
      if (this.generation !== generation) return;
      if (!boundedAqDesignImageHeader(header, blob.type)) {
        this.fail(generation);
        return;
      }
      const image = await this.normalizeImage(new File([blob], name, { type: blob.type }));
      const contentSha256 = this.canSaveHeader() ? await aqDesignImageHash(header) : '';
      if (this.generation !== generation) return;
      this.image.set(image);
      this.imageHash.set(contentSha256);
      this.pending.set(false);
    } catch {
      this.fail(generation);
    }
  }

  protected applyHeader(): void {
    const contentSha256 = this.imageHash();
    const id = this.selectedFile();
    const versionId = this.selectedVersion();
    const isDecorative = this.decorative();
    const alternativeText = isDecorative ? '' : this.alternativeText().trim();
    if (!this.canSaveHeader() || !contentSha256 || !id || !versionId || !this.cropClip() || (!isDecorative && !alternativeText)) return;
    const { left, right, top, bottom } = this.crop();
    this.headerSelected.emit({
      contentSha256,
      selection: { fileObjectId: id, versionId, isDecorative, alternativeText, placement: this.placement(),
        crop: { left: left / 100, top: top / 100, width: (100 - left - right) / 100, height: (100 - top - bottom) / 100 } },
    });
    const picker = this.picker()?.nativeElement;
    if (picker) {
      picker.open = false;
      picker.querySelector('summary')?.focus();
    }
  }

  protected chooseUpload(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    const workspaceId = this.uploadWorkspaceId();
    if (!file || !workspaceId || !this.canSaveHeader() || this.pending()) return;
    if (!imageTypes.includes(file.type) || !file.size || file.size > maxImageBytes) {
      this.uploadStatus.set('uploadInvalid');
      return;
    }
    const generation = this.start();
    this.uploadStatus.set('uploadWaiting');
    void this.uploadHeader(file, workspaceId, generation);
  }

  private async uploadHeader(file: File, workspaceId: string, generation: number): Promise<void> {
    try {
      const bytes = await file.arrayBuffer();
      if (this.generation !== generation) return;
      if (!boundedAqDesignImageHeader(bytes, file.type)) {
        this.uploadStatus.set('uploadInvalid');
        this.pending.set(false);
        return;
      }
      const body = new FormData();
      body.append('OwnerType', 'Workspace');
      body.append('OwnerId', workspaceId);
      body.append('File', file);
      this.request = this.http.post<ImageUploadReceipt>('/api/files', body, { withCredentials: true })
        .pipe(takeUntilDestroyed(this.destroy)).subscribe({
          next: receipt => {
            if (this.generation !== generation) return;
            if (!receipt.fileObjectId || receipt.ownerId !== workspaceId || receipt.contentType !== file.type ||
                receipt.fileSize !== file.size) {
              this.failUpload(generation);
              return;
            }
            const uploaded: ImageFile = {
              workspaceId, fileObjectId: receipt.fileObjectId, originalFileName: receipt.originalFileName,
              contentType: receipt.contentType, sizeBytes: receipt.fileSize, createdAt: receipt.createdAt,
            };
            this.files.update(files => [uploaded, ...files.filter(item => item.fileObjectId !== uploaded.fileObjectId)]);
            this.uploadStatus.set('uploaded');
            this.selectFile(uploaded.fileObjectId);
          },
          error: () => this.failUpload(generation),
        });
    } catch {
      this.failUpload(generation);
    }
  }

  private failUpload(generation: number): void {
    if (this.generation !== generation) return;
    this.pending.set(false);
    this.uploadStatus.set('uploadFailed');
  }

  private start(): number {
    this.cancel();
    this.pending.set(true);
    this.unavailable.set(false);
    return this.generation;
  }

  private cancel(): void {
    ++this.generation;
    this.request?.unsubscribe();
    this.request = undefined;
    this.pending.set(false);
  }

  private fail(generation: number): void {
    if (this.generation !== generation) return;
    this.clearImage();
    this.pending.set(false);
    this.unavailable.set(true);
  }
}
