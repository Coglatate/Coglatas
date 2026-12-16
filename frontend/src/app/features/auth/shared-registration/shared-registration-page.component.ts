import { HttpClient, HttpContext, HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, OnDestroy, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { map, of, switchMap } from 'rxjs';

import { HTTP_CURRENT_REQUEST_GUARD } from '../../../core/api/http-current-request.context';
import { AuthSessionFacade } from '../../../core/auth/auth-session.facade';
import { I18nService } from '../../../core/i18n/i18n.service';
import { takeSharedRegistrationEntry } from './shared-registration-entry';

type RegistrationState = 'checking' | 'ready' | 'submitting' | 'denied' | 'signedIn' | 'created' | 'uncertain' | 'signingIn' | 'joining';

interface SharedRegistrationPreview {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly expiresAtUtc: string;
  readonly enableOwnSurveyAuthoring: boolean;
}

@Component({
  selector: 'app-shared-registration-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, RouterLink],
  templateUrl: './shared-registration-page.component.html',
  styleUrl: './shared-registration-page.component.scss'
})
export class SharedRegistrationPageComponent implements OnDestroy {
  readonly i18n = inject(I18nService);
  private readonly auth = inject(AuthSessionFacade);
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private entry = takeSharedRegistrationEntry();
  private token = this.entry?.token ?? null;
  private alive = true;

  readonly state = signal<RegistrationState>(this.token ? 'checking' : 'denied');
  readonly preview = signal<SharedRegistrationPreview | null>(null);
  readonly displayName = signal('');
  readonly email = signal('');
  readonly password = signal('');
  readonly passwordAgain = signal('');
  readonly canSubmit = computed(() => this.state() === 'ready' && !this.auth.isAuthenticated() &&
    this.displayName().trim().length > 0 && this.displayName().length <= 120 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(this.email().trim()) && this.email().length <= 320 &&
    this.password().length >= 8 && this.password().length <= 1024 &&
    this.password() === this.passwordAgain());

  constructor() {
    if (!this.token) return;
    this.auth.bootstrap().pipe(takeUntilDestroyed(this.destroyRef)).subscribe(snapshot => {
      this.state.set(snapshot.isAuthenticated ? 'signedIn' : 'ready');
      this.loadPreview();
    });
  }

  private loadPreview(): void {
    if (!this.token) return;
    const context = new HttpContext().set(HTTP_CURRENT_REQUEST_GUARD, () => this.alive && !!this.token);
    this.http.post<{ data: SharedRegistrationPreview }>('/api/auth/preview-shared-link',
      { token: this.token, ...(this.entry?.tenantId ? { tenantId: this.entry.tenantId } : {}) }, { context })
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: response => this.preview.set(response.data),
        error: () => this.preview.set(null)
      });
  }

  readonly joinLabels = computed(() => this.i18n.locale() === 'ja' ? {
    signedIn: 'ログイン中のアカウントでワークスペースに参加できます。',
    join: 'ワークスペースに参加',
    automatic: '自動参加 · メンバー',
    ownSurvey: '自分のアンケートを作成・公開できます。',
    password: 'パスワード',
    loginRejected: 'ログインできませんでした。メールアドレスとパスワードをご確認ください。'
  } : {
    signedIn: 'Join the workspace with your current account.',
    join: 'Join workspace',
    automatic: 'Automatic entry · Member',
    ownSurvey: 'Members can create and publish their own surveys.',
    password: 'Password',
    loginRejected: 'Sign-in failed. Check your email and password.'
  });

  readonly signInMode = signal(false);

  toggleSignIn(): void {
    this.feedback.set(false);
    this.password.set('');
    this.passwordAgain.set('');
    this.signInMode.update(value => !value);
  }

  signIn(emailInput: HTMLInputElement, passwordInput: HTMLInputElement): void {
    const email = emailInput.value.trim();
    const password = passwordInput.value;
    if (this.state() !== 'ready' || !this.token || !email || !password) return;
    this.state.set('signingIn');
    this.feedback.set(false);
    this.email.set(email);
    passwordInput.value = '';
    this.auth.login(email, password)
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: session => {
          this.state.set(session.isAuthenticated ? 'signedIn' : 'ready');
          this.feedback.set(!session.isAuthenticated);
        },
        error: () => {
          this.state.set('ready');
          this.feedback.set(true);
        }
      });
  }

  join(): void {
    if (!this.token || this.state() !== 'signedIn') return;
    this.state.set('joining');
    this.feedback.set(false);
    const sessionCurrent = this.auth.captureCurrentRequestGuard();
    const userId = this.auth.currentUser()?.userId;
    const tenantId = this.auth.currentTenant()?.tenantId;
    const current = () => this.alive && this.state() === 'joining' && sessionCurrent();
    const context = new HttpContext().set(HTTP_CURRENT_REQUEST_GUARD, current);
    this.http.post<{ data: { workspaceId: string } }>('/api/auth/join-by-shared-link',
      { token: this.token, ...(this.entry?.tenantId ? { tenantId: this.entry.tenantId } : {}) }, { context })
      .pipe(switchMap(response => current()
        ? this.auth.refreshCurrentUser().pipe(map(session => session?.isAuthenticated && this.alive &&
            session.currentUser?.userId === userId && session.currentTenant?.tenantId === tenantId
            ? response.data.workspaceId : null))
        : of(null)))
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: workspaceId => {
          if (!workspaceId) {
            this.state.set('uncertain');
            return;
          }
          this.token = null;
          this.entry = null;
          this.state.set('created');
          void this.router.navigate(['/workspaces', workspaceId, 'survey-forms'], { replaceUrl: true });
        },
        error: () => {
          this.state.set('signedIn');
          this.feedback.set(true);
        }
      });
  }

  submit(): void {
    if (!this.token || !this.canSubmit()) return;
    const model = { token: this.token, displayName: this.displayName().trim(),
      email: this.email().trim(), password: this.password(),
      ...(this.entry?.tenantId ? { tenantId: this.entry.tenantId } : {}) };
    this.state.set('submitting');
    this.password.set('');
    this.passwordAgain.set('');
    this.auth.registerBySharedLink(model, () => this.alive && this.state() === 'submitting')
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: session => {
          this.token = null; this.entry = null;
          if (session) {
            // Only the fresh cookie-backed session may enter the authenticated shell.
            this.state.set('created');
            const workspaceId = this.preview()?.workspaceId;
            if (workspaceId && session.currentUser?.workspaces.some(workspace => workspace.id === workspaceId)) {
              void this.router.navigate(['/workspaces', workspaceId, 'survey-forms'], { replaceUrl: true });
            } else {
              void this.router.navigateByUrl('/workspaces', { replaceUrl: true });
            }
          } else {
            this.state.set('uncertain');
          }
        },
        error: error => {
          if (error instanceof HttpErrorResponse && [400, 403, 404, 429].includes(error.status)) {
            this.state.set(this.auth.isAuthenticated() ? 'signedIn' : 'ready');
            this.feedback.set(true);
          } else {
            this.token = null; this.entry = null;
            this.state.set('uncertain');
          }
        }
      });
  }

  readonly feedback = signal(false);

  ngOnDestroy(): void {
    this.alive = false;
    this.token = null; this.entry = null;
    this.password.set('');
    this.passwordAgain.set('');
    this.email.set('');
    this.displayName.set('');
  }
}
