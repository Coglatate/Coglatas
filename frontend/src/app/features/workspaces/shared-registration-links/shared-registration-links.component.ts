import { HttpClient, HttpContext } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, OnDestroy, computed, effect, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';

import { HTTP_CURRENT_REQUEST_GUARD } from '../../../core/api/http-current-request.context';
import { AuthSessionFacade } from '../../../core/auth/auth-session.facade';
import { I18nService } from '../../../core/i18n/i18n.service';
import { ActiveWorkspaceFacade } from '../../../core/workspace/active-workspace.facade';
import { SharedRegistrationLinkRow, parseIssuedRegistrationQr, parseIssuedRegistrationUrl, parseRegistrationMutation,
  parseRegistrationPage, validRegistrationSettings } from './shared-registration-links.api';

type Status = 'closed' | 'loading' | 'ready' | 'mutating' | 'issued' | 'unavailable';

const DEFAULT_REGISTRATION_LIMIT = 150;

@Component({
  selector: 'app-shared-registration-links',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule],
  templateUrl: './shared-registration-links.component.html',
  styleUrl: './shared-registration-links.component.scss'
})
export class SharedRegistrationLinksComponent implements OnDestroy {
  readonly workspaceId = input.required<string>();
  readonly accessGranted = input(true);
  readonly i18n = inject(I18nService);
  private readonly auth = inject(AuthSessionFacade);
  private readonly active = inject(ActiveWorkspaceFacade);
  private readonly http = inject(HttpClient);
  private generation = 0;
  private pending: Subscription | null = null;

  readonly status = signal<Status>('closed');
  readonly rows = signal<readonly SharedRegistrationLinkRow[]>([]);
  readonly page = signal(1);
  readonly hasMore = signal(false);
  readonly limit = signal<number | null>(DEFAULT_REGISTRATION_LIMIT);
  readonly days = signal<number | null>(7);
  readonly enableOwnSurveyAuthoring = signal(false);
  readonly shareUrl = signal<string | null>(null);
  readonly shareQr = signal<string | null>(null);
  readonly editTarget = signal<SharedRegistrationLinkRow | null>(null);
  readonly revokeTarget = signal<SharedRegistrationLinkRow | null>(null);
  readonly copied = signal(false);

  readonly scopeReady = computed(() => this.active.activeWorkspace()?.id === this.workspaceId() &&
    this.auth.isAuthenticated() && this.auth.currentTenant()?.isAvailable === true &&
    !this.auth.currentTenant()?.isPlatformScope);
  readonly settingsValid = computed(() => validRegistrationSettings(this.limit(), this.days()));
  readonly mayMutate = computed(() => this.scopeReady() && this.accessGranted() && this.status() === 'ready');

  constructor() {
    effect(() => {
      this.workspaceId();
      this.active.activeWorkspace()?.id;
      this.auth.session();
      this.reset();
    });
  }

  load(page = 1): void {
    if (!this.accessGranted()) return;
    this.loadPage(page);
  }

  private loadPage(page: number): void {
    if (!this.scopeReady() || ['loading', 'mutating', 'issued'].includes(this.status()) ||
      !Number.isSafeInteger(page) || page < 1 || page > 10000) return;
    const workspaceId = this.workspaceId();
    this.status.set('loading');
    this.clearPage();
    this.page.set(page);
    this.send('GET', '?page=' + page + '&pageSize=25', null, response => {
      const parsed = parseRegistrationPage(response, workspaceId);
      if (!parsed) { this.unavailable(); return; }
      this.rows.set(parsed.items);
      this.hasMore.set(parsed.hasMore);
      this.status.set('ready');
    });
  }

  issue(): void {
    if (!this.mayMutate() || !this.settingsValid() || this.editTarget() || this.revokeTarget()) return;
    const workspaceId = this.workspaceId(), limit = this.limit()!, days = this.days()!;
    const enableOwnSurveyAuthoring = this.enableOwnSurveyAuthoring();
    this.status.set('mutating');
    this.clearPage();
    this.send('POST', '', { registrationLimit: limit, validForDays: days, enableOwnSurveyAuthoring }, response => {
      const url = parseIssuedRegistrationUrl(response, workspaceId, limit, globalThis.location.origin,
        this.auth.currentTenant()?.tenantId, enableOwnSurveyAuthoring);
      if (!url) { this.unavailable(); return; }
      this.shareUrl.set(url);
      this.shareQr.set(parseIssuedRegistrationQr(response, url));
      this.status.set('issued');
    });
  }

  beginEdit(row: SharedRegistrationLinkRow): void {
    if (!this.mayMutate() || !this.rows().includes(row) || !this.isOpen(row)) return;
    this.revokeTarget.set(null);
    this.editTarget.set(row);
    this.limit.set(row.registrationLimit);
    this.days.set(Math.max(1, Math.min(30, Math.ceil((Date.parse(row.expiresAtUtc) - Date.now()) / 86400000))));
    this.enableOwnSurveyAuthoring.set(row.enableOwnSurveyAuthoring);
  }

  saveSettings(): void {
    const row = this.editTarget(), limit = this.limit(), days = this.days();
    if (!row || !this.mayMutate() || !this.rows().includes(row) || !this.isOpen(row) ||
        !validRegistrationSettings(limit, days) || limit! < row.registrationCount) return;
    const enableOwnSurveyAuthoring = this.enableOwnSurveyAuthoring();
    this.mutate(row, 'PATCH', '',
      { expectedVersionNo: row.versionNo, registrationLimit: limit, validForDays: days, enableOwnSurveyAuthoring },
      result => result.registrationLimit === limit && result.revokedAtUtc === null &&
        result.enableOwnSurveyAuthoring === enableOwnSurveyAuthoring);
  }

  beginRevoke(row: SharedRegistrationLinkRow): void {
    if (!this.mayMutate() || !this.rows().includes(row) || row.revokedAtUtc !== null) return;
    this.editTarget.set(null);
    this.revokeTarget.set(row);
  }

  revoke(): void {
    const row = this.revokeTarget();
    if (!row || !this.mayMutate() || !this.rows().includes(row) || row.revokedAtUtc !== null) return;
    this.mutate(row, 'POST', '/revoke', { expectedVersionNo: row.versionNo }, result => result.revokedAtUtc !== null);
  }

  cancelEdit(): void {
    this.editTarget.set(null);
    this.revokeTarget.set(null);
    this.limit.set(DEFAULT_REGISTRATION_LIMIT);
    this.days.set(7);
    this.enableOwnSurveyAuthoring.set(false);
  }

  dismissShare(): void {
    if (!this.accessGranted() || this.status() !== 'issued') return;
    this.shareUrl.set(null);
    this.shareQr.set(null);
    this.copied.set(false);
    this.status.set('ready');
    this.load(1);
  }

  async copy(input: HTMLInputElement): Promise<void> {
    const url = this.shareUrl();
    if (!url || !this.accessGranted() || this.status() !== 'issued' || !this.scopeReady()) return;
    const guard = this.auth.captureCurrentRequestGuard();
    const generation = this.generation;
    const isCurrent = () => guard() && this.accessGranted() && generation === this.generation && this.shareUrl() === url;
    this.copied.set(false);
    if (navigator.clipboard) {
      try {
        await navigator.clipboard.writeText(url);
        if (isCurrent()) this.copied.set(true);
        return;
      } catch {
        // Clipboard permissions vary. Leave the URL selected for manual copying.
      }
    }
    if (isCurrent()) {
      input.focus();
      input.select();
    }
  }

  isOpen(row: SharedRegistrationLinkRow): boolean {
    return row.revokedAtUtc === null && Date.parse(row.expiresAtUtc) > Date.now();
  }

  ngOnDestroy(): void { this.reset(); }

  private mutate(row: SharedRegistrationLinkRow, method: 'PATCH' | 'POST', suffix: string,
    body: object, confirms: (result: SharedRegistrationLinkRow) => boolean): void {
    const workspaceId = this.workspaceId();
    this.status.set('mutating');
    this.clearPage();
    this.send(method, '/' + encodeURIComponent(row.linkId) + suffix, body, response => {
      const result = parseRegistrationMutation(response, workspaceId, row.linkId, row.versionNo);
      if (!result || !confirms(result)) { this.unavailable(); return; }
      this.status.set('ready');
      this.loadPage(this.page());
    });
  }

  private send(method: 'GET' | 'POST' | 'PATCH', suffix: string, body: object | null,
    project: (response: unknown) => void): void {
    this.pending?.unsubscribe();
    const workspaceId = this.workspaceId(), generation = ++this.generation;
    const guard = this.auth.captureCurrentRequestGuard();
    const current = () => generation === this.generation && this.scopeReady() &&
      workspaceId === this.workspaceId() && guard();
    if (!current()) { this.unavailable(); return; }

    this.pending = this.http.request<unknown>(method,
      '/api/workspaces/' + encodeURIComponent(workspaceId) + '/registration-links' + suffix, {
        body, withCredentials: true, context: new HttpContext().set(HTTP_CURRENT_REQUEST_GUARD, current)
      }).subscribe({
        next: response => { if (current()) project(response); },
        error: () => { if (current()) this.unavailable(); }
      });
  }

  private clearPage(): void {
    this.rows.set([]);
    this.hasMore.set(false);
    this.cancelEdit();
  }

  private unavailable(): void {
    this.clearPage();
    this.shareUrl.set(null);
    this.shareQr.set(null);
    this.status.set('unavailable');
  }

  private reset(): void {
    this.generation++;
    this.pending?.unsubscribe();
    this.pending = null;
    this.clearPage();
    this.page.set(1);
    this.shareUrl.set(null);
    this.shareQr.set(null);
    this.copied.set(false);
    this.status.set('closed');
  }
}
