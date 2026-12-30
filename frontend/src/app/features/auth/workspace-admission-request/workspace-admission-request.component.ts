import { ChangeDetectionStrategy, Component, EventEmitter, Input, OnChanges, OnDestroy, Output, SimpleChanges, computed, inject, signal } from '@angular/core';

import { I18nService } from '../../../core/i18n/i18n.service';

export type AdmissionApplicantStatus =
  'signInRequired' | 'identityRequired' | 'eligible' | 'pending' | 'approved' | 'rejected' | 'unavailable';

export interface AdmissionApplicantProjection {
  /** Parent-owned, non-secret generation, not the shared link credential. */
  readonly contextId: string;
  readonly projectionId: string;
  readonly status: AdmissionApplicantStatus;
  readonly workspaceName?: string;
}

const validLabel = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= 256;
const statuses: readonly AdmissionApplicantStatus[] =
  ['signInRequired', 'identityRequired', 'eligible', 'pending', 'approved', 'rejected', 'unavailable'];

/**
 * Unrouted applicant presentation. The parent owns fragment removal, verified
 * identity, session binding and the actual no-store command. This component
 * receives no credential and never treats approval as access.
 */
@Component({
  selector: 'app-workspace-admission-request',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './workspace-admission-request.component.html',
  styleUrl: './workspace-admission-request.component.scss'
})
export class WorkspaceAdmissionRequestComponent implements OnChanges, OnDestroy {
  @Input() contextId = '';
  @Input() projection: AdmissionApplicantProjection | null = null;
  @Input() submitting = false;
  @Output() readonly submitRequested = new EventEmitter<{ readonly contextId: string; readonly projectionId: string }>();

  readonly i18n = inject(I18nService);
  readonly current = signal<AdmissionApplicantProjection | null>(null);
  readonly busy = signal(false);
  readonly awaitingResult = signal(false);
  readonly confirmed = signal(false);
  private emittedProjection: Pick<AdmissionApplicantProjection, 'contextId' | 'projectionId'> | null = null;
  readonly canSubmit = computed(() => this.current()?.status === 'eligible' &&
    !this.busy() && !this.awaitingResult() && this.confirmed());

  ngOnChanges(changes: SimpleChanges): void {
    this.busy.set(this.submitting);
    if (changes['contextId'] || this.submitting) this.confirmed.set(false);

    const projection = this.projection;
    if (!validLabel(this.contextId) || !projection || projection.contextId !== this.contextId ||
        !validLabel(projection.projectionId) || !statuses.includes(projection.status) ||
        (projection.status === 'eligible' && !validLabel(projection.workspaceName))) {
      this.current.set(null);
      this.confirmed.set(false);
      return;
    }

    // A new context or authoritative projection is required to display
    // changed facts and to permit another explicit command.
    if (!this.current() || this.current()?.projectionId !== projection.projectionId ||
        this.current()?.contextId !== projection.contextId) {
      this.current.set({
        ...projection,
        // Avoid showing a workspace name in anonymous or unavailable states.
        workspaceName: ['eligible', 'pending', 'approved', 'rejected'].includes(projection.status) &&
          validLabel(projection.workspaceName) ? projection.workspaceName : undefined
      });
      this.confirmed.set(false);
      this.awaitingResult.set(this.emittedProjection?.contextId === projection.contextId &&
        this.emittedProjection?.projectionId === projection.projectionId);
    }
  }

  request(): void {
    const current = this.current();
    if (!current || !this.canSubmit() || current.contextId !== this.contextId ||
        this.projection?.projectionId !== current.projectionId || this.projection?.status !== 'eligible') return;
    this.emittedProjection = { contextId: current.contextId, projectionId: current.projectionId };
    this.awaitingResult.set(true);
    this.confirmed.set(false);
    this.submitRequested.emit({ contextId: current.contextId, projectionId: current.projectionId });
  }

  ngOnDestroy(): void {
    this.current.set(null);
    this.emittedProjection = null;
    this.confirmed.set(false);
  }
}
