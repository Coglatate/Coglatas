import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { finalize, take } from 'rxjs';

import { AuthSessionFacade } from '../../../core/auth/auth-session.facade';
import { GoogleSignInService } from '../../../core/auth/google-sign-in.service';
import { I18nService } from '../../../core/i18n/i18n.service';

@Component({
  changeDetection: ChangeDetectionStrategy.Eager,
  selector: 'app-login-page',
  standalone: true,
  imports: [ReactiveFormsModule],
  templateUrl: './login-page.component.html',
  styleUrl: './login-page.component.scss',
})
export class LoginPageComponent {
  private readonly authSession = inject(AuthSessionFacade);
  readonly i18n = inject(I18nService);
  private readonly router = inject(Router);

  readonly isSubmitting = signal(false);
  readonly googleSignIn = inject(GoogleSignInService);
  private readonly destroyRef = inject(DestroyRef);
  readonly isGoogleSubmitting = signal(false);
  private readonly googleFailed = signal(this.router.parseUrl(this.router.url).queryParams['external'] === 'failed');
  readonly googleError = computed(() => this.googleFailed() ? this.i18n.translate('login.googleFailure') : null);
  private readonly loginFailed = signal(false);
  readonly errorMessage = computed(() => this.loginFailed() ? this.i18n.translate('login.failure') : null);
  readonly form = new FormGroup({
    email: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.email]
    }),
    password: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required]
    })
  });

  startGoogle(): void {
    if (!this.googleSignIn.available() || this.isSubmitting() || this.isGoogleSubmitting()) {
      return;
    }

    this.googleFailed.set(false);
    this.loginFailed.set(false);
    this.isGoogleSubmitting.set(true);
    this.googleSignIn.begin().pipe(take(1), takeUntilDestroyed(this.destroyRef)).subscribe({
      error: () => {
        this.isGoogleSubmitting.set(false);
        this.googleFailed.set(true);
      }
    });
  }

  submit(): void {
    this.loginFailed.set(false);
    if (this.form.invalid || this.isSubmitting() || this.isGoogleSubmitting()) {
      this.form.markAllAsTouched();
      return;
    }

    const { email, password } = this.form.getRawValue();
    this.isSubmitting.set(true);
    this.authSession
      .login(email.trim(), password)
      .pipe(
        take(1),
        finalize(() => this.isSubmitting.set(false))
      )
      .subscribe({
        next: () => {
          void this.router.navigateByUrl('/workspaces');
        },
        error: () => {
          this.loginFailed.set(true);
        }
      });
  }
}
