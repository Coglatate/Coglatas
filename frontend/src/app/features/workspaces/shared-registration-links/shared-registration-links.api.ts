import { isSharedRegistrationTenant, isSharedRegistrationToken, sharedRegistrationUrl } from '../../auth/shared-registration/shared-registration-entry';

export interface SharedRegistrationLinkRow {
  readonly linkId: string;
  readonly workspaceId: string;
  readonly registrationLimit: number;
  readonly registrationCount: number;
  readonly issuedAtUtc: string;
  readonly expiresAtUtc: string;
  readonly revokedAtUtc: string | null;
  readonly versionNo: number;
  readonly enableOwnSurveyAuthoring: boolean;
}
export interface SharedRegistrationLinkPage {
  readonly items: readonly SharedRegistrationLinkRow[];
  readonly hasMore: boolean;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function guid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu.test(value) &&
    value !== '00000000-0000-0000-0000-000000000000';
}
function utc(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 40 && /(?:Z|\+00:00)$/u.test(value) &&
    Number.isFinite(Date.parse(value));
}
function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}
export function validRegistrationSettings(limit: unknown, days: unknown): boolean {
  return integer(limit, 1, 500) && integer(days, 1, 30);
}
function parseRow(value: unknown, workspaceId: string): SharedRegistrationLinkRow | null {
  const row = record(value);
  if (!row) return null;
  const { linkId, registrationLimit, registrationCount, issuedAtUtc, expiresAtUtc, versionNo,
    enableOwnSurveyAuthoring = false } = row;
  const rawRevoked = row['revokedAtUtc'];
  const revokedAtUtc = utc(rawRevoked) ? rawRevoked : null;
  if (!guid(linkId) || !guid(workspaceId) || row['workspaceId'] !== workspaceId ||
      !integer(registrationLimit, 1, 500) || !integer(registrationCount, 0, registrationLimit) ||
      !utc(issuedAtUtc) || !utc(expiresAtUtc) || Date.parse(expiresAtUtc) <= Date.parse(issuedAtUtc) ||
      (rawRevoked !== null && revokedAtUtc === null) ||
      (revokedAtUtc !== null && Date.parse(revokedAtUtc) < Date.parse(issuedAtUtc)) ||
      !integer(versionNo, 1, Number.MAX_SAFE_INTEGER) || typeof enableOwnSurveyAuthoring !== 'boolean') return null;
  return { linkId, workspaceId, registrationLimit, registrationCount, issuedAtUtc, expiresAtUtc, revokedAtUtc,
    versionNo, enableOwnSurveyAuthoring };
}
export function parseRegistrationPage(response: unknown, workspaceId: string, pageSize = 25): SharedRegistrationLinkPage | null {
  const data = record(record(response)?.['data']);
  if (!data || typeof data['hasMore'] !== 'boolean' || !Array.isArray(data['items']) || data['items'].length > pageSize) return null;
  if (data['hasMore'] && data['items'].length !== pageSize) return null;
  const items: SharedRegistrationLinkRow[] = [];
  const seen = new Set<string>();
  for (const value of data['items']) {
    const row = parseRow(value, workspaceId);
    if (!row || seen.has(row.linkId.toLowerCase())) return null;
    seen.add(row.linkId.toLowerCase());
    items.push(row);
  }
  return { items, hasMore: data['hasMore'] };
}
export function parseIssuedRegistrationUrl(response: unknown, workspaceId: string, limit: number, origin: string,
  currentTenantId?: string, enableOwnSurveyAuthoring = false): string | null {
  const data = record(record(response)?.['data']);
  const link = parseRow(data?.['link'], workspaceId);
  const token = data?.['token'];
  if (!link || link.registrationLimit !== limit || link.registrationCount !== 0 ||
      link.enableOwnSurveyAuthoring !== enableOwnSurveyAuthoring ||
      link.versionNo !== 1 || link.revokedAtUtc !== null || !isSharedRegistrationToken(token)) return null;
  const tenantId = data?.['tenantId'];
  if (tenantId != null && (!isSharedRegistrationTenant(tenantId) || tenantId !== currentTenantId)) return null;
  return sharedRegistrationUrl(origin, token, tenantId);
}
/** The QR must match the exact locally derived issuance URL; never load remote images. */
export function parseIssuedRegistrationQr(response: unknown, expectedUrl: string): string | null {
  const share = record(record(record(response)?.['data'])?.['share']);
  const png = share?.['pngBase64'];
  if (share?.['url'] !== expectedUrl || typeof png !== 'string' ||
      png.length < 32 || png.length > 100000 || png.length % 4 !== 0 ||
      !png.startsWith('iVBORw0KGgo') || !/^[A-Za-z0-9+/]+={0,2}$/u.test(png)) return null;
  return 'data:image/png;base64,' + png;
}
export function parseRegistrationMutation(response: unknown, workspaceId: string, linkId: string,
  previousVersion: number): SharedRegistrationLinkRow | null {
  const row = parseRow(record(response)?.['data'], workspaceId);
  return row?.linkId === linkId && row.versionNo > previousVersion ? row : null;
}
