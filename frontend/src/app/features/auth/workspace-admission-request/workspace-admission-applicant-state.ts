import { signal } from '@angular/core';
import { Subscription } from 'rxjs';
import { createLocalOpaqueId } from '../../../core/security/client-id';
import { AdmissionApplicantProjection } from './workspace-admission-request.component';
import { WorkspaceAdmissionApplicantApi } from './workspace-admission-applicant.api';
import { isWorkspaceAdmissionToken } from './workspace-admission-fragment';

/**
 * Route-local applicant state owner. Construct only after canonical URL
 * consumption and a current authenticated Tenant session. Its owner must
 * dispose it before switching actor/Tenant, even for the same user, and on
 * route departure. It never receives an applicant ID from a client DTO.
 */
export class WorkspaceAdmissionApplicantState {
  readonly contextId = createLocalOpaqueId('admission');
  private readonly projectionState = signal<AdmissionApplicantProjection | null>(null);
  private readonly workingState = signal(false);
  readonly projection = this.projectionState.asReadonly();
  readonly working = this.workingState.asReadonly();

  #token: string | null;
  private workspaceId: string | null = null;
  private request: Subscription | null = null;
  private generation = 0;
  private disposed = false;
  private readonly sessionIsCurrent: () => boolean;

  constructor(private readonly api: WorkspaceAdmissionApplicantApi, token: string | null,
    private readonly actorIsCurrent: () => boolean) {
    this.sessionIsCurrent = api.captureCurrentContext();
    this.#token = isWorkspaceAdmissionToken(token) && this.sessionIsCurrent() ? token : null;
  }

  refresh(): void {
    if (!this.canOperate() || this.workingState()) return;
    this.read();
  }

  submit(intent: { readonly contextId: string; readonly projectionId: string }): void {
    const current = this.projectionState();
    if (!this.canOperate() || this.workingState() || !this.workspaceId || current?.status !== 'eligible' ||
        intent.contextId !== this.contextId || intent.projectionId !== current.projectionId) return;

    const token = this.#token!;
    const workspace = this.workspaceId;
    const generation = ++this.generation;
    this.projectionState.set(null);
    this.workingState.set(true);
    const guard = () => this.isCurrent(generation);
    this.request?.unsubscribe();
    const operation = new Subscription();
    this.request = operation;
    operation.add(this.api.submit(token, workspace, guard).subscribe({
      next: () => {
        if (!guard()) { this.dispose(); return; }
        // A missing receipt is not proof of rollback. Re-read authoritative
        // state once, never repeat the mutation or optimistically grant access.
        this.read();
      },
      error: () => { if (guard()) this.read(); }
    }));
  }

  dispose(): void {
    this.disposed = true;
    ++this.generation;
    this.request?.unsubscribe();
    this.request = null;
    this.#token = null;
    this.workspaceId = null;
    this.projectionState.set(null);
    this.workingState.set(false);
  }

  private canOperate(): boolean {
    if (this.disposed || !this.sessionIsCurrent() || !this.actorIsCurrent()) {
      this.dispose();
      return false;
    }
    if (!this.#token) {
      this.unavailable();
      return false;
    }
    return true;
  }

  private read(): void {
    const token = this.#token!;
    const generation = ++this.generation;
    this.workingState.set(true);
    this.projectionState.set(null);
    const guard = () => this.isCurrent(generation);
    this.request?.unsubscribe();
    const operation = new Subscription();
    this.request = operation;
    operation.add(this.api.readOwn(token, guard).subscribe({
      next: receipt => {
        if (!guard()) { this.dispose(); return; }
        if (!receipt || (this.workspaceId !== null && this.workspaceId !== receipt.workspaceId)) {
          this.unavailable();
          return;
        }
        this.workspaceId = receipt.workspaceId;
        this.projectionState.set({
          contextId: this.contextId,
          projectionId: createLocalOpaqueId('admission-receipt'),
          status: receipt.status,
          workspaceName: receipt.workspaceName
        });
        this.workingState.set(false);
      },
      error: () => { if (guard()) this.unavailable(); }
    }));
  }

  private isCurrent(generation: number): boolean {
    return !this.disposed && this.generation === generation &&
      this.sessionIsCurrent() && this.actorIsCurrent();
  }

  private unavailable(): void {
    this.projectionState.set({
      contextId: this.contextId, projectionId: createLocalOpaqueId('admission-unavailable'), status: 'unavailable'
    });
    this.workingState.set(false);
  }
}
