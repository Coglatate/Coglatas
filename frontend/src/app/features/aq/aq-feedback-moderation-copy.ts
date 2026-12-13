const ja = {
  hidden: '非表示',
  readHidden: '監査記録付きで原文を確認',
  closeHidden: '原文を閉じる',
  hide: '非表示にする',
  restore: '表示を再開する',
  reason: '表示設定の変更理由',
  confirm: '変更を確定する',
  cancel: 'キャンセル',
  status: {
    updated: '回答の表示設定を更新しました。',
    originalShown: '非表示の原文を確認しています。',
  },
};

const en: typeof ja = {
  hidden: 'Hidden',
  readHidden: 'View original with audit logging',
  closeHidden: 'Close original',
  hide: 'Hide answer',
  restore: 'Restore answer',
  reason: 'Reason for changing visibility',
  confirm: 'Confirm change',
  cancel: 'Cancel',
  status: {
    updated: 'Answer visibility updated.',
    originalShown: 'Showing the hidden original.',
  },
};

export type AqFeedbackModerationStatus = keyof typeof ja.status;
export const AQ_FEEDBACK_MODERATION_COPY = { ja, en };
