import { DOCUMENT } from '@angular/common';
import { HttpBackend, HttpClient, HttpParams } from '@angular/common/http';
import { inject, Injectable, InjectionToken } from '@angular/core';
import { defer, map, Observable, switchMap, throwError } from 'rxjs';

import { FrontendFeatureFlagsService } from '../feature-flags/frontend-feature-flags.service';
import { AuthSessionFacade } from './auth-session.facade';
import { CsrfTokenService } from './csrf-token.service';

export const GOOGLE_SIGN_IN_NAVIGATION = new InjectionToken<(url: string) => void>(
  'Google sign-in navigation',
  {
    providedIn: 'root',
    factory: () => {
      const document = inject(DOCUMENT);
      return (url) => {
        const location = document.defaultView?.location;
        if (!location) throw new Error('Browser navigation is unavailable.');
        location.assign(url);
      };
    }
  }
);

@Injectable({ providedIn: 'root' })
export class GoogleSignInService {
  private readonly backend = inject(HttpBackend, { optional: true });
  private readonly csrf = inject(CsrfTokenService);
  private readonly session = inject(AuthSessionFacade);
  private readonly document = inject(DOCUMENT);
  private readonly navigate = inject(GOOGLE_SIGN_IN_NAVIGATION);
  readonly available = inject(FrontendFeatureFlagsService).googleAuthenticationAvailable;

  begin(inviteToken?: string): Observable<void> {
    return defer(() => {
      if (!this.available() || !this.backend ||
          (inviteToken !== undefined && (!inviteToken.trim() || inviteToken.length > 512))) {
        return throwError(() => new Error('External sign-in is unavailable.'));
      }

      const http = new HttpClient(this.backend);
      const body = inviteToken === undefined
        ? new HttpParams()
        : new HttpParams().set('inviteToken', inviteToken);
      return this.csrf.ensureToken(this.session.csrfCacheKey()).pipe(
        switchMap((token) => http.post<{ authorizationUrl?: unknown }>(
          '/api/auth/google/start', body, {
            withCredentials: true,
            headers: { [token.headerName]: token.token }
          }
        )),
        map((response) => {
          const origin = this.document.defaultView?.location.origin;
          const target = origin ? validateGoogleAuthorizationUrl(response?.authorizationUrl, origin) : null;
          if (!target) {
            throw new Error('External sign-in is unavailable.');
          }
          // Tokens and invitation data remain server-owned; only the validated
          // navigation URL is used, without local/session storage or logging.
          this.navigate(target);
        })
      );
    });
  }
}

function validateGoogleAuthorizationUrl(value: unknown, origin: string): string | null {
  if (typeof value !== 'string' || value.length > 16384 || value !== value.trim()) {
    return null;
  }

  try {
    const url = new URL(value);
    if (url.origin !== 'https://accounts.google.com' ||
        url.pathname !== '/o/oauth2/v2/auth' || url.username || url.password || url.hash) {
      return null;
    }

    const exact = (key: string, expected: string): boolean => {
      const entries = url.searchParams.getAll(key);
      return entries.length === 1 && entries[0] === expected;
    };
    const present = (key: string): boolean => {
      const entries = url.searchParams.getAll(key);
      return entries.length === 1 && !!entries[0];
    };
    if (!exact('redirect_uri', origin + '/api/auth/google/callback') ||
        !exact('response_type', 'code') || !exact('code_challenge_method', 'S256') ||
        !present('client_id') || !present('state') || !present('nonce') || !present('code_challenge')) {
      return null;
    }

    return url.href;
  } catch {
    return null;
  }
}
