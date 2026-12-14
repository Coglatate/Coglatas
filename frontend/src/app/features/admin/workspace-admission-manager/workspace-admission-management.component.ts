import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, Input, OnChanges, OnDestroy, effect, inject, signal } from '@angular/core';
import { AuthSessionFacade } from '../../../core/auth/auth-session.facade';
import { I18nService } from '../../../core/i18n/i18n.service';
import { WorkspaceAdmissionReviewComponent } from '../workspace-admission-review/workspace-admission-review.component';
import { WorkspaceAdmissionShareComponent } from '../workspace-admission-share/workspace-admission-share.component';
import { AdmissionLinkRow, WorkspaceAdmissionManagerApi, admissionId } from './workspace-admission-manager.api';
import { WorkspaceAdmissionManagerState } from './workspace-admission-manager-state';

/**
 * Unrouted parent for the admission management surfaces. The future host
 * supplies a current Workspace and an actor/Tenant generation and must
 * invalidate them before tenant switching or protected-state invalidation.
 * No client role claim grants permission: both server reads must succeed.
 */
@Component({
  selector: 'app-workspace-admission-management',
  standalone: true,
  imports: [WorkspaceAdmissionShareComponent, WorkspaceAdmissionReviewComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './workspace-admission-management.component.html',
  styleUrl: './workspace-admission-management.component.scss'
})
export class WorkspaceAdmissionManagementComponent implements OnChanges, OnDestroy {
  readonly i18n = inject(I18nService);
  private readonly auth = inject(AuthSessionFacade);
  private readonly http = inject(HttpClient);
  @Input() workspaceId = '';
  @Input() actorGeneration = '';
  readonly state = signal<WorkspaceAdmissionManagerState | null>(null);
  readonly confirmation = signal<{ readonly contextId: string; readonly row: AdmissionLinkRow } | null>(null);
  private contextGuard: (() => boolean) | null = null;
  private destroyed = false;

  constructor() {
    effect(() => {
      this.auth.session();
      const current = this.state();
      if (current && !this.contextGuard?.()) this.clear();
    });
  }

  ngOnChanges(): void {
    this.clear();
    if (this.destroyed || !admissionId(this.workspaceId) || !this.actorGeneration.trim() ||
        this.actorGeneration.length > 256) return;

    const workspace = this.workspaceId, generation = this.actorGeneration;
    const sessionCurrent = this.auth.captureCurrentRequestGuard();
    const guard = () => !this.destroyed && sessionCurrent() &&
      this.workspaceId === workspace && this.actorGeneration === generation;
    if (!guard()) return;

    const api = new WorkspaceAdmissionManagerApi(this.http, this.auth, globalThis.location?.origin ?? '');
    const state = new WorkspaceAdmissionManagerState(api, workspace,
      () => this.i18n.translate('admission.manage.unknownApplicant'), guard);
    this.contextGuard = guard;
    this.state.set(state);
    state.refresh();
  }

  refresh(): void {
    const state = this.state();
    if (!state || state.share()) return;
    this.confirmation.set(null);
    state.refresh();
  }

  prepareRevoke(row: AdmissionLinkRow): void {
    const state = this.state();
    if (!state || state.busy() || !state.hasCurrentPage() || row.revokedAtUtc !== null ||
        !state.links()?.items.includes(row)) return;
    this.confirmation.set({ contextId: state.contextId, row });
  }

  confirmRevoke(): void {
    const state = this.state(), confirmation = this.confirmation();
    this.confirmation.set(null);
    if (state && confirmation?.contextId === state.contextId)
      state.revoke(confirmation.row.linkId, confirmation.row.versionNo);
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.clear();
  }

  private clear(): void {
    this.confirmation.set(null);
    this.state()?.dispose();
    this.state.set(null);
    this.contextGuard = null;
  }
}
