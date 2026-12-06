import { HttpClient } from '@angular/common/http';
import { Component, DestroyRef, InjectionToken, computed, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { map, switchMap } from 'rxjs';
import { I18nService } from '../../core/i18n/i18n.service';
import { aqSegment } from './aq-api';
import { boundedAqDesignImageHeader } from './aq-design-image-header';
import { aqReadLogo } from './aq-qr-poster';

interface ImageFile { fileObjectId: string; workspaceId: string; originalFileName: string; contentType: string; createdAt: string; sizeBytes: number }
interface FilePage { items: ImageFile[]; page: number; pageSize: number; totalCount: number }
interface ImageVersion { versionId: string; versionNumber: number; fileName: string; contentType: string; sizeBytes: number; createdAt: string }
interface FileActivity { fileObjectId: string; items: { version?: ImageVersion }[] }

export const AQ_DESIGN_IMAGE_NORMALIZER = new InjectionToken<typeof aqReadLogo>('AQ design image normalization', {
  providedIn: 'root',
  factory: () => aqReadLogo,
});

const imageTypes = ['image/png', 'image/jpeg'];
const maxImageBytes = 2 * 1024 * 1024;
const copy = {
  en: {
    title: 'Review an image from Files', only: 'The image is shown in this preview only.',
    files: 'Workspace image', file: 'Choose an image', versions: 'File version', version: 'Choose a version', untitled: 'Image', versionNumber: 'Version',
    more: 'Load more files', retry: 'Reload files', waiting: 'Loading…', remove: 'Clear image',
    empty: 'No images found on this page.', noVersions: 'No compatible image versions were found.',
    unavailable: 'The image could not be loaded for review.', preview: 'Selected image preview',
  },
  ja: {
    title: 'ファイルから画像を確認', only: '画像はこのプレビューにのみ表示されます。',
    files: 'ワークスペースの画像', file: '画像を選択', versions: 'ファイルの版', version: '版を選択', untitled: '画像', versionNumber: '版',
    more: 'さらに読み込む', retry: 'ファイルを再読み込み', waiting: '読み込み中…', remove: '画像を消去',
    empty: 'このページに画像はありません。', noVersions: '使用できる画像の版が見つかりませんでした。',
    unavailable: '確認用の画像を読み込めませんでした。', preview: '選択した画像のプレビュー',
  },
} as const;

@Component({
  selector: 'app-aq-design-image-picker',
  template: `
    <details class="aq-panel" [attr.lang]="i18n.localeTag()" #picker (toggle)="toggle(picker.open)">
      <summary>{{ labels().title }}</summary>
      <p>{{ labels().only }}</p>
      @if (pending()) { <p role="status">{{ labels().waiting }}</p> }
      @if (unavailable()) { <p role="status">{{ labels().unavailable }}</p> }
      @if (page()) {
        @if (files().length) {
          <label>{{ labels().files }}
            <select #file [value]="selectedFile()" (change)="selectFile(file.value)">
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
            <select #version [value]="selectedVersion()" (change)="selectVersion(version.value)">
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
        <img [src]="src" [alt]="labels().preview" style="display:block;max-width:100%;max-height:12rem">
        <button type="button" (click)="selectVersion('')">{{ labels().remove }}</button>
      }
    </details>
  `,
})
export class AqDesignImagePicker {
  readonly projectId = input.required<string>();
  readonly targetId = input.required<string>();
  protected readonly i18n = inject(I18nService);
  private readonly http = inject(HttpClient);
  private readonly destroy = inject(DestroyRef);
  private readonly normalizeImage = inject(AQ_DESIGN_IMAGE_NORMALIZER);
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  protected readonly files = signal<ImageFile[]>([]);
  protected readonly page = signal(0);
  protected readonly hasMore = signal(false);
  protected readonly pending = signal(false);
  protected readonly unavailable = signal(false);
  protected readonly selectedFile = signal('');
  protected readonly versions = signal<ImageVersion[] | null>(null);
  protected readonly selectedVersion = signal('');
  protected readonly image = signal('');
  private generation = 0;
  private request?: { unsubscribe(): void };

  constructor() {
    this.destroy.onDestroy(() => this.cancel());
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
      this.image.set('');
      this.unavailable.set(false);
    }
  }

  protected loadFiles(page: number): void {
    if (this.pending()) return;
    const generation = this.start();
    this.request = this.http.get<{ id: string; workspaceId: string }>('/api/projects/' + aqSegment(this.projectId()))
      .pipe(switchMap(project => {
        if (project.id !== this.projectId() || !project.workspaceId) throw new Error('Project scope unavailable');
        return this.http.get<FilePage>('/api/files', {
          params: { workspaceId: project.workspaceId, page, pageSize: 20 },
        }).pipe(map(response => ({
          ...response, items: response.items.filter(item => item.workspaceId === project.workspaceId),
        })));
      }), takeUntilDestroyed(this.destroy)).subscribe({
        next: response => {
          if (this.generation !== generation) return;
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
    const file = this.files().find(item => item.fileObjectId === fileId);
    const generation = this.start();
    this.selectedFile.set(file?.fileObjectId ?? '');
    this.versions.set(null);
    this.selectedVersion.set('');
    this.image.set('');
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
    const fileId = this.selectedFile();
    const version = this.versions()?.find(item => item.versionId === versionId);
    const generation = this.start();
    this.image.set('');
    this.selectedVersion.set(version?.versionId ?? '');
    if (!fileId || !version) {
      this.pending.set(false);
      return;
    }
    const path = '/api/v1/core/survey-targets/' + aqSegment(this.targetId()) + '/design-image-candidates/' +
      aqSegment(fileId) + '/versions/' + aqSegment(version.versionId);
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
      if (this.generation !== generation) return;
      this.image.set(image);
      this.pending.set(false);
    } catch {
      this.fail(generation);
    }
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
    this.image.set('');
    this.pending.set(false);
    this.unavailable.set(true);
  }
}
