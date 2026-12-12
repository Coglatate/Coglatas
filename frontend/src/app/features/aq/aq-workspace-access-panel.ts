import { HttpClient } from '@angular/common/http';
import { Component, DestroyRef, computed, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed, toObservable, toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { catchError, finalize, forkJoin, map, of, startWith, switchMap } from 'rxjs';

import { AuthSessionFacade } from '../../core/auth/auth-session.facade';
import { I18nService } from '../../core/i18n/i18n.service';
import { WorkspaceSelectionFacade } from '../../core/workspace/workspace-selection.facade';
import { WorkspacesFacade } from '../workspaces/workspaces.facade';
import { AqApi } from './aq-api';

const setupCapabilities = ['survey.questions.edit', 'survey.manage'] as const;
type SetupCapability = typeof setupCapabilities[number];
const grantEndpoint = '/api/tenant/capability-grants';

interface Scope {
  readonly key: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly workspaceId: string;
  readonly manager: boolean;
}

interface AccessState {
  readonly key: string;
  readonly catalogue: boolean | null;
  readonly existing: readonly string[] | null;
  readonly loading: boolean;
}

const copy = {
  en: {
    title: 'Workspace survey forms', workspace: 'Workspace', select: 'Select a workspace',
    choose: 'Select an accessible workspace to continue.', workspaces: 'Open Workspaces',
    loading: 'Checking current survey permissions…', open: 'Open workspace survey forms',
    denied: 'Survey creation is not available for your account in this workspace.',
    unavailable: 'Survey access could not be verified. Reload to check again.',
    setup: 'Initial operator permissions',
    explanation: 'Tenant owners and admins who manage this workspace can explicitly grant their own account these workspace-scoped permissions. No other user or workspace is changed. A grant has no expiry; it does not enable public surveys.',
    grantEdit: 'Grant my account question editing (no expiry)',
    grantManage: 'Grant my account survey management (no expiry)',
    existing: 'A grant record already exists. Its expiry and revocation are not changed here.',
    listUnavailable: 'The existing grants could not be verified. No grant can be issued here.',
    failed: 'The permission request was not confirmed. Reload and check current grants before retrying.',
    refresh: 'Reload permissions',
  },
  ja: {
    title: 'ワークスペースのアンケート', workspace: 'ワークスペース', select: 'ワークスペースを選択',
    choose: 'アクセスできるワークスペースを選択してください。', workspaces: 'ワークスペースを開く',
    loading: 'アンケートの権限を確認しています…', open: 'ワークスペースのアンケートを開く',
    denied: 'このワークスペースでアンケートを作成する権限がありません。',
    unavailable: '権限を確認できませんでした。再読み込みしてください。',
    setup: '初期運営者の権限設定',
    explanation: 'このワークスペースを管理するテナントの所有者・管理者は、自分のアカウントに必要な権限を明示的に付与できます。ほかのユーザーやワークスペースには適用されません。権限は無期限で、公開アンケート機能は有効化しません。',
    grantEdit: '自分に質問編集権限を付与（無期限）',
    grantManage: '自分にアンケート管理権限を付与（無期限）',
    existing: '権限レコードが既に存在します。ここでは有効期限や取り消し状態を変更しません。',
    listUnavailable: '既存の権限を確認できないため、ここから付与できません。',
    failed: '権限付与の結果を確認できませんでした。再読み込みして現在の権限を確認してください。',
    refresh: '権限を再読み込み',
  },
};

/** Only the existing tenant grant API authorizes writes; navigation is not a grant. */
@Component({
  selector: 'app-aq-workspace-access-panel',
  imports: [RouterLink],
  styleUrl: './aq-page.css',
  template: `
    <section class="aq-panel" [attr.lang]="i18n.localeTag()">
      <h2>{{ labels().title }}</h2>
      <label>
        {{ labels().workspace }}
        <select data-testid="aq-forms-workspace" [value]="workspaceId() ?? ''"
                [disabled]="pending() || dashboard().status !== 'ready'" (change)="selectWorkspace($event)">
          <option value="" disabled [selected]="!workspaceId()">{{ labels().select }}</option>
          @for (workspace of availableWorkspaces(); track workspace.id) {
            <option [value]="workspace.id" [selected]="workspace.id === workspaceId()">{{ workspace.displayName }}</option>
          }
        </select>
      </label>
      @if (scope(); as selected) {
        @if (view()?.loading !== false) {
          <p role="status">{{ labels().loading }}</p>
        } @else {
          @if (view()?.catalogue === true) {
            <a class="coglatas-button coglatas-button--secondary" data-testid="aq-open-catalogue"
               [routerLink]="['/workspaces', selected.workspaceId, 'survey-forms']">{{ labels().open }}</a>
          } @else if (view()?.catalogue === false) {
            <p>{{ labels().denied }}</p>
          } @else {
            <p role="alert">{{ labels().unavailable }}</p>
          }
          @if (selected.manager) {
            <h3>{{ labels().setup }}</h3>
            <p>{{ labels().explanation }}</p>
            @if (view()?.existing === null) {
              <p role="alert">{{ labels().listUnavailable }}</p>
            } @else {
              @for (capability of capabilities; track capability) {
                <p><code>{{ capability }}</code></p>
                @if (view()?.existing?.includes(capability)) {
                  <p>{{ labels().existing }}</p>
                } @else {
                  <button type="button" [attr.data-testid]="'aq-grant-' + capability"
                          [disabled]="pending() || view()?.catalogue === null || grantFailed()"
                          (click)="grant(capability)">
                    {{ capability === 'survey.questions.edit' ? labels().grantEdit : labels().grantManage }}
                  </button>
                }
              }
            }
          }
          @if (grantFailed()) { <p role="alert">{{ labels().failed }}</p> }
          <button type="button" data-testid="aq-refresh-access" [disabled]="pending()" (click)="refresh()">
            {{ labels().refresh }}
          </button>
        }
      } @else {
        <p>{{ labels().choose }}</p>
        <a routerLink="/workspaces">{{ labels().workspaces }}</a>
      }
    </section>
  `,
})
export class AqWorkspaceAccessPanel {
  readonly workspaceId = input<string | null>(null);
  protected readonly i18n = inject(I18nService);
  private readonly auth = inject(AuthSessionFacade);
  private readonly selection = inject(WorkspaceSelectionFacade);
  private readonly api = inject(AqApi);
  private readonly http = inject(HttpClient);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly dashboard = inject(WorkspacesFacade).dashboard;
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  protected readonly capabilities = setupCapabilities;
  protected readonly pending = signal(false);
  private readonly failedKey = signal<string | null>(null);
  private readonly revision = signal(0);
  protected readonly availableWorkspaces = computed(() => this.dashboard().status === 'ready'
    ? this.dashboard().workspaces.filter(workspace => workspace.capabilities.includes('openWorkspace'))
    : []);
  protected readonly scope = computed<Scope | null>(() => {
    const session = this.auth.session();
    const tenant = session.currentTenant;
    const user = session.currentUser;
    const workspaceId = this.workspaceId();
    const selected = this.selection.selection();
    const workspace = this.availableWorkspaces().find(item => item.id === workspaceId);
    if (!session.isAuthenticated || !user || !tenant?.isAvailable || tenant.isPlatformScope ||
        !workspaceId || selected.status !== 'selected' || selected.workspaceId !== workspaceId || !workspace) return null;
    const manager = ['Owner', 'Admin', '0', '1'].includes(tenant.currentUserRole ?? '') &&
      (workspace.currentUserRole === 'Owner' || workspace.currentUserRole === 'Admin');
    return {
      tenantId: tenant.tenantId, userId: user.userId, workspaceId, manager,
      key: JSON.stringify([tenant.tenantId, user.userId, workspaceId, manager, this.revision(),
        this.selection.transitionRevision()]),
    };
  }, { equal: (previous, next) => previous?.key === next?.key });
  private readonly state = toSignal(toObservable(this.scope).pipe(
    switchMap(scope => {
      if (!scope) return of(null);
      const catalogue = this.api.read<{ canOpenCatalogue: boolean }>('forms/workspace-access',
        { workspaceId: scope.workspaceId }).pipe(
          map(access => typeof access?.canOpenCatalogue === 'boolean' ? access.canOpenCatalogue : null),
          catchError(() => of(null)),
        );
      const existing = scope.manager
        ? this.http.get<unknown>(grantEndpoint).pipe(
          map(response => ownWorkspaceGrantKeys(response, scope)),
          catchError(() => of(null)),
        )
        : of(null);
      return forkJoin({ catalogue, existing }).pipe(
        map(({ catalogue, existing }): AccessState => ({ key: scope.key, catalogue, existing, loading: false })),
        startWith<AccessState>({ key: scope.key, catalogue: null, existing: null, loading: true }),
      );
    }),
  ), { initialValue: null });
  protected readonly view = computed(() => {
    const state = this.state();
    return state?.key === this.scope()?.key ? state : null;
  });
  protected readonly grantFailed = computed(() => {
    const key = this.scope()?.key;
    return key !== undefined && this.failedKey() === key;
  });

  protected selectWorkspace(event: Event): void {
    if (this.pending()) return;
    const id = (event.target as HTMLSelectElement).value;
    if (this.availableWorkspaces().some(workspace => workspace.id === id)) {
      void this.selection.selectWorkspace(id);
    }
  }

  protected refresh(): void {
    this.failedKey.set(null);
    this.revision.update(value => value + 1);
  }

  protected grant(capability: SetupCapability): void {
    const scope = this.scope();
    const view = this.view();
    if (!scope?.manager || !view || view.loading || view.catalogue === null || view.existing === null ||
        view.existing.includes(capability) || this.pending() || this.grantFailed() ||
        !setupCapabilities.includes(capability)) return;
    // No automatic grants, arbitrary subject input, or reactivation of known
    // revoked/expired slots. The authenticated server command owns authorization,
    // auditing, and invalidation; the next read owns UI access.
    this.pending.set(true);
    this.http.post(grantEndpoint, {
      subjectUserId: scope.userId, capabilityKey: capability,
      scopeType: 1, scopeId: scope.workspaceId, expiresAt: null,
    }).pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => this.pending.set(false)),
    ).subscribe({
      next: () => { if (this.scope()?.key === scope.key) this.refresh(); },
      error: () => { if (this.scope()?.key === scope.key) this.failedKey.set(scope.key); },
    });
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

/** Retain only existing slot keys for this exact actor/tenant/workspace. */
function ownWorkspaceGrantKeys(response: unknown, scope: Scope): readonly string[] | null {
  const data = record(response)?.['data'];
  if (!Array.isArray(data)) return null;
  const keys: string[] = [];
  for (const value of data) {
    const row = record(value);
    if (!row || typeof row['tenantId'] !== 'string' || typeof row['subjectUserId'] !== 'string' ||
        typeof row['capabilityKey'] !== 'string' ||
        ![0, 1, 'Tenant', 'Workspace'].includes(row['scopeType'] as number | string) ||
        typeof row['scopeId'] !== 'string') return null;
    if (row['tenantId'] !== scope.tenantId) return null;
    if (row['subjectUserId'] === scope.userId && row['scopeId'] === scope.workspaceId &&
        (row['scopeType'] === 1 || row['scopeType'] === 'Workspace')) {
      keys.push(row['capabilityKey']);
    }
  }
  return keys;
}
