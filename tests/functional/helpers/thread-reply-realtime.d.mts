import type { Page } from '@playwright/test';
export function observeThreadReplyEvents(page: Page, pageUrl: string, conversationId: string, rootMessageId: string): {
  hasDelivered(replyId: string): boolean;
  dispose(): void;
};
