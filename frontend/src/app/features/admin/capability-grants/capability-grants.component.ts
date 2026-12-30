import { DatePipe } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toObservable, toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { catchError, finalize, forkJoin, map, of, startWith, switchMap } from 'rxjs';

import { AuthSessionFacade } from '../../../core/auth/auth-session.facade';
import { I18nService } from '../../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../../core/realtime/realtime.facade';
import { WorkspaceSelectionFacade } from '../../../core/workspace/workspace-selection.facade';
import { WorkspacesFacade } from '../../workspaces/workspaces.facade';
import { capabilityGrantTenant } from './capability-grant-authority';

const endpoint = '/api/tenant/capability-grants';
const capabilities = [
  { key: 'survey.questions.edit', scopes: [1] },
  { key: 'survey.manage', scopes: [1] },
  { key: 'presentation.assign', scopes: [1] },
  { key: 'feedback.moderate', scopes: [0, 1] },
  { key: 'feedback.read.managed', scopes: [0, 1] },
  { key: 'feedback.report', scopes: [0, 1] },
  { key: 'feedback.note.private', scopes: [0, 1] },
  { key: 'feedback.feedback.share', scopes: [0, 1] },
  { key: 'feedback.export.aggregate', scopes: [0, 1] },
  { key: 'feedback.export.detail', scopes: [0, 1] },
  { key: 'workspace.create', scopes: [0] },
  { key: 'project.create', scopes: [0, 1] },
  { key: 'project.visibility.manage', scopes: [0, 1] },
  ...['audit.view', 'audit.review', 'audit.approve', 'audit.export', 'audit.sensitive_metadata.view',
    'realtime.outbox.replay'].map(key => ({ key, scopes: [0] })),
];

interface Subject {
  readonly userId: string;
  readonly displayName: string;
  readonly active: boolean;
}

interface GrantSlot {
  readonly subjectUserId: string;
  readonly capabilityKey: string;
  readonly scopeType: 0 | 1;
  readonly scopeId: string;
}

interface GrantRequest extends GrantSlot {
  readonly expiresAt: string | null;
}

interface Grant extends GrantRequest {
  readonly id: string;
  readonly revokedAt: string | null;
}

type Command = { readonly kind: 'grant'; readonly request: GrantRequest } |
  { readonly kind: 'revoke'; readonly grant: Grant };

const labels = {
  en: {
    title: 'Capability grants', back: 'Account', loading: 'Checking current grants…',
    denied: 'Tenant Owner or Admin access is required.',
    failed: 'Current grants could not be loaded.', refresh: 'Reload grants',
    uncertain: 'The change could not be confirmed. Check the current grants before trying again.',
    empty: 'There are no capability grants.', issue: 'Issue or update a grant',
    subject: 'Grantee', capability: 'Capability', scope: 'Scope', tenant: 'Tenant',
    workspace: 'Workspace', expiry: 'Expiry (local time)', forever: 'No expiry',
    active: 'Active', expired: 'Expired', revoked: 'Revoked',
    review: 'Review grant', confirm: 'Confirm grant', confirmRevoke: 'Confirm revocation',
    revoke: 'Revoke grant', cancel: 'Cancel', missing: 'Choose an option',
    invalid: 'Select a supported grantee, capability, scope and future expiry.',
    existing: 'This changes the existing grant, including any expiry or revocation.',
  },
  ja: {
    title: '権限の付与', back: 'アカウント', loading: '現在の権限を確認中…',
    denied: 'テナントの所有者または管理者の権限が必要です。',
    failed: '現在の権限を読み込めませんでした。', refresh: '権限を再読み込み',
    uncertain: '変更結果を確認できませんでした。再試行する前に現在の権限を確認してください。',
    empty: '権限の付与はありません。', issue: '権限の付与・更新',
    subject: '付与先', capability: '権限', scope: '適用範囲', tenant: 'テナント',
    workspace: 'ワークスペース', expiry: '有効期限（現地時刻）', forever: '無期限',
    active: '有効', expired: '期限切れ', revoked: '取り消し済み',
    review: '付与内容を確認', confirm: '権限を付与', confirmRevoke: '取り消しを確定',
    revoke: '権限を取り消す', cancel: 'キャンセル', missing: '選択してください',
    invalid: '付与先、権限、適用範囲と将来の有効期限を確認してください。',
    existing: '既存の権限を更新します。有効期限や取り消し状態も変更されます。',
  },
};

@Component({
  imports: [DatePipe, RouterLink],
  templateUrl: './capability-grants.component.html',
  styleUrl: '../../aq/aq-page.css',
})
export class CapabilityGrantsComponent {
  private readonly auth = inject(AuthSessionFacade);
  private readonly selection = inject(WorkspaceSelectionFacade);
  private readonly realtime = inject(RealtimeFacade);
  private readonly http = inject(HttpClient);
  private readonly destroy = inject(DestroyRef);
  private readonly revision = signal(0);
  private readonly dashboard = inject(WorkspacesFacade).dashboard;
  protected readonly i18n = inject(I18nService);
  protected readonly copy = computed(() => labels[this.i18n.locale()]);
  protected readonly capabilities = capabilities;
  protected readonly capability = signal('');
  protected readonly pending = signal(false);
  protected readonly requestError = signal<string | null>(null);
  private readonly proposed = signal<{ key: string; command: Command } | null>(null);
  protected readonly workspaces = computed(() => {
    const dashboard = this.dashboard();
    return dashboard.status === 'ready'
      ? dashboard.workspaces.filter(row => row.capabilities.includes('openWorkspace')) : [];
  });
  protected readonly scopes = computed(() => capabilities.find(row => row.key === this.capability())?.scopes ?? []);
  protected readonly scope = computed(() => {
    const session = this.auth.session();
    const tenantId = capabilityGrantTenant(session);
    return tenantId && !this.auth.loading() ? {
      tenantId,
      key: JSON.stringify([tenantId, session.currentUser?.userId, this.selection.transitionRevision(),
        this.realtime.authorizationRevision(), this.revision()]),
    } : null;
  }, { equal: (a, b) => a?.key === b?.key });
  private readonly load = toSignal(toObservable(this.scope).pipe(switchMap(scope => {
    if (!scope) {return of(null);}
    return forkJoin({
      grants: this.http.get<unknown>(endpoint).pipe(map(value => readGrants(value, scope.tenantId))),
      subjects: this.http.get<unknown>('/api/tenant/users').pipe(map(value => readSubjects(value, scope.tenantId))),
    }).pipe(
      map(data => ({ key: scope.key, status: 'ready' as const, ...data })),
      catchError((error: unknown) => of({ key: scope.key, status: error instanceof HttpErrorResponse &&
        [401, 403].includes(error.status) ? 'denied' as const : 'failed' as const })),
      startWith({ key: scope.key, status: 'loading' as const }),
    );
  })));
  protected readonly view = computed(() => {
    const load = this.load();
    return load?.key === this.scope()?.key ? load : null;
  });
  protected readonly proposal = computed(() => {
    const selection = this.proposed();
    return selection?.key === this.scope()?.key ? selection?.command ?? null : null;
  });

  protected reload(): void {
    this.proposed.set(null);
    this.requestError.set(null);
    this.capability.set('');
    this.revision.update(value => value + 1);
  }

  protected subjectName(id: string): string {
    const view = this.view();
    return (view?.status === 'ready' && view.subjects.find(row => row.userId === id)?.displayName) || id;
  }

  protected scopeName(slot: GrantSlot): string {
    return slot.scopeType === 0 ? this.copy().tenant :
      this.workspaces().find(workspace => workspace.id === slot.scopeId)?.displayName ?? slot.scopeId;
  }

  protected status(grant: Grant): 'active' | 'revoked' | 'expired' {
    if (grant.revokedAt) {return 'revoked';}
    return grant.expiresAt && Date.parse(grant.expiresAt) <= Date.now() ? 'expired' : 'active';
  }

  protected existingSlot(request: GrantSlot): boolean {
    const view = this.view();
    return view?.status === 'ready' && view.grants.some(row => sameSlot(row, request));
  }

  protected review(event: SubmitEvent, subjectUserId: string, capabilityKey: string, selected: string, expiry: string): void {
    event.preventDefault();
    const scope = this.scope();
    const view = this.view();
    if (!scope || view?.status !== 'ready' || this.pending()) {return;}
    const allowed = capabilities.find(row => row.key === capabilityKey);
    const scopeType = selected === 'tenant' ? 0 : 1;
    const instant = expiry ? Date.parse(expiry) : null;
    if (!view.subjects.some(row => row.active && row.userId === subjectUserId) ||
        !allowed?.scopes.includes(scopeType) ||
        (scopeType === 1 && !this.workspaces().some(row => row.id === selected)) ||
        (instant !== null && (!Number.isFinite(instant) || instant <= Date.now()))) {
      this.requestError.set(this.copy().invalid);
      return;
    }
    const request: GrantRequest = {
      subjectUserId, capabilityKey, scopeType,
      scopeId: scopeType === 0 ? scope.tenantId : selected,
      expiresAt: instant === null ? null : new Date(instant).toISOString(),
    };
    this.requestError.set(null);
    this.proposed.set({ key: scope.key, command: { kind: 'grant', request } });
  }

  protected reviewRevoke(grant: Grant): void {
    const scope = this.scope();
    if (scope && !this.pending() && !grant.revokedAt) {
      this.requestError.set(null);
      this.proposed.set({ key: scope.key, command: { kind: 'revoke', grant } });
    }
  }

  protected cancel(): void {
    this.proposed.set(null);
  }

  protected confirm(): void {
    const scope = this.scope();
    const command = this.proposal();
    if (!scope || !command || this.pending()) {return;}
    this.pending.set(true);
    this.proposed.set(null);
    const write = command.kind === 'grant' ? this.http.post<unknown>(endpoint, command.request) :
      this.http.post<unknown>(`${endpoint}/${command.grant.id}/revoke`, {});
    write.pipe(
      map(response => readGrant(record(response)?.['data'], scope.tenantId)),
      map(grant => {
        const valid = command.kind === 'grant'
          ? sameSlot(grant, command.request) && !grant.revokedAt &&
            (grant.expiresAt ? Date.parse(grant.expiresAt) : null) ===
            (command.request.expiresAt ? Date.parse(command.request.expiresAt) : null)
          : grant.id === command.grant.id && sameSlot(grant, command.grant) && Boolean(grant.revokedAt);
        if (!valid) {throw new Error('The grant response did not match the requested change.');}
      }),
      takeUntilDestroyed(this.destroy),
      finalize(() => this.pending.set(false)),
    ).subscribe({
      next: () => { if (this.scope()?.key === scope.key) {this.reload();} },
      error: () => {
        if (this.scope()?.key !== scope.key) {return;}
        this.reload();
        this.requestError.set(this.copy().uncertain);
      },
    });
  }
}

function sameSlot(a: GrantSlot, b: GrantSlot): boolean {
  return a.subjectUserId === b.subjectUserId && a.capabilityKey === b.capabilityKey &&
    a.scopeType === b.scopeType && a.scopeId === b.scopeId;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

function id(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
}

function timestamp(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && Number.isFinite(Date.parse(value)));
}

function readGrant(value: unknown, tenantId: string): Grant {
  const row = record(value);
  if (!row) {throw new Error('Invalid capability grant.');}
  const { id: grantId, subjectUserId, capabilityKey, scopeId, expiresAt, revokedAt } = row;
  const scopeType = row['scopeType'] === 'Tenant' ? 0 : row['scopeType'] === 'Workspace' ? 1 : row['scopeType'];
  if (row['tenantId'] !== tenantId || !id(grantId) || !id(subjectUserId) || !id(scopeId) ||
      typeof capabilityKey !== 'string' || (scopeType !== 0 && scopeType !== 1) ||
      (scopeType === 0 && scopeId !== tenantId) || !timestamp(expiresAt) || !timestamp(revokedAt)) {
    throw new Error('Invalid capability grant.');
  }
  return { id: grantId, subjectUserId, capabilityKey, scopeType, scopeId, expiresAt, revokedAt };
}

function readGrants(response: unknown, tenantId: string): Grant[] {
  const rows = record(response)?.['data'];
  if (!Array.isArray(rows)) {throw new Error('Invalid capability grant list.');}
  return rows.map(row => readGrant(row, tenantId));
}

function readSubjects(response: unknown, tenantId: string): Subject[] {
  if (!Array.isArray(response)) {throw new Error('Invalid grantee list.');}
  return response.map(value => {
    const row = record(value);
    if (!row || row['tenantId'] !== tenantId || !id(row['userId']) || typeof row['displayName'] !== 'string') {
      throw new Error('Invalid grantee.');
    }
    return { userId: row['userId'], displayName: row['displayName'], active: row['status'] === 'Active' || row['status'] === 0 };
  });
}
