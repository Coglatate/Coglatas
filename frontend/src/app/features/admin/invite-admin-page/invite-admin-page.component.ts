import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { finalize, Observable } from 'rxjs';

import { FrontendApiError } from '../../../core/api/api-error.model';
import { AppEmptyStateComponent } from '../../../shared/empty-state/app-empty-state/app-empty-state.component';
import { AppInlineLoadingComponent } from '../../../shared/loading/app-inline-loading/app-inline-loading.component';
import { AppPermissionDeniedComponent } from '../../../shared/permission/app-permission-denied/app-permission-denied.component';
import { AppDataGridComponent } from '../../../shared/grid/app-data-grid/app-data-grid.component';
import { AppDataGridColumnDef } from '../../../shared/grid/app-data-grid/app-data-grid.types';
import { CoglatasDateTimePickerComponent } from '../../../shared/ui/coglatas-date-time-picker/coglatas-date-time-picker.component';
import { CoglatasDialogComponent } from '../../../shared/ui/coglatas-dialog/coglatas-dialog.component';

import { InviteRosterImportComponent } from './invite-roster-import.component';
import { MAX_INVITE_ROSTER_RECIPIENTS } from './invite-roster-csv';

type InviteCreateMode = 'single' | 'bulk';
type InvitePageStatus = 'loading' | 'ready' | 'empty' | 'permissionDenied' | 'error';
type WorkspaceRoleName = 'Owner' | 'Admin' | 'Adviser' | 'Member' | 'ReadOnly';
type WorkspaceRoleValue = 0 | 1 | 2 | 3 | 4;

interface WorkspaceRoleOption {
  readonly label: WorkspaceRoleName;
  readonly value: WorkspaceRoleValue;
}

interface WorkspaceDto {
  readonly id?: unknown;
  readonly name?: unknown;
}

interface InviteDto {
  readonly id?: unknown;
  readonly workspaceId?: unknown;
  readonly email?: unknown;
  readonly role?: unknown;
  readonly inviteUrl?: unknown;
  readonly expiresAt?: unknown;
  readonly acceptedAt?: unknown;
  readonly revokedAt?: unknown;
  readonly createdAt?: unknown;
}

interface PagedResponseDto<T> {
  readonly items?: readonly T[];
}

interface WorkspaceOption {
  readonly id: string;
  readonly name: string;
}

interface InviteRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly email: string;
  readonly role: string;
  readonly status: string;
  readonly expiresAt: string;
}

interface CreatedInviteDetails {
  readonly email: string;
  readonly role: string;
  readonly inviteUrl: string;
  readonly expiresAt: string;
}

const INVITE_REQUEST_TIMEOUT_MS = 30_000;

class InviteRequestTimeoutError extends Error {}

function withInviteRequestTimeout<T>(source: Observable<T>): Observable<T> {
  return new Observable<T>((subscriber) => {
    const deadline = setTimeout(() => subscriber.error(new InviteRequestTimeoutError()), INVITE_REQUEST_TIMEOUT_MS);
    subscriber.add(() => clearTimeout(deadline));
    source.subscribe(subscriber);
  });
}

const WORKSPACE_ROLE: Record<WorkspaceRoleName, WorkspaceRoleValue> = {
  Owner: 0,
  Admin: 1,
  Adviser: 2,
  Member: 3,
  ReadOnly: 4
};

@Component({
  changeDetection: ChangeDetectionStrategy.Eager,
  selector: 'app-invite-admin-page',
  standalone: true,
  imports: [FormsModule, InviteRosterImportComponent, CoglatasDateTimePickerComponent, CoglatasDialogComponent, AppDataGridComponent, AppEmptyStateComponent, AppInlineLoadingComponent, AppPermissionDeniedComponent],
  templateUrl: './invite-admin-page.component.html',
  styleUrl: './invite-admin-page.component.scss',
})
export class InviteAdminPageComponent {
  private readonly http = inject(HttpClient);
  private readonly rosterImport = viewChild(InviteRosterImportComponent);

  readonly status = signal<InvitePageStatus>('loading');
  readonly message = signal<string | null>(null);
  readonly workspaces = signal<readonly WorkspaceOption[]>([]);
  readonly invites = signal<readonly InviteRow[]>([]);
  readonly selectedWorkspaceId = signal('');
  readonly email = signal('');
  readonly role = signal<WorkspaceRoleValue>(WORKSPACE_ROLE.Member);
  readonly expiresAt = signal('');
  readonly submitting = signal(false);
  readonly createdNotice = signal<string | null>(null);
  readonly createdInvite = signal<CreatedInviteDetails | null>(null);
  readonly createdBulkInvites = signal<readonly CreatedInviteDetails[]>([]);
  readonly createMode = signal<InviteCreateMode>('single');
  readonly createDialogOpen = signal(false);
  readonly revokeDialogOpen = signal(false);
  readonly revokeTarget = signal<InviteRow | null>(null);
  readonly bulkEmails = signal('');
  readonly revoking = signal(false);
  private readonly loadingWorkspaces = signal(false);
  private readonly loadingInviteList = signal(false);
  readonly operationBusy = computed(() =>
    this.loadingWorkspaces() || this.loadingInviteList() || this.submitting() || this.revoking()
  );
  readonly inviteColumns: readonly AppDataGridColumnDef<InviteRow>[] = [
    { field: 'email', headerName: 'Email', flex: 2 },
    { field: 'role', headerName: 'Role' },
    { field: 'status', headerName: 'Status' },
    { field: 'expiresAt', headerName: 'Expires', flex: 1 },
    { headerName: 'Actions', actions: (row) => [{ id: 'revoke', label: 'Revoke', row, destructive: true, disabled: row.status !== 'Pending', disabledReason: row.status === 'Pending' ? undefined : 'Only pending invites can be revoked.' }] },
  ];

  readonly bulkInviteEmails = computed(() => {
    const seen = new Set<string>();
    return this.bulkEmails()
      .split(/[\n,;]/u)
      .map((email) => email.trim())
      .filter((email) => {
        const key = email.toLowerCase();
        if (!email || seen.has(key)) {
          return false;
        }
        seen.add(key);
        return true;
      });
  });

  private readonly canSubmitForWorkspace = computed(
    () =>
      this.status() === 'ready' &&
      !this.operationBusy() &&
      this.selectedWorkspaceId().length > 0 &&
      Number.isInteger(this.role())
  );

  readonly canSubmit = computed(
    () => this.canSubmitForWorkspace() && this.email().trim().length > 0
  );

  readonly canSubmitBulk = computed(
    () => this.canSubmitForWorkspace() &&
      !this.rosterImport()?.pending() &&
      !this.rosterImport()?.preview() &&
      !this.rosterImport()?.error() &&
      this.bulkInviteEmails().length > 0 &&
      this.bulkInviteEmails().length <= MAX_INVITE_ROSTER_RECIPIENTS
  );

  readonly roleOptions: readonly WorkspaceRoleOption[] = [
    { label: 'Member', value: WORKSPACE_ROLE.Member },
    { label: 'ReadOnly', value: WORKSPACE_ROLE.ReadOnly },
    { label: 'Adviser', value: WORKSPACE_ROLE.Adviser },
    { label: 'Admin', value: WORKSPACE_ROLE.Admin },
    { label: 'Owner', value: WORKSPACE_ROLE.Owner }
  ];

  constructor() {
    this.load();
  }

  load(): void {
    if (this.operationBusy() || this.createDialogOpen() || this.revokeDialogOpen()) {
      return;
    }
    this.loadingWorkspaces.set(true);
    this.clearCreatedInvites();
    this.status.set('loading');
    this.message.set(null);
    this.http.get<readonly WorkspaceDto[]>('/api/workspaces', { withCredentials: true })
      .pipe(withInviteRequestTimeout, finalize(() => this.loadingWorkspaces.set(false)))
      .subscribe({
      next: (response) => {
        const workspaces = response.map(toWorkspaceOption).filter((workspace) => workspace.id.length > 0);
        this.workspaces.set(workspaces);
        this.selectedWorkspaceId.set(workspaces[0]?.id ?? '');
        this.status.set(workspaces.length > 0 ? 'ready' : 'empty');
        this.loadInvites();
      },
      error: (error: unknown) => {
        const denied = isHttpStatus(error, 401) || isHttpStatus(error, 403);
        this.status.set(denied ? 'permissionDenied' : 'error');
        this.message.set(denied ? 'Admin access is required.' : error instanceof InviteRequestTimeoutError ? 'Workspace loading timed out. Refresh to try again.' : 'Workspace API request failed.');
      }
    });
  }

  openCreateDialog(mode: InviteCreateMode): void {
    if (this.status() !== 'ready' || this.operationBusy()) {
      return;
    }
    this.message.set(null);
    this.createMode.set(mode);
    this.createDialogOpen.set(true);
  }

  confirmCreateInvite(): void {
    if (this.createMode() === 'bulk') {
      this.createBulkInvites();
    } else {
      this.createInvite();
    }
  }

  clearCreatedInvites(): void {
    this.createdInvite.set(null);
    this.createdBulkInvites.set([]);
    this.createdNotice.set(null);
  }

  createInvite(): void {
    if (!this.canSubmit()) {
      return;
    }
    const expiresAt = this.validateExpiresAt();
    if (expiresAt === undefined) {
      return;
    }

    this.submitting.set(true);
    this.message.set(null);
    this.clearCreatedInvites();
    const body = {
      workspaceId: this.selectedWorkspaceId(),
      email: this.email().trim(),
      role: this.role(),
      expiresAt
    };

    this.http
      .post<InviteDto>('/api/admin/invites', body, { withCredentials: true })
      .pipe(withInviteRequestTimeout, finalize(() => this.submitting.set(false)))
      .subscribe({
        next: (invite) => {
          if (this.status() !== 'ready') {
            return;
          }
          const created = toCreatedInviteDetails(invite, body.email);
          this.email.set('');
          this.createdInvite.set(created);
          if (created.inviteUrl) {
            this.createdNotice.set(`Invite created for ${created.email}. Copy or send the URL below.`);
          } else {
            this.createdInvite.set(null);
            this.message.set('The creation response did not contain an invite URL. Check the invite list before attempting another creation.');
          }
          this.createDialogOpen.set(false);
          this.loadInvites();
        },
        error: (error: unknown) => this.handleCreateError(error)
      });
  }

  createBulkInvites(): void {
    const emails = this.bulkInviteEmails();
    if (!this.canSubmitBulk()) {
      return;
    }
    const expiresAt = this.validateExpiresAt();
    if (expiresAt === undefined) {
      return;
    }
    this.submitting.set(true);
    this.message.set(null);
    this.clearCreatedInvites();

    const body = {
      workspaceId: this.selectedWorkspaceId(),
      emails,
      role: this.role(),
      expiresAt
    };
    this.http
      .post<readonly InviteDto[]>('/api/admin/invites/bulk', body, { withCredentials: true })
      .pipe(withInviteRequestTimeout, finalize(() => this.submitting.set(false)))
      .subscribe({
        next: (invites) => {
          if (this.status() !== 'ready') {
            return;
          }
          this.bulkEmails.set('');
          this.createdBulkInvites.set(invites.map((invite) => toCreatedInviteDetails(invite, '')));
          this.createdNotice.set(`${invites.length} invites created. Send each URL privately to its intended recipient.`);
          this.createDialogOpen.set(false);
          this.loadInvites();
        },
        error: (error: unknown) => this.handleCreateError(error)
      });
  }

  private handleCreateError(error: unknown): void {
    this.message.set(error instanceof InviteRequestTimeoutError
      ? 'The invite request timed out. Its outcome is unknown. Check the invite list before repeating the operation.'
      : this.formatInviteError(error));
    if (error instanceof InviteRequestTimeoutError) {
      this.createDialogOpen.set(false);
      this.revokeDialogOpen.set(false);
      this.loadInvites();
      return;
    }
    if (isHttpStatus(error, 401) || isHttpStatus(error, 403)) {
      this.clearCreatedInvites();
      this.createDialogOpen.set(false);
      this.status.set('permissionDenied');
    }
  }

  requestRevoke(row: InviteRow): void {
    if (this.status() !== 'ready' || this.operationBusy() || row.status !== 'Pending') {
      return;
    }
    this.revokeTarget.set(row);
    this.revokeDialogOpen.set(true);
  }
  revokeInvite(): void {
    const target = this.revokeTarget();
    if (!target?.id || this.status() !== 'ready' || this.operationBusy()) { return; }
    this.revoking.set(true);
    this.http.post(`/api/admin/invites/${target.id}/revoke`, {}, { withCredentials: true }).pipe(withInviteRequestTimeout, finalize(() => this.revoking.set(false))).subscribe({
      next: () => { this.revokeDialogOpen.set(false); this.revokeTarget.set(null); this.createdNotice.set('Invite revoked.'); this.loadInvites(); },
      error: (error: unknown) => {
        this.handleCreateError(error);
        if (this.status() === 'permissionDenied') {
          this.revokeDialogOpen.set(false);
          this.revokeTarget.set(null);
        }
      },
    });
  }

  handleGridAction(event: { actionId: string; row: InviteRow }): void { if (event.actionId === 'revoke') { this.requestRevoke(event.row); } }

  copyInviteUrl(): void {
    this.copyUrl(this.createdInvite()?.inviteUrl);
  }

  copyBulkInviteUrl(invite: CreatedInviteDetails): void {
    if (this.status() === 'ready' && invite.email && this.createdBulkInvites().includes(invite)) {
      this.copyUrl(invite.inviteUrl);
    }
  }

  private copyUrl(inviteUrl: string | undefined): void {
    if (!inviteUrl || typeof navigator === 'undefined' || !navigator.clipboard) {
      this.message.set('Copy is not available in this browser. Select and copy the invite URL.');
      return;
    }

    void navigator.clipboard.writeText(inviteUrl).then(
      () => this.createdNotice.set('Invite URL copied. Send it manually to the invitee.'),
      () => this.message.set('Copy failed. Select and copy the invite URL.')
    );
  }

  private loadInvites(): void {
    this.loadingInviteList.set(true);
    this.http.get<PagedResponseDto<InviteDto>>('/api/admin/invites', { withCredentials: true })
      .pipe(withInviteRequestTimeout, finalize(() => this.loadingInviteList.set(false)))
      .subscribe({
        next: (response) => this.invites.set((response.items ?? []).map(toInviteRow)),
        error: (error: unknown) => {
          if (isHttpStatus(error, 401) || isHttpStatus(error, 403)) {
            this.clearCreatedInvites();
            this.createDialogOpen.set(false);
            this.revokeDialogOpen.set(false);
            this.revokeTarget.set(null);
            this.status.set('permissionDenied');
            this.message.set('Admin access is required.');
          } else {
            // A failed listing is not a failed creation. Preserve the only
            // authorized creation response rather than forcing a new issue.
            this.message.update((message) => [message, 'Invite list could not be refreshed. Any created links remain available.'].filter(Boolean).join(' '));
          }
        }
      });
  }

  private validateExpiresAt(): string | null | undefined {
    const value = this.expiresAt();
    if (!value) {
      return null;
    }
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) {
      this.message.set('Enter a valid expiration date and time.');
      return undefined;
    }
    return date.toISOString();
  }

  private formatInviteError(error: unknown): string {
    if (isFrontendApiError(error)) {
      const details = error.details
        .map((detail) => (detail.target ? `${detail.target}: ${detail.message}` : detail.message))
        .join('\n');
      return details || error.message || 'Invite failed.';
    }

    const httpError = error as {
      error?: {
        detail?: unknown;
        title?: unknown;
        errors?: Record<string, unknown>;
        error?: unknown;
      };
      status?: number;
      message?: string;
    };

    if (httpError.error?.detail) {
      return String(httpError.error.detail);
    }

    if (httpError.error?.title) {
      return String(httpError.error.title);
    }

    if (httpError.error?.errors) {
      return Object.entries(httpError.error.errors)
        .map(([field, messages]) => `${field}: ${normalizeErrorMessages(messages).join(', ')}`)
        .join('\n');
    }

    if (httpError.error?.error) {
      return String(httpError.error.error);
    }

    return httpError.message ?? 'Invite failed.';
  }
}

function toWorkspaceOption(workspace: WorkspaceDto): WorkspaceOption {
  const id = stringValue(workspace.id);
  return {
    id,
    name: stringValue(workspace.name) || id
  };
}

function toInviteRow(invite: InviteDto): InviteRow {
  const acceptedAt = stringValue(invite.acceptedAt);
  const revokedAt = stringValue(invite.revokedAt);
  return {
    id: stringValue(invite.id),
    workspaceId: stringValue(invite.workspaceId),
    email: stringValue(invite.email),
    role: workspaceRoleLabel(invite.role),
    status: revokedAt ? 'Revoked' : acceptedAt ? 'Accepted' : 'Pending',
    expiresAt: formatDate(invite.expiresAt)
  };
}

function toCreatedInviteDetails(invite: InviteDto, fallbackEmail: string): CreatedInviteDetails {
  return {
    email: stringValue(invite.email) || fallbackEmail,
    role: workspaceRoleLabel(invite.role),
    inviteUrl: stringValue(invite.inviteUrl),
    expiresAt: formatDate(invite.expiresAt)
  };
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function formatDate(value: unknown): string {
  const raw = stringValue(value);
  return raw ? new Date(raw).toLocaleString() : '';
}

function workspaceRoleLabel(value: unknown): string {
  if (typeof value === 'number') {
    return Object.entries(WORKSPACE_ROLE).find(([, roleValue]) => roleValue === value)?.[0] ?? value.toString();
  }

  return stringValue(value);
}

function isFrontendApiError(error: unknown): error is FrontendApiError {
  const candidate = error as Partial<FrontendApiError>;
  return (
    !!candidate &&
    typeof candidate === 'object' &&
    typeof candidate.message === 'string' &&
    Array.isArray(candidate.details) &&
    typeof candidate.httpStatus === 'number'
  );
}

function isHttpStatus(error: unknown, status: number): boolean {
  const candidate = error as { status?: number; httpStatus?: number };
  return candidate?.status === status || candidate?.httpStatus === status;
}

function normalizeErrorMessages(messages: unknown): readonly string[] {
  if (Array.isArray(messages)) {
    return messages.map((message) => String(message));
  }

  return [String(messages)];
}
