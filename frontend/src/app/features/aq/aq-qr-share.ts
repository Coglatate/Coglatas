import { map } from 'rxjs';
import { Component, InjectionToken, computed, effect, inject, input, signal } from '@angular/core';
import { I18nService } from '../../core/i18n/i18n.service';
import { AqApi, aqSegment } from './aq-api';
import { AqProjectLinkShare } from './aq-project-link-share';
import { aqQrShareCopy } from './aq-qr-share-copy';
import { aqCreatePoster, aqPngBlob, aqReadLogo } from './aq-qr-poster';

export const AQ_QR_ARTIFACTS = new InjectionToken<{
  readLogo: typeof aqReadLogo;
  createPoster: typeof aqCreatePoster;
}>('AQ QR local artifacts', {
  providedIn: 'root',
  factory: () => ({ readLogo: aqReadLogo, createPoster: aqCreatePoster }),
});

export interface AqQrShareData {
  title: string;
  surveyUrl: string;
  pngBase64: string;
  codeGenerationRef?: string;
}

export function validAqQrShare(value: AqQrShareData, program = false): boolean {
  if (typeof value?.title !== 'string' || typeof value.surveyUrl !== 'string' ||
      typeof value.pngBase64 !== 'string' || value.pngBase64.length > 512 * 1024 || value.pngBase64.length % 4 !== 0 ||
      !value.pngBase64.startsWith('iVBORw0KGgo') || !/^[A-Za-z0-9+/]+={0,2}$/u.test(value.pngBase64)) return false;
  try {
    const url = new URL(value.surveyUrl);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    return (url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) &&
      !url.username && !url.password && !url.search && !url.hash &&
      (program ? /^\/app\/aq\/events\/[0-9a-f]{64}$/u : /^\/app\/aq\/surveys\/[0-9a-f]{64}$/u).test(url.pathname);
  } catch {
    return false;
  }
}

@Component({
  selector: 'app-aq-qr-share',
  imports: [AqProjectLinkShare],
  host: { '[attr.lang]': 'i18n.localeTag()' },
  templateUrl: './aq-qr-share.html',
  styleUrl: './aq-qr-share.css',
})
export class AqQrShare {
  readonly campaignId = input('');
  readonly targetId = input('');
  readonly eventId = input('');
  readonly workspaceSurveyId = input('');
  readonly programRevision = input(0);
  readonly projectId = input('');
  readonly suspended = input(false);
  protected readonly i18n = inject(I18nService);
  protected get copy() { return aqQrShareCopy[this.i18n.locale()]; }
  private readonly api = inject(AqApi);
  private readonly artifacts = inject(AQ_QR_ARTIFACTS);
  private readonly refreshVersion = signal(0);
  protected readonly share = signal<AqQrShareData | null>(null);
  protected readonly qrSrc = computed(() => this.share() ? 'data:image/png;base64,' + this.share()!.pngBase64 : '');
  protected readonly loading = signal(false);
  protected readonly unavailable = signal(false);
  protected readonly notice = signal<keyof typeof aqQrShareCopy.en | null>(null);
  protected readonly error = signal<keyof typeof aqQrShareCopy.en | null>(null);
  protected readonly logo = signal('');
  protected readonly logoLoading = signal(false);
  protected readonly printing = signal(false);
  protected readonly projectShareOpen = signal(false);
  protected readonly refreshProjectShareUrl = () => {
    const event = this.eventId();
    const campaign = this.campaignId();
    const target = this.targetId();
    const revision = this.programRevision();
    const generation = this.generation;
    const workspaceSurvey = this.workspaceSurveyId();
    return this.readSnapshot(event, campaign, target, workspaceSurvey).pipe(map(value => {
      if (this.suspended() || this.generation !== generation ||
          this.eventId() !== event || this.campaignId() !== campaign || this.targetId() !== target ||
          this.workspaceSurveyId() !== workspaceSurvey ||
          this.programRevision() !== revision || !validAqQrShare(value, !!event)) {
        throw new Error('The public link is unavailable');
      }
      return value.surveyUrl;
    }));
  };
  protected readonly sharing = signal(false);
  private generation = 0;
  private logoGeneration = 0;
  private lastCampaign = '';
  private lastTarget = '';
  private lastEvent = '';
  private lastWorkspaceSurvey = '';
  private projection: { dialog: HTMLDialogElement; surface: HTMLElement } | null = null;

  constructor() {
    effect(onCleanup => {
      const campaign = this.campaignId();
      const target = this.targetId();
      const event = this.eventId();
      const workspaceSurvey = this.workspaceSurveyId();
      this.programRevision();
      this.refreshVersion();
      const suspended = this.suspended();
      const changed = this.lastCampaign !== campaign || this.lastTarget !== target || this.lastEvent !== event ||
        this.lastWorkspaceSurvey !== workspaceSurvey;
      this.lastCampaign = campaign;
      this.lastTarget = target;
      this.lastEvent = event;
      this.lastWorkspaceSurvey = workspaceSurvey;
      const generation = ++this.generation;
      this.share.set(null);
      this.projectShareOpen.set(false);
      if (changed) this.logo.set('');
      ++this.logoGeneration;
      this.logoLoading.set(false);
      this.printing.set(false);
      this.sharing.set(false);
      this.notice.set(null);
      this.error.set(null);
      this.unavailable.set(false);
      const canRead = !suspended && (!!event || !!workspaceSurvey || (!!campaign && !!target));
      this.loading.set(canRead);
      if (!canRead) return;
      const subscription = this.readSnapshot(event, campaign, target, workspaceSurvey).subscribe({
        next: value => {
          if (generation !== this.generation) return;
          this.loading.set(false);
          if (validAqQrShare(value, !!event)) this.share.set(value);
          else this.unavailable.set(true);
        },
        error: () => {
          if (generation !== this.generation) return;
          this.loading.set(false);
          this.unavailable.set(true);
        },
      });
      onCleanup(() => {
        ++this.generation;
        ++this.logoGeneration;
        subscription.unsubscribe();
        if (this.projection) this.closeProjection(this.projection.dialog);
      });
    });
  }

  private readSnapshot(event: string, campaign: string, target: string, workspaceSurvey: string) {
    if (workspaceSurvey)
      return this.api.read<AqQrShareData>('forms/' + aqSegment(workspaceSurvey) + '/workspace-publication/qr-share');
    return event
      ? this.api.read<{ title: string; programUrl: string; pngBase64: string }>(
        'events/' + aqSegment(event) + '/program-code/qr-share').pipe(
        map(value => ({ title: value.title, surveyUrl: value.programUrl, pngBase64: value.pngBase64 })),
      )
      : this.api.read<AqQrShareData>('survey-campaigns/' + aqSegment(campaign) + '/qr-share', { targetId: target });
  }

  protected refresh(): void {
    if (!this.suspended()) this.refreshVersion.update(version => version + 1);
  }

  protected async copyUrl(): Promise<void> {
    const share = this.share();
    if (!share || this.suspended()) return;
    const generation = this.generation;
    const event = this.eventId();
    const campaign = this.campaignId();
    const target = this.targetId();
    const workspaceSurvey = this.workspaceSurveyId();
    this.clearMessages();
    try {
      await navigator.clipboard.writeText(share.surveyUrl);
    } catch {
      if (generation === this.generation) this.error.set('copyUrlFailed');
      return;
    }
    if (generation !== this.generation || this.suspended() || event !== this.eventId() ||
        campaign !== this.campaignId() || target !== this.targetId() || workspaceSurvey !== this.workspaceSurveyId()) return;

    this.notice.set(event ? 'programCopied' : 'targetCopied');
    if (!event && !workspaceSurvey && share.codeGenerationRef) {
      const path = 'survey-campaigns/' + aqSegment(campaign) + '/targets/' + aqSegment(target) + '/link-copy';
      this.api.command<boolean>('POST', path, { codeGenerationRef: share.codeGenerationRef }).subscribe({
        error: () => {
          if (generation === this.generation && !this.suspended())
            this.notice.set('targetCopiedWithoutHistory');
        },
      });
    }
  }

  protected async shareUrl(urlField: HTMLInputElement): Promise<void> {
    const share = this.share();
    if (!share || this.suspended() || this.sharing()) return;
    const generation = this.generation;
    this.clearMessages();
    this.sharing.set(true);
    try {
      if (typeof navigator.share !== 'function') {
        this.showManualShare(urlField);
        return;
      }

      await navigator.share({ url: share.surveyUrl });
      if (generation === this.generation && !this.suspended()) {
        this.notice.set('deviceShareHandedOff');
      }
    } catch (error) {
      if (generation !== this.generation || this.suspended()) return;
      if (error instanceof DOMException && error.name === 'AbortError') {
        this.notice.set('deviceShareCanceled');
        this.selectShareUrl(urlField);
      } else {
        this.showManualShare(urlField);
      }
    } finally {
      if (generation === this.generation) this.sharing.set(false);
    }
  }

  private showManualShare(urlField: HTMLInputElement): void {
    this.error.set('deviceShareUnavailable');
    this.selectShareUrl(urlField);
  }

  private selectShareUrl(urlField: HTMLInputElement): void {
    urlField.focus();
    urlField.select();
  }

  protected async copyQr(): Promise<void> {
    const share = this.share();
    if (!share || this.suspended()) return;
    const generation = this.generation;
    this.clearMessages();
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': aqPngBlob(share.pngBase64) })]);
      if (generation === this.generation) this.notice.set('qrCopied');
    } catch {
      if (generation === this.generation) this.error.set('qrCopyFailed');
    }
  }

  protected downloadQr(): void {
    const share = this.share();
    if (!share || this.suspended()) return;
    this.clearMessages();
    try {
      this.download(aqPngBlob(share.pngBase64), this.eventId() ? 'program-qr.png' : 'survey-qr.png');
    } catch {
      this.error.set('qrDownloadFailed');
    }
  }

  protected showProjection(dialog: HTMLDialogElement, surface: HTMLElement): void {
    if (!this.share() || this.suspended() || dialog.open) return;
    try {
      dialog.showModal();
      this.projection = { dialog, surface };
    } catch {
      this.error.set('projectionFailed');
      return;
    }
    // Browsers reject fullscreen on dialog elements. Keep the modal as a fallback.
    if (typeof surface.requestFullscreen === 'function') {
      void surface.requestFullscreen().then(() => {
        if ((!dialog.open || this.projection?.surface !== surface) && document.fullscreenElement === surface) {
          void document.exitFullscreen().catch(() => undefined);
        }
      }).catch(() => undefined);
    }
  }

  protected closeProjection(dialog: HTMLDialogElement): void {
    const projection = this.projection;
    if (projection?.dialog !== dialog) return;
    this.projection = null;
    if (document.fullscreenElement === projection.surface) void document.exitFullscreen().catch(() => undefined);
    if (dialog.open) dialog.close();
  }

  protected async selectLogo(event: Event): Promise<void> {
    const control = event.target as HTMLInputElement;
    const file = control.files?.[0];
    control.value = '';
    if (!file || this.suspended()) return;
    const generation = ++this.logoGeneration;
    this.clearMessages();
    this.logo.set('');
    this.logoLoading.set(true);
    try {
      const logo = await this.artifacts.readLogo(file);
      if (generation === this.logoGeneration) this.logo.set(logo);
    } catch {
      if (generation === this.logoGeneration) this.error.set('logoFailed');
    } finally {
      if (generation === this.logoGeneration) this.logoLoading.set(false);
    }
  }

  protected removeLogo(): void {
    ++this.logoGeneration;
    this.logo.set('');
    this.logoLoading.set(false);
    this.clearMessages();
  }

  protected async downloadPoster(): Promise<void> {
    const share = this.share();
    if (!share || this.suspended() || this.printing() || this.logoLoading()) return;
    const generation = this.generation;
    const logoGeneration = this.logoGeneration;
    this.clearMessages();
    this.printing.set(true);
    try {
      const pdf = await this.artifacts.createPoster(share.title, this.qrSrc(), this.logo(), share.surveyUrl);
      if (generation !== this.generation || logoGeneration !== this.logoGeneration) return;
      this.download(pdf, this.workspaceSurveyId() ? 'survey-qr-poster-a4.pdf' : 'presentation-qr-poster-a4.pdf');
      this.notice.set('posterDownloaded');
    } catch {
      if (generation === this.generation) this.error.set('posterFailed');
    } finally {
      if (generation === this.generation) this.printing.set(false);
    }
  }

  private download(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    try {
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.click();
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }

  private clearMessages(): void {
    this.notice.set(null);
    this.error.set(null);
  }
}
