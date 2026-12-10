// Isolated browser verification only. Never promote this component or its route.
import { Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

import { AuthSessionFacade } from '../auth/auth-session.facade';
import { RealtimeFacade } from './realtime.facade';

@Component({
  standalone: true,
  selector: 'app-realtime-federation-verification',
  template: `
    <div data-testid="oidc-realtime-facade-probe"
      [attr.data-authenticated]="auth.isAuthenticated()"
      [attr.data-has-user]="auth.currentUser() !== null"
      [attr.data-has-tenant]="auth.currentTenant() !== null"
      [attr.data-state]="realtime.connectionState()"
      [attr.data-event-count]="eventCount()"
      [attr.data-projection]="projection()"
      [attr.data-session-clears]="sessionClears()">
      Isolated realtime qualification
    </div>
  `,
})
export class RealtimeFederationVerificationComponent {
  readonly auth = inject(AuthSessionFacade);
  readonly realtime = inject(RealtimeFacade);
  private readonly destroyRef = inject(DestroyRef);
  readonly eventCount = signal(0);
  readonly projection = signal(false);
  readonly sessionClears = signal(0);

  constructor() {
    const unregister = this.realtime.registerProtectedStateClearer('oidc-browser-verification', reason => {
      this.projection.set(false);
      if (reason === 'session') this.sessionClears.update(count => count + 1);
    });
    this.destroyRef.onDestroy(unregister);
    this.realtime.durableEvents$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(event => {
        if (event.correlationId !== 'live-realtime-fixture') return;
        this.eventCount.update(count => count + 1);
        this.projection.set(true);
      });
  }
}
