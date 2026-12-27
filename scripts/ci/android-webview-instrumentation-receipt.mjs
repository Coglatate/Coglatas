import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const required = ['providerVerified', 'initialImeHidden', 'draftDomMatched', 'draftFocusConfirmed', 'draftTapped', 'imeVisible',
  'softwareKeyTapped', 'letterObserved', 'imeVisibleAtSend', 'sendTapped', 'draftClearedBeforeBack', 'imeDismissed', 'draftRecovered'];
const observed = ['draftHintMatched', 'draftResourceMatched', 'recoveryBeforeGboardWindow', 'recoveryLastGboardWindow'];
const flags = [...required, ...observed];
const recoveryStates = ['unobserved', 'focused', 'unfocused', 'finishing', 'destroyed', 'page-unavailable',
  'insets-unavailable', 'geometry-unavailable'];
const imeStates = ['unknown', 'visible', 'hidden'];
const allowedRecovery = {
  recoveryBack: ['not-attempted', 'not-needed', 'submitted', 'rejected'],
  recoveryBeforeActivity: recoveryStates,
  recoveryLastActivity: recoveryStates,
  recoveryBeforeIme: imeStates,
  recoveryLastIme: imeStates,
};
const uniqueFields = new Set(['stage', 'error', 'providerPackage', 'providerVersion', ...flags, ...Object.keys(allowedRecovery)]);

export function readWebViewInstrumentation(output) {
  const fields = new Map();
  const terminalCodes = [];
  let duplicate = false;
  for (const line of output.split(/\r?\n/u)) {
    const result = /^INSTRUMENTATION_RESULT: (\w+)=(.*)$/u.exec(line);
    if (result && uniqueFields.has(result[1])) {
      if (fields.has(result[1])) duplicate = true;
      fields.set(result[1], result[2]);
    }
    const code = /^INSTRUMENTATION_CODE: (-1|0)$/u.exec(line);
    if (code) terminalCodes.push(Number(code[1]));
  }
  const stage = fields.get('stage');
  const error = fields.get('error');
  const providerPackage = fields.get('providerPackage');
  const providerVersion = fields.get('providerVersion');
  const receipt = {
    stage: /^[a-z][a-z-]{1,40}$/u.test(stage ?? '') ? stage : 'instrumentation-unreported',
    error: /^[a-z][a-z0-9-]{0,40}$/u.test(error ?? '') ? error : null,
    providerPackage: /^(com\.google\.android\.webview|com\.android\.webview)$/u.test(providerPackage ?? '') ? providerPackage : null,
    providerVersion: /^\d+(?:\.\d+){3}$/u.test(providerVersion ?? '') ? providerVersion : null,
    terminalCode: terminalCodes.length === 1 ? terminalCodes[0] : null,
  };
  for (const flag of flags) {
    const value = fields.get(flag);
    receipt[flag] = value === 'true' ? true : value === 'false' ? false : null;
  }
  for (const [field, allowed] of Object.entries(allowedRecovery)) {
    const value = fields.get(field);
    receipt[field] = allowed.includes(value) ? value : null;
  }
  receipt.completed = !duplicate && receipt.terminalCode === -1 && receipt.stage === 'complete' &&
    (error === '' || error === 'none') && Boolean(receipt.providerPackage && receipt.providerVersion) &&
    required.every(flag => receipt[flag] === true) && observed.every(flag => receipt[flag] !== null) &&
    receipt.recoveryBeforeActivity === 'focused' && receipt.recoveryLastActivity === 'focused' &&
    ['visible', 'hidden'].includes(receipt.recoveryBeforeIme) && receipt.recoveryLastIme === 'hidden' &&
    (receipt.recoveryBack === 'not-needed' || (receipt.recoveryBack === 'submitted' &&
      receipt.recoveryBeforeIme === 'visible' && receipt.recoveryBeforeGboardWindow));
  return receipt;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const receipt = readWebViewInstrumentation(readFileSync(process.argv[2], 'utf8'));
  writeFileSync(process.argv[3], `${JSON.stringify(receipt)}\n`);
  if (!receipt.completed) process.exitCode = 1;
}
