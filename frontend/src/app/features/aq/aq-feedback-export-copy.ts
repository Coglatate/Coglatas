const ja = {
  title: 'フィードバックの出力',
  prepareAggregate: '集計を準備',
  prepareDetail: '詳細を準備',
  saveCsv: 'CSVを確認・保存',
  saveJson: 'JSONを確認・保存',
  saveXlsx: 'XLSXを確認・保存',
  savePdf: 'PDFを確認・保存',
  attempts: '試行回数',
  checkStatus: '状態を確認',
  cancel: '出力を取り消す',
  cancelQuestion: 'この出力を取り消しますか？',
  confirmCancel: '取り消す',
  keepExport: '出力を続ける',
  execution: {
    queued: '待機中', building: '作成中', ready: '保存可能', failed: '失敗',
    cancelled: '取り消し済み', revoked: '無効', expired: '期限切れ',
  },
  actionFailed: '操作を完了できませんでした。',
  status: {
    requested: '出力を要求しました。',
    checked: '出力状態を確認しました。',
    preparing: '出力を準備中です。',
    unavailable: 'この出力を保存できません。',
    saveReady: '保存の準備ができました。',
    saved: '出力を保存しました。',
    cancelled: '出力を取り消しました。',
    grantExpired: '保存の許可が期限切れです。もう一度保存を選択してください。',
  },
};

const en: typeof ja = {
  title: 'Export feedback',
  prepareAggregate: 'Prepare summary export',
  prepareDetail: 'Prepare detailed export',
  saveCsv: 'Check and save CSV',
  saveJson: 'Check and save JSON',
  saveXlsx: 'Check and save XLSX',
  savePdf: 'Check and save PDF',
  attempts: 'Attempts',
  checkStatus: 'Check status',
  cancel: 'Cancel export',
  cancelQuestion: 'Cancel this export?',
  confirmCancel: 'Confirm cancellation',
  keepExport: 'Keep export',
  execution: {
    queued: 'Queued', building: 'Building', ready: 'Ready', failed: 'Failed',
    cancelled: 'Cancelled', revoked: 'Revoked', expired: 'Expired',
  },
  actionFailed: 'Could not complete the action.',
  status: {
    requested: 'Export requested.',
    checked: 'Export status checked.',
    preparing: 'Preparing the export.',
    unavailable: 'This export is unavailable.',
    saveReady: 'The export is ready to save.',
    saved: 'Export saved.',
    cancelled: 'Export cancelled.',
    grantExpired: 'The download grant expired. Select a format to try again.',
  },
};

export type AqFeedbackExportStatus = keyof typeof ja.status;
export const AQ_FEEDBACK_EXPORT_COPY = { ja, en };
