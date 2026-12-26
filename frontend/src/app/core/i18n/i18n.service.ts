import { DOCUMENT } from '@angular/common';
import { computed, effect, inject, Injectable, signal } from '@angular/core';

import { SHELL_ENGLISH_MESSAGES, SHELL_JAPANESE_MESSAGES } from './messages/shell.messages';
import type { PROJECTS_ENGLISH_MESSAGES } from './messages/projects.messages';
import type { MESSAGING_ENGLISH_MESSAGES } from './messages/messaging.messages';
import type { PROJECT_EXECUTION_ENGLISH_MESSAGES } from './messages/project-execution.messages';
import type { PROJECT_FEEDBACK_ENGLISH_MESSAGES } from './messages/project-feedback.messages';
import type { FILES_ENGLISH_MESSAGES } from './messages/files.messages';

import type { WorkStatus } from '../../shared/ui/work-status/work-status';

export type AppLocale = 'en' | 'ja';

export interface AppLocaleOption {
  readonly value: AppLocale;
  readonly languageTag: 'en' | 'ja';
  readonly nativeName: string;
}

const LOCALE_STORAGE_KEY = 'coglatas.locale';

export const APP_LOCALES: readonly AppLocaleOption[] = [
  { value: 'ja', languageTag: 'ja', nativeName: '日本語' },
  { value: 'en', languageTag: 'en', nativeName: 'English' }
];

const ENGLISH_TRANSLATIONS = {
  'sharedRegistration.title': "Create your account",
  'sharedRegistration.description': "Create a new Member account using the shared invitation. Your email is not independently verified.",
  'sharedRegistration.checking': "Checking the current sign-in session…",
  'sharedRegistration.signedIn': "An account is already signed in. Sign out before opening the invitation again.",
  'sharedRegistration.created': "Your account is ready.",
  'sharedRegistration.workspaces': "Open workspaces",
  'sharedRegistration.unavailable': "This registration link is incomplete or unavailable.",
  'sharedRegistration.uncertain': "Registration could not be fully confirmed. Sign in with the account you entered before retrying.",
  'sharedRegistration.signIn': "Sign in",
  'sharedRegistration.name': "Display name",
  'sharedRegistration.email': "Email address",
  'sharedRegistration.password': "Password (at least 8 characters)",
  'sharedRegistration.confirmPassword': "Confirm password",
  'sharedRegistration.rejected': "Registration was not accepted. Check the account details or ask for a current link.",
  'sharedRegistration.submit': "Create account",
  'sharedRegistration.submitting': "Creating account…",
  'sharedRegistration.manage': "Shared registration links",
  'sharedRegistration.manageDescription': "Create one link for multiple new Member accounts. The same URL can be distributed to recipients.",
  'sharedRegistration.working': "Waiting for the server…",
  'sharedRegistration.refreshRequired': "The current result is unavailable or uncertain. Refresh before issuing or changing another link.",
  'sharedRegistration.refresh': "Refresh links",
  'sharedRegistration.keepLink': "This URL is displayed only now. Copy it before dismissing the response.",
  'sharedRegistration.link': "Registration URL",
  'sharedRegistration.qr': "Shared registration QR code",
  'sharedRegistration.downloadQr': "Download QR code",
  'sharedRegistration.copied': "Copied",
  'sharedRegistration.copy': "Copy URL",
  'sharedRegistration.dismiss': "Dismiss link",
  'sharedRegistration.confirmRevoke': "Revoke this link? Existing accounts remain active, but new registration will stop.",
  'sharedRegistration.revoke': "Revoke",
  'sharedRegistration.cancel': "Cancel",
  'sharedRegistration.edit': "Edit settings",
  'sharedRegistration.issue': "Issue shared link",
  'sharedRegistration.limit': "Maximum registrations (1–500)",
  'sharedRegistration.days': "Validity from now (1–30 days)",
  'sharedRegistration.enableOwnSurveyAuthoring': "Allow new members to create and publish their own surveys",
  'sharedRegistration.ownSurveyAuthoringHelp': "Applies to future registrations in this workspace. Existing members keep their access when you turn this off.",
  'sharedRegistration.ownSurveyAuthoringEnabled': "New members can author their own surveys",
  'sharedRegistration.save': "Save settings",
  'sharedRegistration.issuedLinks': "Issued links",
  'sharedRegistration.empty': "No links on this page.",
  'sharedRegistration.count': "Registered: {{used}} / {{limit}}",
  'sharedRegistration.expiry': "Expires: {{date}}",
  'sharedRegistration.revoked': "Revoked",
  'sharedRegistration.expired': "Expired",
  'sharedRegistration.previous': "Previous page",
  'sharedRegistration.next': "Next page",
  'admission.manage.title': 'Workspace membership admission',
  'admission.manage.refresh': 'Refresh admission',
  'admission.manage.loading': 'Loading current admission data…',
  'admission.manage.uncertain': 'The command result could not be confirmed. Refresh before trying another operation.',
  'admission.manage.confirmed': 'The server confirmed the command.',
  'admission.manage.unavailable': 'Admission management is unavailable.',
  'admission.manage.dismissBeforeMore': 'Dismiss the creation-only share before another management action.',
  'admission.manage.links': 'Issued links',
  'admission.manage.empty': 'No links on this page.',
  'admission.manage.capacity': 'Requests: {{used}} / {{limit}}',
  'admission.manage.expiry': 'Expires: {{date}}',
  'admission.manage.revoked': 'Revoked',
  'admission.manage.revoke': 'Revoke link',
  'admission.manage.confirmRevoke': 'Revoke this link? New membership requests will no longer be accepted.',
  'admission.manage.nextLinks': 'Next links',
  'admission.manage.nextRequests': 'Next requests',
  'admission.manage.unknownApplicant': 'Unavailable applicant name',
  'admission.share.title': 'Workspace join link',
  'admission.share.description': 'Recipients must request membership. A current workspace administrator must review each request.',
  'admission.share.unavailable': 'Link issuance is not available.',
  'admission.share.settings': 'Link settings',
  'admission.share.maximum': 'Maximum requests',
  'admission.share.days': 'Valid for (days)',
  'admission.share.role': 'Proposed role: Member. Manual approval required.',
  'admission.share.issue': 'Request link issuance',
  'admission.share.issuing': 'Requesting link issuance…',
  'admission.share.issued': 'Issued join link',
  'admission.share.qr': 'Issued link and QR code',
  'admission.share.keep': 'Keep this response only as long as needed. Revoke the link if it should no longer accept requests.',
  'admission.share.qrAlt': 'Workspace membership request QR code',
  'admission.share.link': 'Join link',
  'admission.share.details': 'Expires: {{date}} · Maximum requests: {{count}}',
  'admission.share.copy': 'Copy link',
  'admission.share.dismiss': 'Dismiss link',
  'admission.share.expired': 'This issued link is no longer available.',
  'admission.share.copied': 'Link copied. It allows a request, not automatic membership.',
  'admission.share.copyFailed': 'Copy unavailable. Select the displayed link to copy it manually.',
  'admission.request.title': 'Request workspace membership',
  'admission.request.signIn': 'Sign in through the organization’s approved account flow before requesting membership.',
  'admission.request.identity': 'Your organization must verify your identity before you can request membership.',
  'admission.request.eligible': 'A workspace administrator will review your request. Sending a request does not grant access.',
  'admission.request.confirm': 'I want to request membership in this workspace.',
  'admission.request.submit': 'Submit request',
  'admission.request.pending': 'Your membership request is awaiting review.',
  'admission.request.approved': 'Your request was approved. Workspace access is checked separately.',
  'admission.request.rejected': 'Your request was not approved.',
  'admission.request.unavailable': 'This admission request is unavailable.',
  'admission.request.waiting': 'Waiting for the current request result.',
  'admission.review.title': 'Membership requests',
  'admission.review.unavailable': 'Request review is not available.',
  'admission.review.description': 'Review the current page. Approval is a decision, not confirmation that membership has been provisioned.',
  'admission.review.refresh': 'Refresh requests',
  'admission.review.processing': 'Processing review…',
  'admission.review.empty': 'No requests on this page.',
  'admission.review.selectPage': 'Select reviewable requests on this page',
  'admission.review.clear': 'Clear selection',
  'admission.review.selected': '{{count}} selected',
  'admission.review.pending': 'Pending',
  'admission.review.approved': 'Approved',
  'admission.review.rejected': 'Rejected',
  'admission.review.requested': 'Requested: {{date}}',
  'admission.review.until': 'Review until: {{date}}',
  'admission.review.approve': 'Approve selected',
  'admission.review.reject': 'Reject selected',
  'admission.review.noPage': 'No current authorized request page is available.',
  'admission.review.confirmApprove': 'Confirm approval',
  'admission.review.confirmReject': 'Confirm rejection',
  'admission.review.confirmDescription': 'Review the {{count}} selected requests before submitting this decision.',
  'admission.review.submit': 'Submit decision',
  'admission.review.refreshRequired': 'Refresh requests before making another decision.',
  'admission.review.staleSelection': 'Selection is no longer current. Refresh the requests and select again.',
  'admission.review.expiredSelection': 'A selected request is no longer reviewable. Refresh and select again.',
  'admission.review.waiting': 'Review requested. Waiting for authoritative results.',
  ...SHELL_ENGLISH_MESSAGES,
  'account.eyebrow': 'Account',
  'account.loading': 'Loading account information…',
  'account.loadErrorTitle': 'Could not load your account',
  'account.loadErrorMessage': 'Your account information could not be loaded.',
  'account.permissionDenied': 'You do not have permission to view account information.',
  'account.profile': 'Profile',
  'account.email': 'Email',
  'account.emailUnavailable': 'No email address is available.',
  'account.status': 'Status',
  'account.role': 'Role',
  'account.tenant': 'Tenant',
  'account.workspace': 'Workspace',
  'account.status.active': 'Active',
  'account.status.disabled': 'Disabled',
  'account.status.deleted': 'Deleted',
  'account.status.activeMessage': 'This account is active.',
  'account.status.disabledMessage': 'This account is disabled.',
  'account.status.deletedMessage': 'This account is deleted.',
  'language.eyebrow': 'Preferences',
  'language.title': 'Language',
  'language.label': 'Display language',
  'language.description': 'Changes apply immediately and are saved in this browser.',
  'language.saved': 'Display language saved.',
  'password.eyebrow': 'Password',
  'password.title': 'Change password',
  'password.success': 'Password changed.',
  'password.failure': 'Password change failed. Check the current password and try again.',
  'password.pending': 'Changing password…',
  'password.current': 'Current password',
  'password.new': 'New password',
  'password.confirm': 'Confirm new password',
  'password.submit': 'Change password',
  'password.submitting': 'Changing…',
  'password.currentRequired': 'Enter your current password.',
  'password.newRequired': 'Enter a new password.',
  'password.confirmRequired': 'Confirm your new password.',
  'password.mismatch': 'The new passwords do not match.',
  'sessions.eyebrow': 'Sessions',
  'sessions.title': 'Sessions',
  'sessions.empty': 'There are no sessions to display.',
  'sessions.current': 'Current session',
  'sessions.created': 'Created',
  'sessions.lastUsed': 'Last used',
  'sessions.revoke': 'Revoke this session',
  'sessions.revokeUnavailable': 'This session cannot be revoked.',
  'notifications.eyebrow': 'Current Workspace',
  'notifications.title': 'Task notification timing',
  'notifications.refresh': 'Refresh',
  'notifications.idle': 'Choose an active Workspace to view this preference.',
  'notifications.loading': 'Loading the current Workspace preference…',
  'notifications.timezone': 'Workspace timezone:',
  'notifications.digestTime': 'Daily task deadline digest time',
  'notifications.inherit': 'Use Workspace default (effective {{time}})',
  'notifications.savedValue': 'The saved value is {{value}}. Times are evaluated in the Workspace timezone.',
  'notifications.inherited': 'inherited',
  'notifications.saving': 'Saving preference…',
  'shell.skipToMain': 'Skip to main content',
  'shell.workspaceNavigation': 'Workspace navigation',
  'shell.mainContent': 'Main content',
  'shell.mobileNavigation': 'Mobile navigation',
  'shell.mobileControls': 'Mobile workspace controls',
  'shell.openNavigation': 'Open navigation menu',
  'shell.closeNavigation': 'Close navigation menu',
  'shell.workspaceNotSelected': 'No Workspace selected',
  'shell.accountSwitcher': 'Account switcher',
  'shell.signedInUsers': 'Signed-in users',
  'topBar.primaryHeader': 'Primary workspace header',
  'topBar.workspace': 'Workspace',
  'topBar.selectWorkspace': 'Select a Workspace',
  'topBar.loadingWorkspaces': 'Loading Workspaces',
  'topBar.chooseWorkspace': 'Choose a Workspace to continue',
  'topBar.workspaceUnavailable': 'Workspace unavailable',
  'topBar.workspaceNotSelected': 'Workspace not selected',
  'topBar.researchStatus': 'Research status',
  'topBar.research': 'Research',
  'topBar.running': 'Running',
  'topBar.needsReview': 'Needs review',
  'topBar.statusUnavailable': 'Status unavailable',
  'topBar.sessionExpired': 'Session expired',
  'topBar.workspaceActions': 'Workspace actions',
  'topBar.members': 'Members',
  'topBar.memberPreview': 'Workspace member preview',
  'topBar.external': 'External',
  'topBar.manageSharing': 'Manage workspace sharing',
  'topBar.sharingDetails': 'Workspace sharing details',
  'topBar.globalActions': 'Global actions',
  'topBar.utilities': 'Search and actions',
  'topBar.notifications': 'Notifications',
  'topBar.closeNotifications': 'Close notifications',
  'topBar.account': 'Account',
  'topBar.logout': 'Logout',
  'topBar.loggingOut': 'Logging out',
  'featureMenu.menu': 'Menu',
  'featureMenu.main': 'Main',
  'featureMenu.pinned': 'Pinned',
  'featureMenu.pinnedNavigation': 'Pinned navigation',
  'featureMenu.showMenu': 'Show menu',
  'featureMenu.hideMenu': 'Hide menu',
  'featureMenu.showPinned': 'Show pinned items',
  'featureMenu.hidePinned': 'Hide pinned items',
  'featureMenu.noPinned': 'No pinned items yet.',
  'featureMenu.moveUp': 'Move {{item}} up',
  'featureMenu.moveDown': 'Move {{item}} down',
  'featureMenu.pinPrefix': 'Pinned: {{item}}',
  'nav.workspaces': 'Workspaces',
  'nav.messages': 'Messages',
  'nav.dm': 'DM',
  'nav.teams': 'Teams',
  'nav.announcements': 'Announcements',
  'nav.files': 'Files',
  'nav.forms': 'Forms',
  'nav.drafts': 'Local drafts',
  'nav.account': 'Account',
  'nav.audit': 'Audit',
  'nav.invites': 'Invites',
  'nav.projects': 'Projects',
  'nav.my-tasks': 'My Tasks',
  'login.eyebrow': 'Account',
  'login.title': 'Sign in',
  'login.email': 'Email address',
  'login.emailRequired': 'Enter your email address.',
  'login.emailInvalid': 'Enter a valid email address.',
  'login.password': 'Password',
  'login.passwordRequired': 'Enter your password.',
  'login.submit': 'Sign in',
  'login.submitting': 'Signing in…',
  'login.failure': 'The email address or password is incorrect.',
  'common.cancel': 'Cancel',
  'common.close': 'Close',
  'common.confirm': 'Confirm',
  'common.working': 'Working…',
  'common.retry': 'Retry',
  'common.removeFilter': 'Remove filter {{label}}: {{value}}',
  'grid.loading': 'Loading {{label}}.',
  'grid.permissionDenied': 'Permission denied.',
  'grid.empty': 'No rows are available.',
  'grid.pageLimit': 'max {{count}}',
  'grid.noActions': 'No actions',
  'grid.loadError': 'The data grid could not be loaded. Disable the rollout flag to use the retained fallback.',
  'api.requestFailed': 'The request could not be completed.',
  'api.authenticationRequired': 'Authentication is required.',
  'api.permissionDenied': 'You do not have permission to perform this action.',
  'api.notFound': 'The requested resource was not found.',
  'api.conflict': 'The request conflicts with the current server state.',
  'api.rateLimited': 'Too many requests. Please try again later.',
  'api.serverError': 'An unexpected server error occurred.',
  'files.upload.ariaLabel': 'Upload files',
  'files.upload.title': 'Upload files',
  'files.upload.prompt': 'Drop files here or choose them from this device. File policy is enforced by the backend.',
  'files.upload.limit': 'Maximum {{size}}. Files are uploaded only after the backend accepts them.',
  'files.upload.disabled': 'Upload unavailable',
  'files.upload.choose': 'Choose files',
  'files.upload.queue': 'Upload queue',
  'files.upload.pending': 'Pending',
  'files.upload.uploading': 'Uploading',
  'files.upload.succeeded': 'Uploaded',
  'files.upload.failed': 'Failed',
  'files.upload.cancelled': 'Cancelled',
  'files.upload.cancel': 'Cancel',
  'files.upload.select': 'Select a file to upload to the backend.',
  'files.upload.unavailable': 'Workspace context is required before upload.',
  'files.upload.loading': 'Loading files from backend.',
  'files.upload.emptyFile': 'Select a non-empty file.',
  'files.upload.progress': 'Uploading file to backend.',
  'files.upload.accepted': 'Upload accepted by backend.',
  'files.upload.cancelledMessage': 'Upload cancelled locally.',
  'files.scan.pending': 'Scan pending',
  'files.scan.allowed': 'Allowed',
  'files.scan.blocked': 'Blocked',
  'files.scan.unavailable': 'Scan unavailable',
  'files.type.pdf': 'PDF',
  'files.type.text': 'Text',
  'files.type.image': 'Image',
  'files.type.video': 'Video',
  'files.type.audio': 'Audio',
  'files.type.archive': 'Archive',
  'files.type.document': 'Document',
  'files.type.spreadsheet': 'Spreadsheet',
  'files.type.other': 'Other',
  'files.actions.download': 'Download',
  'files.details.unavailable': 'Unavailable',
  'files.task.title': 'Task files',
  'files.task.fileMetadata': '{{type}} · {{size}}',
  'files.task.scan': 'Scan: {{status}}',
  'files.task.access': 'Access: {{status}}',
  'files.task.access.available': 'Available',
  'files.task.access.missing': 'File unavailable',
  'files.task.access.quarantined': 'Quarantined',
  'files.task.access.scanPending': 'Waiting for scan',
  'files.task.access.revoked': 'Access revoked',
  'files.task.access.unavailable': 'Unavailable',
  'files.task.downloadNotGranted': 'You can open this file, but you do not have permission to download it.',
  'files.task.openUnavailable': 'This file cannot be opened or downloaded.',
  'files.task.removeAssociation': 'Remove from task',
  'files.task.empty': 'No files are associated with this task.',
  'files.task.loadEligible': 'Choose workspace files',
  'files.task.loadingEligible': 'Loading workspace files…',
  'files.task.noEligible': 'There are no eligible workspace files.',
  'files.task.pickerDisabled': 'Choose a clean, authorized workspace file to associate.',
  'files.task.loadMore': 'Load more files',
  'files.task.associate': 'Add selected file to task',
  'files.task.error': 'Could not update task files.',
} as const;

type BaseTranslationKey = keyof typeof ENGLISH_TRANSLATIONS;

export type TranslationKey = BaseTranslationKey
  | keyof typeof PROJECTS_ENGLISH_MESSAGES
  | keyof typeof MESSAGING_ENGLISH_MESSAGES
  | keyof typeof PROJECT_EXECUTION_ENGLISH_MESSAGES
  | keyof typeof PROJECT_FEEDBACK_ENGLISH_MESSAGES
  | keyof typeof FILES_ENGLISH_MESSAGES;

const JAPANESE_TRANSLATIONS: Record<BaseTranslationKey, string> = {
  'sharedRegistration.title': "アカウントを作成",
  'sharedRegistration.description': "共通招待リンクから新規メンバーアカウントを作成します。メールアドレスの本人確認は行われません。",
  'sharedRegistration.checking': "ログイン状態を確認中…",
  'sharedRegistration.signedIn': "すでにログインしています。ログアウトしてから招待リンクを開き直してください。",
  'sharedRegistration.created': "アカウントの登録が完了しました。",
  'sharedRegistration.workspaces': "ワークスペースを開く",
  'sharedRegistration.unavailable': "招待リンクが無効または不完全です。",
  'sharedRegistration.uncertain': "登録結果を完全には確認できませんでした。再登録する前に、入力したアカウントでログインをお試しください。",
  'sharedRegistration.signIn': "ログイン",
  'sharedRegistration.name': "表示名",
  'sharedRegistration.email': "メールアドレス",
  'sharedRegistration.password': "パスワード（8文字以上）",
  'sharedRegistration.confirmPassword': "パスワードの確認",
  'sharedRegistration.rejected': "登録が受理されませんでした。入力内容または招待リンクを確認してください。",
  'sharedRegistration.submit': "アカウントを作成",
  'sharedRegistration.submitting': "登録中…",
  'sharedRegistration.manage': "共通招待リンク",
  'sharedRegistration.manageDescription': "複数人が新規メンバー登録できる共通リンクを発行します。同じURLを参加者に配布できます。",
  'sharedRegistration.working': "サーバーの応答を待っています…",
  'sharedRegistration.refreshRequired': "現在の結果を確認できません。新たに発行・変更する前に再取得してください。",
  'sharedRegistration.refresh': "リンクを再取得",
  'sharedRegistration.keepLink': "URLは発行直後のみ表示されます。閉じる前にコピーしてください。",
  'sharedRegistration.link': "登録URL",
  'sharedRegistration.qr': "共通招待リンクのQRコード",
  'sharedRegistration.downloadQr': "QRコードを保存",
  'sharedRegistration.copied': "コピー済み",
  'sharedRegistration.copy': "URLをコピー",
  'sharedRegistration.dismiss': "リンクを閉じる",
  'sharedRegistration.confirmRevoke': "リンクを失効しますか？登録済みアカウントは維持され、新規登録のみ停止します。",
  'sharedRegistration.revoke': "失効",
  'sharedRegistration.cancel': "キャンセル",
  'sharedRegistration.edit': "設定変更",
  'sharedRegistration.issue': "共通リンクを発行",
  'sharedRegistration.limit': "最大登録人数（1〜500人）",
  'sharedRegistration.days': "現在からの有効期間（1〜30日）",
  'sharedRegistration.enableOwnSurveyAuthoring': "新規メンバーが自分のアンケートを作成・公開できるようにする",
  'sharedRegistration.ownSurveyAuthoringHelp': "このワークスペースで今後登録するメンバーに適用されます。オフにしても登録済みのメンバーの権限は維持されます。",
  'sharedRegistration.ownSurveyAuthoringEnabled': "新規メンバーによるアンケート作成を許可",
  'sharedRegistration.save': "設定を保存",
  'sharedRegistration.issuedLinks': "発行済みリンク",
  'sharedRegistration.empty': "このページにリンクはありません。",
  'sharedRegistration.count': "登録人数：{{used}} / {{limit}}",
  'sharedRegistration.expiry': "有効期限：{{date}}",
  'sharedRegistration.revoked': "失効済み",
  'sharedRegistration.expired': "期限切れ",
  'sharedRegistration.previous': "前のページ",
  'sharedRegistration.next': "次のページ",
  'admission.manage.title': 'ワークスペース参加管理',
  'admission.manage.refresh': '参加管理を更新',
  'admission.manage.loading': '参加管理情報を読み込み中…',
  'admission.manage.uncertain': '操作結果を確認できませんでした。再操作する前に一覧を更新してください。',
  'admission.manage.confirmed': 'サーバーが操作の完了を確認しました。',
  'admission.manage.unavailable': '参加管理を利用できません。',
  'admission.manage.dismissBeforeMore': '別の管理操作を行う前に、発行済みリンクの表示を閉じてください。',
  'admission.manage.links': '発行済みリンク一覧',
  'admission.manage.empty': 'このページにリンクはありません。',
  'admission.manage.capacity': '申請件数：{{used}} / {{limit}}',
  'admission.manage.expiry': '有効期限：{{date}}',
  'admission.manage.revoked': '失効済み',
  'admission.manage.revoke': 'リンクを失効',
  'admission.manage.confirmRevoke': 'このリンクを失効しますか？新規参加申請の受付が終了します。',
  'admission.manage.nextLinks': '次のリンク一覧',
  'admission.manage.nextRequests': '次の申請一覧',
  'admission.manage.unknownApplicant': '申請者名を表示できません',
  'admission.share.title': 'ワークスペース参加リンク',
  'admission.share.description': '受信者は参加申請が必要です。管理者が申請を審査します。',
  'admission.share.unavailable': '参加リンクを発行できません。',
  'admission.share.settings': 'リンク設定',
  'admission.share.maximum': '最大申請件数',
  'admission.share.days': '有効期間（日）',
  'admission.share.role': '付与予定の権限：メンバー。手動承認が必要です。',
  'admission.share.issue': 'リンクを発行',
  'admission.share.issuing': 'リンク発行中…',
  'admission.share.issued': '発行済み参加リンク',
  'admission.share.qr': '発行済みリンク・QRコード',
  'admission.share.keep': '必要な間だけ表示してください。申請受付を終了する場合はリンクを失効してください。',
  'admission.share.qrAlt': 'ワークスペース参加申請用QRコード',
  'admission.share.link': '参加リンク',
  'admission.share.details': '有効期限：{{date}}・最大申請件数：{{count}}',
  'admission.share.copy': 'リンクをコピー',
  'admission.share.dismiss': 'リンク表示を閉じる',
  'admission.share.expired': 'この発行済みリンクは表示できなくなりました。',
  'admission.share.copied': 'リンクをコピーしました。このリンクは自動参加ではなく、参加申請に使用します。',
  'admission.share.copyFailed': 'コピーできません。表示されたリンクを選択してコピーしてください。',
  'admission.request.title': 'ワークスペースへの参加申請',
  'admission.request.signIn': '参加を申請するには、組織が指定する方法でサインインしてください。',
  'admission.request.identity': '参加申請には組織による本人確認が必要です。',
  'admission.request.eligible': '管理者が参加申請を審査します。申請しただけではアクセス権は付与されません。',
  'admission.request.confirm': 'このワークスペースへの参加を申請します。',
  'admission.request.submit': '申請する',
  'admission.request.pending': '参加申請は審査待ちです。',
  'admission.request.approved': '参加申請が承認されました。アクセス権は別途確認されます。',
  'admission.request.rejected': '参加申請は承認されませんでした。',
  'admission.request.unavailable': 'この参加申請は利用できません。',
  'admission.request.waiting': '申請結果を確認中です。',
  'admission.review.title': '参加申請一覧',
  'admission.review.unavailable': '申請の審査は利用できません。',
  'admission.review.description': '表示中の申請を審査します。承認は審査結果であり、所属付与の完了を意味しません。',
  'admission.review.refresh': '申請一覧を更新',
  'admission.review.processing': '審査処理中…',
  'admission.review.empty': 'このページに申請はありません。',
  'admission.review.selectPage': 'このページの審査可能な申請を選択',
  'admission.review.clear': '選択を解除',
  'admission.review.selected': '{{count}}件選択中',
  'admission.review.pending': '審査待ち',
  'admission.review.approved': '承認済み',
  'admission.review.rejected': '拒否済み',
  'admission.review.requested': '申請日時：{{date}}',
  'admission.review.until': '審査期限：{{date}}',
  'admission.review.approve': '選択した申請を承認',
  'admission.review.reject': '選択した申請を拒否',
  'admission.review.noPage': '現在閲覧できる申請一覧がありません。',
  'admission.review.confirmApprove': '承認の確認',
  'admission.review.confirmReject': '拒否の確認',
  'admission.review.confirmDescription': '審査結果を送信する前に、選択した{{count}}件の申請を確認してください。',
  'admission.review.submit': '審査結果を送信',
  'admission.review.refreshRequired': '次の審査の前に申請一覧を更新してください。',
  'admission.review.staleSelection': '選択内容が最新ではありません。一覧を更新して選び直してください。',
  'admission.review.expiredSelection': '選択した申請の一部を審査できなくなりました。一覧を更新して選び直してください。',
  'admission.review.waiting': '審査を送信しました。確定した結果を確認中です。',
  ...SHELL_JAPANESE_MESSAGES,
  'account.eyebrow': 'アカウント',
  'account.loading': 'アカウント情報を読み込み中…',
  'account.loadErrorTitle': 'アカウントを読み込めませんでした',
  'account.loadErrorMessage': 'アカウント情報を読み込めませんでした。',
  'account.permissionDenied': 'アカウント情報を表示する権限がありません。',
  'account.profile': 'プロフィール',
  'account.email': 'メール',
  'account.emailUnavailable': '表示できるメールはありません',
  'account.status': '状態',
  'account.role': 'ロール',
  'account.tenant': 'テナント',
  'account.workspace': 'ワークスペース',
  'account.status.active': '有効',
  'account.status.disabled': '無効',
  'account.status.deleted': '削除済み',
  'account.status.activeMessage': 'このアカウントは有効です。',
  'account.status.disabledMessage': 'このアカウントは無効です。',
  'account.status.deletedMessage': 'このアカウントは削除済みです。',
  'language.eyebrow': '設定',
  'language.title': '言語',
  'language.label': '表示言語',
  'language.description': '変更はすぐに反映され、このブラウザーに保存されます。',
  'language.saved': '表示言語を保存しました。',
  'password.eyebrow': 'パスワード',
  'password.title': 'パスワードを変更',
  'password.success': 'パスワードを変更しました。',
  'password.failure': 'パスワードを変更できませんでした。現在のパスワードを確認して、もう一度お試しください。',
  'password.pending': 'パスワードを変更中…',
  'password.current': '現在のパスワード',
  'password.new': '新しいパスワード',
  'password.confirm': '新しいパスワード（確認）',
  'password.submit': 'パスワードを変更',
  'password.submitting': '変更中…',
  'password.currentRequired': '現在のパスワードを入力してください。',
  'password.newRequired': '新しいパスワードを入力してください。',
  'password.confirmRequired': '確認用パスワードを入力してください。',
  'password.mismatch': '新しいパスワードが一致しません。',
  'sessions.eyebrow': 'セッション',
  'sessions.title': 'セッション',
  'sessions.empty': '表示できるセッションはありません。',
  'sessions.current': '現在のセッション',
  'sessions.created': '作成日',
  'sessions.lastUsed': '最終利用',
  'sessions.revoke': 'このセッションを取り消す',
  'sessions.revokeUnavailable': 'このセッションは取り消せません。',
  'notifications.eyebrow': '現在のワークスペース',
  'notifications.title': 'タスク通知の時刻',
  'notifications.refresh': '更新',
  'notifications.idle': 'この設定を表示するには、アクティブなワークスペースを選択してください。',
  'notifications.loading': '現在のワークスペース設定を読み込み中…',
  'notifications.timezone': 'ワークスペースのタイムゾーン:',
  'notifications.digestTime': '毎日のタスク期限ダイジェスト時刻',
  'notifications.inherit': 'ワークスペースの既定値を使用（有効値: {{time}}）',
  'notifications.savedValue': '保存済みの値は {{value}} です。時刻はワークスペースのタイムゾーンで評価されます。',
  'notifications.inherited': '継承',
  'notifications.saving': '設定を保存中…',
  'shell.skipToMain': 'メインコンテンツへ移動',
  'shell.workspaceNavigation': 'ワークスペース ナビゲーション',
  'shell.mainContent': 'メインコンテンツ',
  'shell.mobileNavigation': 'モバイルナビゲーション',
  'shell.mobileControls': 'モバイルのワークスペース操作',
  'shell.openNavigation': 'ナビゲーションメニューを開く',
  'shell.closeNavigation': 'ナビゲーションメニューを閉じる',
  'shell.workspaceNotSelected': 'ワークスペース未選択',
  'shell.accountSwitcher': 'アカウント切り替え',
  'shell.signedInUsers': 'ログイン中のユーザー',
  'topBar.primaryHeader': 'ワークスペースのヘッダー',
  'topBar.workspace': 'ワークスペース',
  'topBar.selectWorkspace': 'ワークスペースを選択',
  'topBar.loadingWorkspaces': 'ワークスペースを読み込み中',
  'topBar.chooseWorkspace': '続行するにはワークスペースを選択してください',
  'topBar.workspaceUnavailable': 'ワークスペースを利用できません',
  'topBar.workspaceNotSelected': 'ワークスペース未選択',
  'topBar.researchStatus': '研究の状況',
  'topBar.research': '研究',
  'topBar.running': '進行中',
  'topBar.needsReview': '要レビュー',
  'topBar.statusUnavailable': '状況を取得できません',
  'topBar.sessionExpired': 'セッションの有効期限が切れました',
  'topBar.workspaceActions': 'ワークスペースの操作',
  'topBar.members': 'メンバー',
  'topBar.memberPreview': 'ワークスペースメンバーのプレビュー',
  'topBar.external': 'External',
  'topBar.manageSharing': 'ワークスペース共有を管理',
  'topBar.sharingDetails': 'ワークスペース共有の詳細',
  'topBar.globalActions': '共通の操作',
  'topBar.utilities': '検索と操作',
  'topBar.notifications': '通知',
  'topBar.closeNotifications': '通知を閉じる',
  'topBar.account': 'アカウント',
  'topBar.logout': 'ログアウト',
  'topBar.loggingOut': 'ログアウト中',
  'featureMenu.menu': 'メニュー',
  'featureMenu.main': 'メイン',
  'featureMenu.pinned': 'ピン留め',
  'featureMenu.pinnedNavigation': 'ピン留めしたナビゲーション',
  'featureMenu.showMenu': 'メニューを開く',
  'featureMenu.hideMenu': 'メニューを閉じる',
  'featureMenu.showPinned': 'ピン留めを表示',
  'featureMenu.hidePinned': 'ピン留めを非表示',
  'featureMenu.noPinned': 'ピン留めした項目はありません。',
  'featureMenu.moveUp': '{{item}}を上へ移動',
  'featureMenu.moveDown': '{{item}}を下へ移動',
  'featureMenu.pinPrefix': 'ピン留め: {{item}}',
  'nav.workspaces': 'ワークスペース',
  'nav.messages': 'メッセージ',
  'nav.dm': 'DM',
  'nav.teams': 'チーム',
  'nav.announcements': 'お知らせ',
  'nav.files': 'ファイル',
  'nav.forms': 'フォーム',
  'nav.drafts': 'ローカルの下書き',
  'nav.account': 'アカウント',
  'nav.audit': '監査',
  'nav.invites': '招待',
  'nav.projects': 'プロジェクト',
  'nav.my-tasks': '自分のタスク',
  'login.eyebrow': 'アカウント',
  'login.title': 'ログイン',
  'login.email': 'メールアドレス',
  'login.emailRequired': 'メールアドレスを入力してください。',
  'login.emailInvalid': '有効なメールアドレスを入力してください。',
  'login.password': 'パスワード',
  'login.passwordRequired': 'パスワードを入力してください。',
  'login.submit': 'ログイン',
  'login.submitting': 'ログイン中…',
  'login.failure': 'メールアドレスまたはパスワードを確認してください。',
  'common.cancel': 'キャンセル',
  'common.close': '閉じる',
  'common.confirm': '確認',
  'common.working': '処理中…',
  'common.retry': '再試行',
  'common.removeFilter': 'フィルターを削除: {{label}}: {{value}}',
  'grid.loading': '{{label}}を読み込み中です。',
  'grid.permissionDenied': '権限がありません。',
  'grid.empty': '表示する行がありません。',
  'grid.pageLimit': '最大 {{count}} 件',
  'grid.noActions': '操作はありません',
  'grid.loadError': 'データグリッドを読み込めませんでした。既存の表示方式を使用するには、ロールアウト設定を無効にしてください。',
  'api.requestFailed': 'リクエストを完了できませんでした。',
  'api.authenticationRequired': '認証が必要です。',
  'api.permissionDenied': 'この操作を行う権限がありません。',
  'api.notFound': '対象の情報が見つかりませんでした。',
  'api.conflict': 'サーバー上の現在の状態と競合しています。',
  'api.rateLimited': 'リクエストが多すぎます。しばらくしてからもう一度お試しください。',
  'api.serverError': '予期しないサーバーエラーが発生しました。',
  'files.upload.ariaLabel': 'ファイルをアップロード',
  'files.upload.title': 'ファイルをアップロード',
  'files.upload.prompt': 'ここにファイルをドロップするか、このデバイスから選択してください。ファイルのポリシーはサーバー側で適用されます。',
  'files.upload.limit': '上限 {{size}}。サーバーで受け付けられたファイルのみアップロードされます。',
  'files.upload.disabled': 'アップロードできません',
  'files.upload.choose': 'ファイルを選択',
  'files.upload.queue': 'アップロード待ち',
  'files.upload.pending': '待機中',
  'files.upload.uploading': 'アップロード中',
  'files.upload.succeeded': 'アップロード済み',
  'files.upload.failed': '失敗',
  'files.upload.cancelled': 'キャンセル済み',
  'files.upload.cancel': 'キャンセル',
  'files.upload.select': 'アップロードするファイルを選択してください。',
  'files.upload.unavailable': 'ファイルをアップロードするにはワークスペースを選択してください。',
  'files.upload.loading': 'ファイルを読み込み中です。',
  'files.upload.emptyFile': '空ではないファイルを選択してください。',
  'files.upload.progress': 'ファイルをアップロード中です。',
  'files.upload.accepted': 'ファイルをアップロードしました。',
  'files.upload.cancelledMessage': 'アップロードをキャンセルしました。',
  'files.scan.pending': 'スキャン待ち',
  'files.scan.allowed': '利用可',
  'files.scan.blocked': 'ブロック済み',
  'files.scan.unavailable': 'スキャンの状態を取得できません',
  'files.type.pdf': 'PDF',
  'files.type.text': 'テキスト',
  'files.type.image': '画像',
  'files.type.video': '動画',
  'files.type.audio': '音声',
  'files.type.archive': 'アーカイブ',
  'files.type.document': '文書',
  'files.type.spreadsheet': '表計算ファイル',
  'files.type.other': 'その他',
  'files.actions.download': 'ダウンロード',
  'files.details.unavailable': '利用できません',
  'files.task.title': 'タスクのファイル',
  'files.task.fileMetadata': '{{type}}・{{size}}',
  'files.task.scan': 'スキャン: {{status}}',
  'files.task.access': 'アクセス: {{status}}',
  'files.task.access.available': '利用可',
  'files.task.access.missing': 'ファイルを利用できません',
  'files.task.access.quarantined': '隔離済み',
  'files.task.access.scanPending': 'スキャン待ち',
  'files.task.access.revoked': 'アクセス権がありません',
  'files.task.access.unavailable': '状態を取得できません',
  'files.task.downloadNotGranted': 'このファイルは開けますが、ダウンロードする権限がありません。',
  'files.task.openUnavailable': 'このファイルは開くこともダウンロードすることもできません。',
  'files.task.removeAssociation': 'タスクから外す',
  'files.task.empty': 'このタスクに関連付けられたファイルはありません。',
  'files.task.loadEligible': 'ワークスペースのファイルを選択',
  'files.task.loadingEligible': 'ワークスペースのファイルを読み込み中…',
  'files.task.noEligible': '関連付け可能なワークスペースのファイルはありません。',
  'files.task.pickerDisabled': '関連付けるには、スキャン済みで権限のあるワークスペースファイルを選択してください。',
  'files.task.loadMore': 'さらに読み込む',
  'files.task.associate': '選択したファイルをタスクに追加',
  'files.task.error': 'タスクのファイルを更新できませんでした。',
};

const TRANSLATIONS: Record<AppLocale, Readonly<Partial<Record<TranslationKey, string>>>> = {
  en: ENGLISH_TRANSLATIONS,
  ja: JAPANESE_TRANSLATIONS
};

/**
 * Keep vendor locale text beside the application translations. Syncfusion
 * components are lazy-loaded, so the adapter applies this object only when it
 * is actually rendered instead of pulling the vendor runtime into the shell.
 */
export const SYNCFUSION_JAPANESE_LOCALE = {
  ja: {
    grid: {
      EmptyRecord: '表示するレコードがありません',
      True: 'はい',
      False: 'いいえ',
      InvalidFilterMessage: 'フィルター条件が正しくありません',
      Search: '検索',
      ClearButton: 'クリア',
      FilterButton: '絞り込み',
      SelectAll: 'すべて選択',
      Blanks: '空白',
      NoResult: '一致する項目がありません',
      SortAscending: '昇順',
      SortDescending: '降順',
      ColumnMenu: '列メニュー',
      Columnchooser: '列',
      FirstPage: '最初のページ',
      LastPage: '最後のページ',
      PreviousPage: '前のページ',
      NextPage: '次のページ',
      SelectAllCheckbox: 'すべて選択',
      SelectRow: '行を選択'
    },
    pager: {
      currentPageInfo: '{0} / {1} ページ',
      totalItemsInfo: '({0} 件)',
      totalItemInfo: '({0} 件)',
      firstPageTooltip: '最初のページ',
      lastPageTooltip: '最後のページ',
      nextPageTooltip: '次のページ',
      previousPageTooltip: '前のページ',
      nextPagerTooltip: '次のページセット',
      previousPagerTooltip: '前のページセット',
      pagerDropDown: '1ページあたりの件数',
      pagerAllDropDown: 'すべての項目',
      All: 'すべて'
    }
  }
} as const;

const AG_GRID_JAPANESE_LOCALE_TEXT: Readonly<Record<string, string>> = {
  selectAll: 'すべて選択',
  selectAllSearchResults: '検索結果をすべて選択',
  searchOoo: '検索…',
  blanks: '空白',
  noRowsToShow: '表示する行がありません',
  loadingOoo: '読み込み中…',
  filterOoo: '絞り込み…',
  equals: '等しい',
  notEqual: '等しくない',
  contains: '含む',
  notContains: '含まない',
  startsWith: '次で始まる',
  endsWith: '次で終わる',
  lessThan: '未満',
  greaterThan: 'より大きい',
  lessThanOrEqual: '以下',
  greaterThanOrEqual: '以上',
  inRange: '範囲内',
  applyFilter: '適用',
  resetFilter: 'リセット',
  clearFilter: 'クリア',
  cancelFilter: 'キャンセル',
  textFilter: 'テキストフィルター',
  numberFilter: '数値フィルター',
  dateFilter: '日付フィルター',
  filterColumns: '列を絞り込み',
  columns: '列',
  filters: '絞り込み',
  page: 'ページ',
  to: '～',
  of: '/',
  firstPage: '最初のページ',
  previousPage: '前のページ',
  nextPage: '次のページ',
  lastPage: '最後のページ',
  more: 'その他',
  ariaChecked: '選択済み',
  ariaUnchecked: '未選択',
  ariaIndeterminate: '一部選択',
  ariaSelectAll: 'すべて選択',
  ariaToggleSelection: '選択を切り替え',
  ariaRowToggleSelection: '行の選択を切り替え',
  ariaRowSelectionDisabled: 'この行は選択できません',
  ariaRowSelectAll: 'すべての行を選択',
  ariaHeaderSelection: '行の選択',
  ariaRowSelect: '行を選択',
  ariaRowDeselect: '行の選択を解除',
  ariaSortableColumn: 'Enterキーを押して並べ替え',
  ariaSortableColumnWithCellSelection: 'Enterキーを押して並べ替え。Ctrl+Enterキーで列を選択',
  pageSizeSelectorLabel: '1ページあたりの件数',
  ariaPageSizeSelectorLabel: '1ページあたりの件数を選択',
  number: '数値',
  ariaLabelTooltip: 'ツールチップ',
  ariaFilterInput: 'フィルター入力',
  noMatchingRows: '一致する行がありません',
  invalidDate: '有効な日付を入力してください',
  invalidNumber: '有効な数値を入力してください'
};

@Injectable({ providedIn: 'root' })
export class I18nService {
  private readonly document = inject(DOCUMENT);
  private readonly registeredMessageCatalogs = new WeakSet<object>();
  private readonly featureMessages: Record<AppLocale, Partial<Record<TranslationKey, string>>> = { en: {}, ja: {} };
  private readonly localeState = signal<AppLocale>(readStoredLocale());

  readonly locale = this.localeState.asReadonly();
  readonly localeTag = computed(() => localeOption(this.locale()).languageTag);
  readonly localeOptions = APP_LOCALES;

  constructor() {
    effect(() => {
      const locale = this.locale();
      this.document.documentElement.lang = localeOption(locale).languageTag;
      persistLocale(locale);
    });
  }

  setLocale(locale: AppLocale): void {
    this.localeState.set(locale);
  }

  registerMessages(
    english: Readonly<Partial<Record<TranslationKey, string>>>,
    japanese: Readonly<Partial<Record<TranslationKey, string>>>,
  ): void {
    if (this.registeredMessageCatalogs.has(english)) { return; }
    this.registeredMessageCatalogs.add(english);
    Object.assign(this.featureMessages.en, english);
    Object.assign(this.featureMessages.ja, japanese);
  }

  translate(key: TranslationKey, parameters: Readonly<Record<string, string | number>> = {}): string {
    const locale = this.locale();
    return interpolate(this.featureMessages[locale][key] ?? TRANSLATIONS[locale][key] ?? key, parameters);
  }

  navigationLabel(id: string, fallback: string): string {
    const key = `nav.${id}` as TranslationKey;
    return key in ENGLISH_TRANSLATIONS ? this.translate(key) : fallback;
  }

  workStatusLabel(status: WorkStatus): string {
    return this.translate(`workStatus.${status}` as TranslationKey);
  }

  accountStatusLabel(status: 'active' | 'disabled' | 'deleted'): string {
    return this.translate(`account.status.${status}` as TranslationKey);
  }

  accountStatusMessage(status: 'active' | 'disabled' | 'deleted'): string {
    return this.translate(`account.status.${status}Message` as TranslationKey);
  }

  formatDateTime(value: Date | string | number, options: Intl.DateTimeFormatOptions = {}): string {
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat(this.localeTag(), options).format(date);
  }

  formatDateOnly(value: string, options: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', day: 'numeric' }): string {
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) {return '';}
    const date = new Date(`${value}T00:00:00.000Z`);
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {return '';}
    return new Intl.DateTimeFormat(this.localeTag(), { ...options, timeZone: 'UTC' }).format(date);
  }

  formatNumber(value: number, options: Intl.NumberFormatOptions = {}): string {
    return new Intl.NumberFormat(this.localeTag(), options).format(value);
  }

  formatFileSize(bytes: number): string {
    const safeBytes = Math.max(0, bytes);
    const divisor = safeBytes >= 1024 * 1024 ? 1024 * 1024 : 1024;
    const unit = divisor === 1024 * 1024 ? 'MB' : 'KB';
    const value = Math.max(1, Math.round(safeBytes / divisor));
    return `${this.formatNumber(value)  } ${  unit}`;
  }

  fileContentTypeLabel(contentType: string): string {
    const normalized = contentType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
    if (normalized === 'application/pdf') {return this.translate('files.type.pdf');}
    if (normalized === 'text/csv') {return this.translate('files.type.spreadsheet');}
    if (normalized.startsWith('text/')) {return this.translate('files.type.text');}
    if (normalized.startsWith('image/')) {return this.translate('files.type.image');}
    if (normalized.startsWith('video/')) {return this.translate('files.type.video');}
    if (normalized.startsWith('audio/')) {return this.translate('files.type.audio');}
    if (['application/zip', 'application/x-zip-compressed', 'application/x-7z-compressed', 'application/x-rar-compressed', 'application/gzip', 'application/x-tar'].includes(normalized)) {return this.translate('files.type.archive');}
    if (['application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/rtf', 'application/vnd.oasis.opendocument.text'].includes(normalized)) {return this.translate('files.type.document');}
    if (['application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv', 'application/vnd.oasis.opendocument.spreadsheet'].includes(normalized)) {return this.translate('files.type.spreadsheet');}
    return this.translate('files.type.other');
  }

  fileScanStatusLabel(status: 'pending' | 'allowed' | 'blocked' | 'unavailable'): string {
    return this.translate((`files.scan.${  status}`) as TranslationKey);
  }

  taskFileScanStatusLabel(status: string): string {
    const normalized = status.trim().toLowerCase();
    if (normalized === 'clean' || normalized === 'allowed') {return this.fileScanStatusLabel('allowed');}
    if (normalized === 'infected' || normalized === 'blocked') {return this.fileScanStatusLabel('blocked');}
    if (normalized === 'pending' || normalized === 'scanpending') {return this.fileScanStatusLabel('pending');}
    return this.fileScanStatusLabel('unavailable');
  }

  taskFileAccessStateLabel(accessState: string): string {
    const normalized = accessState.trim().toLowerCase();
    const key: TranslationKey = normalized === 'available'
      ? 'files.task.access.available'
      : normalized === 'missing'
        ? 'files.task.access.missing'
        : normalized === 'quarantined'
          ? 'files.task.access.quarantined'
          : normalized === 'scanpending'
            ? 'files.task.access.scanPending'
            : normalized === 'accessrevoked'
              ? 'files.task.access.revoked'
              : 'files.task.access.unavailable';
    return this.translate(key);
  }

  taskFileRestrictionLabel(restrictionCode: string | null | undefined): string | null {
    if (!restrictionCode) {return null;}
    const normalized = restrictionCode.trim().toUpperCase();
    const key: TranslationKey = normalized === 'FILE_MISSING' || normalized === 'FILE_ARCHIVED'
      ? 'files.task.access.missing'
      : normalized === 'QUARANTINED'
        ? 'files.task.access.quarantined'
        : normalized === 'SCAN_PENDING'
          ? 'files.task.access.scanPending'
          : normalized === 'ACCESS_REVOKED'
            ? 'files.task.access.revoked'
            : 'files.task.access.unavailable';
    return this.translate(key);
  }

  fileUploadStateLabel(state: 'pending' | 'uploading' | 'succeeded' | 'failed' | 'cancelled'): string {
    return this.translate((`files.upload.${  state}`) as TranslationKey);
  }

  agGridLocaleText(): Readonly<Record<string, string>> {
    return this.locale() === 'ja' ? AG_GRID_JAPANESE_LOCALE_TEXT : {};
  }

  syncfusionLocale(): 'en-US' | 'ja' {
    return this.locale() === 'ja' ? 'ja' : 'en-US';
  }

  apiErrorMessage(
    error: Readonly<{ httpStatus: number; message: string }>,
    fallback: TranslationKey = 'api.requestFailed',
  ): string {
    if (this.locale() === 'en') {
      return error.message || this.translate(fallback);
    }

    const key = ({
      401: 'api.authenticationRequired',
      403: 'api.permissionDenied',
      404: 'api.notFound',
      409: 'api.conflict',
      429: 'api.rateLimited',
      500: 'api.serverError',
    } as const)[error.httpStatus] ?? fallback;
    return this.translate(key);
  }
}

function localeOption(locale: AppLocale): AppLocaleOption {
  return APP_LOCALES.find((option) => option.value === locale) ?? APP_LOCALES[0];
}

function readStoredLocale(): AppLocale {
  try {
    return window.localStorage.getItem(LOCALE_STORAGE_KEY) === 'en' ? 'en' : 'ja';
  } catch {
    return 'ja';
  }
}

function persistLocale(locale: AppLocale): void {
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // A blocked browser storage area must not prevent the application rendering.
  }
}

function interpolate(template: string, parameters: Readonly<Record<string, string | number>>): string {
  return template.replace(new RegExp('[{][{](\\w+)[}][}]', 'gu'), (match, key: string) => String(parameters[key] ?? match));
}
