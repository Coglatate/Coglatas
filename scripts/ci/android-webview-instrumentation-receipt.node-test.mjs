import assert from 'node:assert/strict';
import test from 'node:test';
import { readWebViewInstrumentation } from './android-webview-instrumentation-receipt.mjs';

const fields = {
  stage: 'complete', error: 'none', providerPackage: 'com.google.android.webview', providerVersion: '124.0.6367.219',
  providerVerified: true, initialImeHidden: true, draftDomMatched: true, draftFocusConfirmed: true,
  draftHintMatched: false, draftResourceMatched: false,
  draftTapped: true, imeVisible: true, softwareKeyTapped: true, letterObserved: true, imeVisibleAtSend: true,
  sendTapped: true, imeDismissed: true, draftRecovered: true,
};

const output = entries => Object.entries(entries).map(([key, value]) => `INSTRUMENTATION_RESULT: ${key}=${value}`).join('\n');
const terminal = '\nINSTRUMENTATION_CODE: -1';

test('requires the native result, including the exact provider and explicit action flags', () => {
  const receipt = readWebViewInstrumentation(output(fields) + terminal);
  assert.equal(receipt.completed, true);
  assert.equal(receipt.draftResourceMatched, false);
  assert.equal(readWebViewInstrumentation(output({ ...fields, draftDomMatched: false }) + terminal).completed, false);
  assert.equal(readWebViewInstrumentation(output({ ...fields, draftFocusConfirmed: false }) + terminal).completed, false);
  assert.equal(readWebViewInstrumentation(output({ ...fields, draftHintMatched: undefined }) + terminal).completed, false);
  assert.equal(readWebViewInstrumentation(output({ ...fields, providerPackage: 'org.invalid' }) + terminal).completed, false);
});

test('a partial, canceled or duplicate result cannot qualify', () => {
  assert.equal(readWebViewInstrumentation(output(fields)).completed, false);
  assert.equal(readWebViewInstrumentation(output(fields) + '\nINSTRUMENTATION_CODE: 0').completed, false);
  assert.equal(readWebViewInstrumentation(output(fields) + '\nINSTRUMENTATION_RESULT: sendTapped=false' + terminal).completed, false);
  assert.equal(readWebViewInstrumentation(output({ stage: 'initial-draft', error: 'hint-unavailable' })).sendTapped, null);
  assert.equal(readWebViewInstrumentation(output({ stage: 'file:///other', error: 'raw error message' })).stage, 'instrumentation-unreported');
});
