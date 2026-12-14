import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output, computed, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

export interface WorkspaceAdmissionLinkDraft {
  readonly workspaceId: string;
  readonly requestLimit: number;
  readonly validForDays: number;
}

export interface WorkspaceAdmissionIssuedShare {
  readonly workspaceId: string;
  readonly expiresAtUtc: string;
  readonly requestLimit: number;
  readonly url: string;
  readonly pngBase64: string;
}

const MAX_REQUESTS = 500;
const MAX_DAYS = 30;
const boundedInteger = (value: unknown, maximum: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= maximum;

/** A presentation check, never proof that an issuance or authorization occurred. */
export function validWorkspaceAdmissionShare(
  share: WorkspaceAdmissionIssuedShare | null,
  workspaceId: string,
  expectedOrigin: string,
  nowMs: number
): share is WorkspaceAdmissionIssuedShare {
  if (!share || !workspaceId || share.workspaceId !== workspaceId ||
      !boundedInteger(share.requestLimit, MAX_REQUESTS) ||
      typeof share.expiresAtUtc !== 'string' || !share.expiresAtUtc.endsWith('Z') ||
      !Number.isFinite(nowMs) || !Number.isFinite(Date.parse(share.expiresAtUtc)) ||
      Date.parse(share.expiresAtUtc) <= nowMs ||
      typeof share.url !== 'string' || share.url.length > 512 ||
      typeof share.pngBase64 !== 'string' || share.pngBase64.length > 512 * 1024 ||
      share.pngBase64.length % 4 !== 0 || !share.pngBase64.startsWith('iVBORw0KGgo') ||
      !/^[A-Za-z0-9+/]+={0,2}$/u.test(share.pngBase64)) {
    return false;
  }

  try {
    const url = new URL(share.url);
    const origin = new URL(expectedOrigin);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    return url.origin === origin.origin &&
      (url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) &&
      !url.username && !url.password && !url.search &&
      url.pathname === '/app/join/workspace' && /^#token=[0-9a-f]{64}$/u.test(url.hash) &&
      url.href === share.url;
  } catch {
    return false;
  }
}

/**
 * Unrouted presentation candidate. The parent must supply a current authorized
 * workspace, permission, and server-issued response. It owns transport,
 * reauthorization, expiry/actor invalidation and response disposal.
 */
@Component({
  selector: 'app-workspace-admission-share',
  standalone: true,
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './workspace-admission-share.component.html',
  styleUrl: './workspace-admission-share.component.scss'
})
export class WorkspaceAdmissionShareComponent {
  readonly workspace = signal('');
  readonly permitted = signal(false);
  readonly busy = signal(false);
  readonly limit = signal<number | null>(100);
  readonly days = signal<number | null>(7);
  readonly share = signal<WorkspaceAdmissionIssuedShare | null>(null);
  readonly message = signal('');
  private generation = 0;

  @Input() set workspaceId(value: string) {
    if (value !== this.workspace()) {
      this.clearShare();
      this.limit.set(100);
      this.days.set(7);
      this.workspace.set(value);
    }
  }

  @Input() set canIssue(value: boolean) {
    this.permitted.set(value);
    if (!value) this.clearShare();
  }

  @Input() set issuing(value: boolean) {
    this.busy.set(value);
    if (value) this.clearShare();
  }

  @Input() set issuedShare(value: WorkspaceAdmissionIssuedShare | null) {
    this.clearShare();
    if (this.permitted() && !this.busy() && this.isCurrent(value)) {
      this.share.set(value);
    }
  }

  @Output() readonly issueRequested = new EventEmitter<WorkspaceAdmissionLinkDraft>();
  @Output() readonly shareDismissed = new EventEmitter<void>();

  readonly canPrepare = computed(() => this.permitted() && !this.busy() && !!this.workspace() &&
    boundedInteger(this.limit(), MAX_REQUESTS) && boundedInteger(this.days(), MAX_DAYS));

  requestIssue(): void {
    if (!this.canPrepare()) return;
    this.clearShare();
    this.issueRequested.emit({
      workspaceId: this.workspace(),
      requestLimit: this.limit()!,
      validForDays: this.days()!
    });
  }

  async copyLink(): Promise<void> {
    const current = this.share();
    if (!this.permitted() || this.busy() || !this.isCurrent(current)) {
      this.clearShare();
      this.message.set('This issued link is no longer available.');
      return;
    }
    const generation = this.generation;
    this.message.set('');
    try {
      await navigator.clipboard.writeText(current.url);
      if (generation === this.generation && this.permitted() && this.isCurrent(current))
        this.message.set('Link copied. It allows a request, not automatic membership.');
    } catch {
      if (generation === this.generation && this.permitted() && this.isCurrent(current))
        this.message.set('Copy unavailable. Select the displayed link to copy it manually.');
    }
  }

  dismiss(): void {
    this.clearShare();
    this.shareDismissed.emit();
  }

  private isCurrent(value: WorkspaceAdmissionIssuedShare | null): value is WorkspaceAdmissionIssuedShare {
    return validWorkspaceAdmissionShare(value, this.workspace(), globalThis.location?.origin ?? '', Date.now());
  }

  private clearShare(): void {
    this.generation++;
    this.share.set(null);
    this.message.set('');
  }
}
