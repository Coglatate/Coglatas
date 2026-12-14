import { computed, signal } from '@angular/core';
import { Observable, Subscription, forkJoin } from 'rxjs';
import { createLocalOpaqueId } from '../../../core/security/client-id';
import { AdmissionReviewBatch, AdmissionReviewContext, AdmissionReviewPage } from '../workspace-admission-review/workspace-admission-review.component';
import { WorkspaceAdmissionIssuedShare, WorkspaceAdmissionLinkDraft } from '../workspace-admission-share/workspace-admission-share.component';
import {
  AdmissionLinkCursor, AdmissionLinkRow, AdmissionManagerPage, AdmissionRequestCursor,
  WorkspaceAdmissionManagerApi, admissionId
} from './workspace-admission-manager.api';

type ManagerStatus = 'idle' | 'loading' | 'ready' | 'unavailable';
type CommandStatus = 'idle' | 'processing' | 'confirmed' | 'uncertain';

/**
 * Route-local manager state. The host must dispose on actor/Tenant/scope
 * replacement and navigation. Successful server reads unlock presentation,
 * never authorize a mutation. Every mutation is reauthorized by the server.
 */
export class WorkspaceAdmissionManagerState {
  readonly contextId = createLocalOpaqueId('admission-manager');
  private readonly statusState = signal<ManagerStatus>('idle');
  private readonly commandState = signal<CommandStatus>('idle');
  private readonly linksState = signal<AdmissionManagerPage<AdmissionLinkRow, AdmissionLinkCursor> | null>(null);
  private readonly pageState = signal<AdmissionReviewPage | null>(null);
  private readonly nextRequestsState = signal<AdmissionRequestCursor | null>(null);
  private readonly shareState = signal<WorkspaceAdmissionIssuedShare | null>(null);
  private readonly busyState = signal(false);
  private readonly sessionIsCurrent: () => boolean;
  private generation = 0;
  private request: Subscription | null = null;
  private disposed = false;

  readonly status = this.statusState.asReadonly();
  readonly command = this.commandState.asReadonly();
  readonly links = this.linksState.asReadonly();
  readonly page = this.pageState.asReadonly();
  readonly nextRequests = this.nextRequestsState.asReadonly();
  readonly share = this.shareState.asReadonly();
  readonly busy = this.busyState.asReadonly();
  readonly canIssue = computed(() => this.statusState() === 'ready' &&
    (this.linksState() !== null || this.shareState() !== null));
  readonly hasCurrentPage = computed(() => this.statusState() === 'ready' &&
    this.linksState() !== null && this.pageState() !== null);
  readonly context = computed<AdmissionReviewContext>(() => ({
    workspaceId: this.workspaceId, contextId: this.contextId,
    canReview: this.statusState() === 'ready' && this.pageState() !== null
  }));

  constructor(private readonly api: WorkspaceAdmissionManagerApi, readonly workspaceId: string,
    private readonly missingName: () => string, private readonly actorIsCurrent: () => boolean) {
    this.sessionIsCurrent = api.captureCurrentContext();
  }

  refresh(): void {
    if (!this.current() || this.busyState()) return;
    this.commandState.set('idle');
    this.load(null, null);
  }

  nextLinkPage(): void {
    const next = this.linksState()?.nextCursor;
    if (next && this.canOperate()) this.load(next, null);
  }

  nextRequestPage(): void {
    const next = this.nextRequestsState();
    if (next && this.canOperate()) this.load(null, next);
  }

  issue(draft: WorkspaceAdmissionLinkDraft): void {
    if (!this.canOperate() || draft.workspaceId !== this.workspaceId || draft.contextId !== this.contextId) return;
    const generation = this.beginCommand();
    const guard = () => this.isCurrent(generation);
    this.observe(this.api.issue(draft, guard), guard, share => {
      // Keep the committed creation-only response available until dismissed.
      // Subsequent list or mutation actions require an authoritative refresh.
      this.commandState.set(share ? 'confirmed' : 'uncertain');
      this.shareState.set(share);
      this.statusState.set(share ? 'ready' : 'unavailable');
      this.busyState.set(false);
    });
  }

  dismissShare(): void {
    this.shareState.set(null);
    this.refresh();
  }

  review(batch: AdmissionReviewBatch): void {
    const page = this.pageState();
    if (!this.canOperate() || !page || batch.workspaceId !== this.workspaceId ||
        batch.contextId !== this.contextId || batch.pageId !== page.pageId ||
        (batch.decision !== 'approve' && batch.decision !== 'reject') || batch.items.length < 1 ||
        batch.items.length > page.rows.length || new Set(batch.items.map(item => item.requestId)).size !== batch.items.length)
      return;
    if (batch.items.some(item => !page.rows.some(row => row.requestId === item.requestId &&
      row.linkId === item.linkId && row.requestVersion === item.expectedRequestVersion &&
      row.linkVersion === item.expectedLinkVersion && row.status === 'Pending' &&
      row.reviewAllowed && Date.parse(row.reviewUntilUtc) > Date.now()))) return;
    this.mutate(guard => this.api.review(batch, guard));
  }

  revoke(linkId: string, expectedVersionNo: number): void {
    if (!this.canOperate()) return;
    const row = this.linksState()?.items.find(item => item.linkId === linkId &&
      item.versionNo === expectedVersionNo && item.revokedAtUtc === null);
    if (!row) return;
    this.mutate(guard => this.api.revoke(this.workspaceId, row, guard));
  }

  dispose(): void {
    this.disposed = true;
    ++this.generation;
    this.request?.unsubscribe();
    this.request = null;
    this.clearData();
    this.statusState.set('unavailable');
    this.commandState.set('idle');
    this.busyState.set(false);
  }

  private current(): boolean {
    if (this.disposed || !admissionId(this.workspaceId) || !this.sessionIsCurrent() || !this.actorIsCurrent()) {
      this.dispose();
      return false;
    }
    return true;
  }

  private isCurrent(generation: number): boolean {
    return this.generation === generation && this.current();
  }

  private canOperate(): boolean {
    return this.current() && !this.busyState() && this.statusState() === 'ready' &&
      this.linksState() !== null && this.pageState() !== null;
  }

  private clearData(): void {
    this.linksState.set(null);
    this.pageState.set(null);
    this.nextRequestsState.set(null);
    this.shareState.set(null);
  }

  private beginCommand(): number {
    const generation = ++this.generation;
    this.clearData();
    this.commandState.set('processing');
    this.busyState.set(true);
    return generation;
  }

  private mutate(command: (guard: () => boolean) => Observable<boolean>): void {
    const generation = this.beginCommand();
    const guard = () => this.isCurrent(generation);
    this.observe(command(guard), guard, confirmed => {
      this.commandState.set(confirmed ? 'confirmed' : 'uncertain');
      // Never optimistically edit rows or automatically resend a decision.
      this.load(null, null);
    });
  }

  private load(linkAfter: AdmissionLinkCursor | null, requestAfter: AdmissionRequestCursor | null): void {
    const generation = ++this.generation;
    this.clearData();
    this.statusState.set('loading');
    this.busyState.set(true);
    const guard = () => this.isCurrent(generation);
    this.observe(forkJoin({
      links: this.api.listLinks(this.workspaceId, linkAfter, guard),
      requests: this.api.listRequests(this.workspaceId, requestAfter, this.missingName(), guard)
    }), guard, result => {
      this.busyState.set(false);
      if (!result.links || !result.requests) {
        this.statusState.set('unavailable');
        return;
      }
      this.linksState.set(result.links);
      this.pageState.set({ workspaceId: this.workspaceId, contextId: this.contextId,
        pageId: createLocalOpaqueId('admission-page'), rows: result.requests.items });
      this.nextRequestsState.set(result.requests.nextCursor);
      this.statusState.set('ready');
    });
  }

  private observe<T>(source: Observable<T>, guard: () => boolean, next: (value: T) => void): void {
    this.request?.unsubscribe();
    const operation = new Subscription();
    this.request = operation;
    operation.add(source.subscribe({
      next: value => { if (guard()) next(value); },
      error: () => {
        if (!guard()) return;
        this.clearData();
        this.statusState.set('unavailable');
        this.commandState.set('uncertain');
        this.busyState.set(false);
      }
    }));
  }
}
