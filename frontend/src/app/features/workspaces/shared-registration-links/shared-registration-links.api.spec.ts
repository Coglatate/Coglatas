import { parseIssuedRegistrationQr, parseIssuedRegistrationUrl, parseRegistrationMutation, parseRegistrationPage,
  validRegistrationSettings } from './shared-registration-links.api';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const linkId = '00000000-0000-4000-8000-000000000002';
const token = 'a'.repeat(64);
const row = { linkId, workspaceId, registrationLimit: 20, registrationCount: 3,
  issuedAtUtc: '2026-12-14T00:00:00Z', expiresAtUtc: '2026-12-21T00:00:00Z', revokedAtUtc: null, versionNo: 4,
  enableOwnSurveyAuthoring: false };
const envelope = (items: unknown[]) => ({ data: { items, hasMore: false } });

describe('shared registration metadata boundary', () => {
  it('allows only bounded scoped metadata, not list credentials', () => {
    expect(parseRegistrationPage(envelope([{ ...row, token, tokenHash: token }]), workspaceId)?.items).toEqual([row]);
    for (const invalid of [{ ...row, revokedAtUtc: undefined }, { ...row, registrationCount: 21 },
      { ...row, workspaceId: linkId }, { ...row, versionNo: 0 }, { ...row, enableOwnSurveyAuthoring: 'true' }]) {
      expect(parseRegistrationPage(envelope([invalid]), workspaceId)).toBeNull();
    }
    expect(parseRegistrationPage(envelope([row, row]), workspaceId)).toBeNull();
  });

  it('accepts creation-only token only for an exact new scoped link', () => {
    const link = { ...row, registrationCount: 0, versionNo: 1 };
    const origin = 'https://portal.example.test';
    expect(parseIssuedRegistrationUrl({ data: { link, token } }, workspaceId, 20, origin))
      .toBe(origin + '/app/register/invite#shared=' + token);
    const tenantId = '00000000-0000-4000-8000-000000000003';
    const sessionIssue = { data: { link, token, tenantId } };
    expect(parseIssuedRegistrationUrl(sessionIssue, workspaceId, 20, origin, tenantId))
      .toBe(origin + '/app/register/invite#shared=' + token + '&tenant=' + tenantId);
    expect(parseIssuedRegistrationUrl(sessionIssue, workspaceId, 20, origin, linkId)).toBeNull();
    expect(parseIssuedRegistrationUrl(sessionIssue, workspaceId, 20, origin)).toBeNull();
    expect(parseIssuedRegistrationUrl({ data: { link: row, token } }, workspaceId, 20, origin)).toBeNull();
    expect(parseIssuedRegistrationUrl({ data: { link, token } }, workspaceId, 10, origin)).toBeNull();
    const optedIn = { data: { link: { ...link, enableOwnSurveyAuthoring: true }, token } };
    expect(parseIssuedRegistrationUrl(optedIn, workspaceId, 20, origin)).toBeNull();
    expect(parseIssuedRegistrationUrl(optedIn, workspaceId, 20, origin, undefined, true))
      .toBe(origin + '/app/register/invite#shared=' + token);
  });

  it('accepts only a bounded creation-only PNG for the exact local share URL', () => {
    const url = 'https://portal.example.test/app/register/invite#shared=' + token;
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';
    expect(parseIssuedRegistrationQr({ data: { share: { url, pngBase64 } } }, url))
      .toBe('data:image/png;base64,' + pngBase64);
    expect(parseIssuedRegistrationQr({ data: { share: { url: url.replace('portal', 'other'), pngBase64 } } }, url)).toBeNull();
    expect(parseIssuedRegistrationQr({ data: { share: { url, pngBase64: 'https://other.example.test/image' } } }, url)).toBeNull();
    expect(parseIssuedRegistrationQr({ data: { share: null } }, url)).toBeNull();
  });

  it('requires a newer exact link version and integer settings', () => {
    expect(parseRegistrationMutation({ data: row }, workspaceId, linkId, 4)).toBeNull();
    expect(parseRegistrationMutation({ data: row }, workspaceId, linkId, 3)).toEqual(row);
    expect(validRegistrationSettings(500, 30)).toBe(true);
    expect(validRegistrationSettings(501, 30)).toBe(false);
    expect(validRegistrationSettings(1.1, 7)).toBe(false);
  });
});
