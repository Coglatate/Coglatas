import { HttpContextToken } from '@angular/common/http';

/**
 * Optional, fail-closed client transport boundary for sensitive commands.
 * The callback is evaluated again after asynchronous CSRF acquisition, before
 * retry/terminal auth handling, and by the feature owner before publication.
 * This is not a server authorization mechanism.
 */
export const HTTP_CURRENT_REQUEST_GUARD = new HttpContextToken<(() => boolean) | null>(() => null);
