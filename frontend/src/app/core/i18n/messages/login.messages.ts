export const LOGIN_ENGLISH_MESSAGES = {
  'login.eyebrow': 'Account',
  'login.returnToWork': 'Return to your Projects and conversations.',
  'login.brandTitle': 'Plan. Analyze. Review.',
  'login.brandDescription': 'Share plans, understand their impact, and review the evidence before moving forward.',
  'login.emailRequired': 'Enter your email address.',
  'login.emailInvalid': 'Enter a valid email address.',
  'login.passwordRequired': 'Enter your password.',
  'login.submit': 'Sign in',
  'login.submitting': 'Signing in…',
  'login.failure': 'The email address or password is incorrect.'
} as const;

export const LOGIN_JAPANESE_MESSAGES: Readonly<Record<keyof typeof LOGIN_ENGLISH_MESSAGES, string>> = {
  'login.eyebrow': 'アカウント',
  'login.returnToWork': 'あなたのプロジェクトと会話に戻ります。',
  'login.brandTitle': '計画。分析。レビュー。',
  'login.brandDescription': '計画を共有し、影響を理解し、根拠を確認して進める。',
  'login.emailRequired': 'メールアドレスを入力してください。',
  'login.emailInvalid': '有効なメールアドレスを入力してください。',
  'login.passwordRequired': 'パスワードを入力してください。',
  'login.submit': 'ログイン',
  'login.submitting': 'ログイン中…',
  'login.failure': 'メールアドレスまたはパスワードを確認してください。'
};
