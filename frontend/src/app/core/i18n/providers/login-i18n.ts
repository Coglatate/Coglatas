import { inject } from '@angular/core';

import { I18nService } from '../i18n.service';
import { LOGIN_ENGLISH_MESSAGES, LOGIN_JAPANESE_MESSAGES } from '../messages/login.messages';

export function injectLoginI18n(): I18nService {
  const i18n = inject(I18nService);
  i18n.registerMessages(LOGIN_ENGLISH_MESSAGES, LOGIN_JAPANESE_MESSAGES);
  return i18n;
}
