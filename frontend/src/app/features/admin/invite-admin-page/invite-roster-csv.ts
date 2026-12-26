/** Browser-side roster preparation. The existing invitation API remains authoritative. */
export const MAX_INVITE_ROSTER_BYTES = 1024 * 1024;
export const MAX_INVITE_ROSTER_RECIPIENTS = 500;
const MAX_RECORDS = 5000;
const MAX_COLUMNS = 64;

type RosterErrorCode =
  | 'empty'
  | 'tooLarge'
  | 'invalidEncoding'
  | 'malformedCsv'
  | 'missingEmailColumn'
  | 'duplicateEmailColumn'
  | 'columnCount'
  | 'invalidEmail'
  | 'tooManyRecords'
  | 'tooManyRecipients';

export type InviteRosterCsvResult =
  | { readonly ok: true; readonly emails: readonly string[]; readonly duplicateCount: number }
  | { readonly ok: false; readonly code: RosterErrorCode; readonly record?: number };

type FieldState = 'start' | 'unquoted' | 'quoted' | 'closed';

/**
 * Reads a comma-separated UTF-8 CSV with exactly one case-insensitive email header.
 * Record numbers are logical CSV records (including the header), not physical lines.
 * Other columns are ignored. No partial recipient list or input values are returned on failure.
 */
export function parseInviteRosterCsv(bytes: Uint8Array): InviteRosterCsvResult {
  if (bytes.length > MAX_INVITE_ROSTER_BYTES) {
    return { ok: false, code: 'tooLarge' };
  }

  let source: string;
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return { ok: false, code: 'invalidEncoding' };
  }

  if (source.includes('\0')) {
    return { ok: false, code: 'malformedCsv' };
  }

  const emails: string[] = [];
  const seen = new Set<string>();
  let duplicateCount = 0;
  let recordNumber = 0;
  let headerWidth = 0;
  let emailIndex = -1;
  let fields: string[] = [];
  let field = '';
  let state: FieldState = 'start';

  function finishField(): boolean {
    if (fields.length === MAX_COLUMNS) {
      return false;
    }
    fields.push(field);
    field = '';
    state = 'start';
    return true;
  }

  function fail(code: RosterErrorCode, record: number): InviteRosterCsvResult {
    return { ok: false, code, record };
  }

  function finishRecord(): InviteRosterCsvResult | undefined {
    recordNumber += 1;
    if (recordNumber > MAX_RECORDS) {
      return fail('tooManyRecords', recordNumber);
    }
    if (!finishField()) {
      return fail('columnCount', recordNumber);
    }

    const row = fields;
    fields = [];

    // Ignore only standalone blank records, not incomplete multi-column rows.
    if (row.length === 1 && row[0].trim().length === 0) {
      return undefined;
    }
    if (headerWidth === 0) {
      const headers = row.map((value) => value.trim().toLowerCase());
      const index = headers.indexOf('email');
      if (index < 0) {
        return fail('missingEmailColumn', recordNumber);
      }
      if (index !== headers.lastIndexOf('email')) {
        return fail('duplicateEmailColumn', recordNumber);
      }
      headerWidth = row.length;
      emailIndex = index;
      return undefined;
    }
    if (row.length !== headerWidth) {
      return fail('columnCount', recordNumber);
    }

    const email = row[emailIndex].trim();
    // Restrict to plain addresses that can be represented in the existing bulk input.
    // The API still validates mail addresses and all membership/authority constraints.
    if (email.length > 320 || !/^[^\s@,;"<>\u0000-\u001f\u007f]+@[^\s@,;"<>\u0000-\u001f\u007f]+$/u.test(email)) {
      return fail('invalidEmail', recordNumber);
    }
    const key = email.toLowerCase();
    if (seen.has(key)) {
      duplicateCount += 1;
      return undefined;
    }
    if (emails.length === MAX_INVITE_ROSTER_RECIPIENTS) {
      return fail('tooManyRecipients', recordNumber);
    }
    seen.add(key);
    emails.push(email);
    return undefined;
  }

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (state === 'quoted') {
      if (character === '"') {
        if (source[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          state = 'closed';
        }
      } else {
        field += character;
      }
      continue;
    }

    if (character === ',') {
      if (!finishField()) {
        return fail('columnCount', recordNumber + 1);
      }
      continue;
    }
    if (character === '\n' || character === '\r') {
      if (character === '\r' && source[index + 1] === '\n') {
        index += 1;
      }
      const failure = finishRecord();
      if (failure) {
        return failure;
      }
      continue;
    }
    if (state === 'closed') {
      return fail('malformedCsv', recordNumber + 1);
    }
    if (character === '"') {
      if (state !== 'start') {
        return fail('malformedCsv', recordNumber + 1);
      }
      state = 'quoted';
    } else {
      state = 'unquoted';
      field += character;
    }
  }

  if (state === 'quoted') {
    return fail('malformedCsv', recordNumber + 1);
  }
  if (state !== 'start' || fields.length > 0) {
    const failure = finishRecord();
    if (failure) {
      return failure;
    }
  }
  if (emails.length === 0) {
    return { ok: false, code: 'empty' };
  }
  return { ok: true, emails, duplicateCount };
}
