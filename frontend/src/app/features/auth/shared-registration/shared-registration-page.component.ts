import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, OnDestroy, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';

import { AuthSessionFacade } from '../../../core/auth/auth-session.facade';
import { I18nService } from '../../../core/i18n/i18n.service';
import { takeSharedRegistrationEntry } from './shared-registration-entry';

type RegistrationState = 'checking' | 'ready' | 'submitting' | 'denied' | 'signedIn' | 'created' | 'uncertain';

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
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private entry = takeSharedRegistrationEntry();
  private token = this.entry?.token ?? null;
  private alive = true;

  readonly state = signal<RegistrationState>(this.token ? 'checking' : 'denied');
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
      if (snapshot.isAuthenticated) { this.token = null; this.entry = null; }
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
            void this.router.navigateByUrl('/workspaces', { replaceUrl: true });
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
