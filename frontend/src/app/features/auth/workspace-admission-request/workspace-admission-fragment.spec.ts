import { consumeWorkspaceAdmissionFragment, isWorkspaceAdmissionToken } from './workspace-admission-fragment';

describe('workspace admission fragment', () => {
  const token = 'a'.repeat(64);
  it('consumes a canonical token only after clearing URL and navigation state', () => {
    const history = { replaceState: vi.fn() };
    expect(consumeWorkspaceAdmissionFragment({ pathname: '/app/join/workspace', search: '', hash: '#token=' + token }, history))
      .toBe(token);
    expect(history.replaceState).toHaveBeenCalledExactlyOnceWith(null, '', '/app/join/workspace');
  });

  it('scrubs invalid and query credentials without returning either', () => {
    for (const location of [
      { pathname: '/app/join/workspace', search: '?token=' + token, hash: '' },
      { pathname: '/app/join/workspace', search: '?extra=1', hash: '#token=' + token },
      { pathname: '/app/join/workspace', search: '', hash: '#token=' + token.toUpperCase() },
      { pathname: '/app/join/workspace', search: '', hash: '#token=' + token + '&other=1' }
    ]) {
      const history = { replaceState: vi.fn() };
      expect(consumeWorkspaceAdmissionFragment(location, history)).toBeNull();
      expect(history.replaceState).toHaveBeenCalledExactlyOnceWith(null, '', location.pathname);
    }
  });

  it('does not change unrelated routes and refuses failed sanitization', () => {
    const replaceState = vi.fn();
    expect(consumeWorkspaceAdmissionFragment({ pathname: '/app/register/invite', search: '', hash: '#token=' + token },
      { replaceState })).toBeNull();
    expect(replaceState).not.toHaveBeenCalled();
    replaceState.mockImplementation(() => { throw new Error('History unavailable'); });
    expect(consumeWorkspaceAdmissionFragment({ pathname: '/app/join/workspace', search: '', hash: '#token=' + token },
      { replaceState })).toBeNull();
    expect(isWorkspaceAdmissionToken(token)).toBe(true);
    expect(isWorkspaceAdmissionToken(null)).toBe(false);
    expect(isWorkspaceAdmissionToken(token + ' ')).toBe(false);
    expect(isWorkspaceAdmissionToken(token + '\n')).toBe(false);
  });
});
