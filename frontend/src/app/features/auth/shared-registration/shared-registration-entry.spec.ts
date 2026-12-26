import { captureSharedRegistrationEntry, consumeSharedRegistrationEntry, hasSharedRegistrationEntry,
  sharedRegistrationUrl, takeSharedRegistrationEntry } from './shared-registration-entry';

describe('shared registration landing', () => {
  const path = '/app/register/invite';
  const token = 'a'.repeat(64);

  it('consumes the distinct fragment before routing and retains it for one read only', () => {
    const history = { replaceState: vi.fn() };
    captureSharedRegistrationEntry({ pathname: path, search: '', hash: '#shared=' + token }, history);
    expect(history.replaceState).toHaveBeenCalledWith(null, '', path);
    expect(hasSharedRegistrationEntry()).toBe(true);
    expect(takeSharedRegistrationEntry()).toEqual({ token });
    expect(takeSharedRegistrationEntry()).toBeNull();
  });

  it('rejects query credentials, malformed and noncanonical fragments without dispatch', () => {
    const history = { replaceState: vi.fn() };
    for (const [search, hash] of [['?token=other', '#shared=' + token], ['', '#shared=BAD'], ['', '#shared=' + token + '&other=1']]) {
      expect(consumeSharedRegistrationEntry({ pathname: path, search, hash }, history)).toEqual({ token: null });
    }
    expect(consumeSharedRegistrationEntry({ pathname: path, search: '?token=legacy', hash: '' }, history)).toBeNull();
    expect(consumeSharedRegistrationEntry({ pathname: '/app/login', search: '', hash: '#shared=' + token }, history)).toBeNull();
  });

  it('carries a non-secret canonical Tenant routing hint only in the scrubbed fragment', () => {
    const history = { replaceState: vi.fn() };
    const tenantId = '00000000-0000-4000-8000-000000000001';
    const hash = '#shared=' + token + '&tenant=' + tenantId;
    expect(consumeSharedRegistrationEntry({ pathname: path, search: '', hash }, history)).toEqual({ token, tenantId });
    expect(history.replaceState).toHaveBeenCalledWith(null, '', path);
    expect(sharedRegistrationUrl('https://portal.example.test', token, tenantId))
      .toBe('https://portal.example.test' + path + hash);
    for (const invalid of [hash + '&tenant=' + tenantId, hash + '&extra=1',
      '#shared=' + token + '&tenant=00000000-0000-0000-0000-000000000000',
      '#shared=' + token + '&tenant=bad']) {
      expect(consumeSharedRegistrationEntry({ pathname: path, search: '', hash: invalid }, history)).toEqual({ token: null });
    }
  });

  it('fails closed when URL replacement fails and creates only a same-origin fragment URL', () => {
    const history = { replaceState: vi.fn(() => { throw new Error('blocked'); }) };
    expect(consumeSharedRegistrationEntry({ pathname: path, search: '', hash: '#shared=' + token }, history))
      .toEqual({ token: null });
    expect(sharedRegistrationUrl('https://portal.example.test', token)).toBe('https://portal.example.test' + path + '#shared=' + token);
    expect(sharedRegistrationUrl('https://portal.example.test/path', token)).toBeNull();
  });
});
