import {
  MAX_INVITE_ROSTER_BYTES,
  MAX_INVITE_ROSTER_RECIPIENTS,
  parseInviteRosterCsv
} from './invite-roster-csv';

describe('parseInviteRosterCsv', () => {
  const encode = (value: string): Uint8Array => new TextEncoder().encode(value);

  it('selects the email column by header and handles UTF-8 BOM, CRLF and quoted CSV', () => {
    const source = '\uFEFFname, Email ,note\r\n' +
      '"Synthetic, First",first@example.invalid,"line one\r\nline two"\r\n' +
      '"Synthetic ""Second""",second@example.invalid,"ignored"\r\n';
    expect(parseInviteRosterCsv(encode(source))).toEqual({
      ok: true,
      emails: ['first@example.invalid', 'second@example.invalid'],
      duplicateCount: 0
    });
  });

  it('preserves the first spelling, trims and deduplicates case-insensitively', () => {
    expect(parseInviteRosterCsv(encode('email\n First@example.invalid \nfirst@EXAMPLE.invalid\n\nsecond@example.invalid'))).toEqual({
      ok: true,
      emails: ['First@example.invalid', 'second@example.invalid'],
      duplicateCount: 1
    });
  });

  it('requires a unique email header without guessing from other columns', () => {
    expect(parseInviteRosterCsv(encode('name,address\nSynthetic,first@example.invalid'))).toEqual({
      ok: false, code: 'missingEmailColumn', record: 1
    });
    expect(parseInviteRosterCsv(encode('email, EMAIL\nfirst@example.invalid,second@example.invalid'))).toEqual({
      ok: false, code: 'duplicateEmailColumn', record: 1
    });
  });

  it('does not return partial recipients or echoed roster values for a bad later record', () => {
    expect(parseInviteRosterCsv(encode('name,email\nSynthetic,first@example.invalid\nPrivate note,not-an-address'))).toEqual({
      ok: false, code: 'invalidEmail', record: 3
    });
  });

  it('rejects incomplete rows, malformed quoting and invalid UTF-8', () => {
    expect(parseInviteRosterCsv(encode('name,email\nSynthetic'))).toEqual({
      ok: false, code: 'columnCount', record: 2
    });
    expect(parseInviteRosterCsv(encode('email\n"first@example.invalid'))).toEqual({
      ok: false, code: 'malformedCsv', record: 2
    });
    expect(parseInviteRosterCsv(encode('email\n"first@example.invalid"x'))).toEqual({
      ok: false, code: 'malformedCsv', record: 2
    });
    expect(parseInviteRosterCsv(encode('email\nfirst"@example.invalid'))).toEqual({
      ok: false, code: 'malformedCsv', record: 2
    });
    expect(parseInviteRosterCsv(new Uint8Array([0xc3, 0x28]))).toEqual({
      ok: false, code: 'invalidEncoding'
    });
  });

  it('rejects cells containing multiple addresses or delimiters from the manual bulk input', () => {
    for (const cell of [
      '"first@example.invalid,second@example.invalid"',
      'first@example.invalid;second@example.invalid',
      '"first@example.invalid\nsecond@example.invalid"',
      '"first@example.invalid\tsecond@example.invalid"'
    ]) {
      expect(parseInviteRosterCsv(encode('email\n' + cell))).toEqual({
        ok: false, code: 'invalidEmail', record: 2
      });
    }
  });

  it('accepts exactly the supported recipient limit but rejects one additional unique recipient', () => {
    const rows = Array.from({ length: MAX_INVITE_ROSTER_RECIPIENTS }, (_, index) => 'user' + index + '@example.invalid');
    const accepted = parseInviteRosterCsv(encode(['email', ...rows, rows[0]].join('\n')));
    expect(accepted).toEqual({ ok: true, emails: rows, duplicateCount: 1 });
    expect(parseInviteRosterCsv(encode(['email', ...rows, 'extra@example.invalid'].join('\n')))).toEqual({
      ok: false, code: 'tooManyRecipients', record: MAX_INVITE_ROSTER_RECIPIENTS + 2
    });
  });

  it('bounds file size, column count and logical records independently of recipient deduplication', () => {
    expect(parseInviteRosterCsv(new Uint8Array(MAX_INVITE_ROSTER_BYTES + 1))).toEqual({
      ok: false, code: 'tooLarge'
    });
    expect(parseInviteRosterCsv(encode(['email', ...Array.from({ length: 64 }, () => 'note')].join(',')))).toEqual({
      ok: false, code: 'columnCount', record: 1
    });
    const duplicates = Array.from({ length: 5000 }, () => 'first@example.invalid');
    expect(parseInviteRosterCsv(encode(['email', ...duplicates].join('\n')))).toEqual({
      ok: false, code: 'tooManyRecords', record: 5001
    });
  });

  it('rejects empty rosters without inventing a recipient', () => {
    for (const source of ['', '\uFEFF', '\r\n ', 'email\r\n\r\n']) {
      expect(parseInviteRosterCsv(encode(source))).toEqual({ ok: false, code: 'empty' });
    }
  });
});
