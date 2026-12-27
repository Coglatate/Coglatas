import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const emptyDraft = ['Message', 'Enter a message', 'メッセージ', '本文を入力'];

export function summarizeInitialDraftHierarchy(xml, testPackage) {
  const hierarchyAvailable = /<hierarchy\b[^>]*>[\s\S]*<\/hierarchy>/u.test(xml);
  if (!hierarchyAvailable) return { hierarchyAvailable, editableCount: null, uniqueKnownLabel: null };
  let editableCount = 0;
  let labeledCount = 0;
  for (const [, node] of xml.matchAll(/<node\s+([^>]+)>/gu)) {
    const attributes = Object.fromEntries(Array.from(node.matchAll(/([\w-]+)="([^"]*)"/gu),
      ([, name, value]) => [name, value]));
    if (attributes.package !== testPackage || attributes.class !== 'android.widget.EditText') continue;
    editableCount++;
    if (emptyDraft.some(label => label === attributes.text || label === attributes['content-desc'])) labeledCount++;
  }
  return { hierarchyAvailable, editableCount: Math.min(editableCount, 99), uniqueKnownLabel: labeledCount === 1 };
}

async function waitFor(read, matches, message) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const result = read();
    if (matches(result)) return result;
    await delay(350);
  }
  assert.fail(message);
}

async function run([serial, testPackage, trialModule, receiptPath]) {
  assert.equal(serial, 'emulator-5554');
  assert.equal(testPackage, 'org.coglatas.trial.webview');
  assert.ok(trialModule && receiptPath);
  const { screenPoint } = await import(pathToFileURL(trialModule).href);
  assert.equal(typeof screenPoint, 'function');

  const adb = (...args) => execFileSync('adb', ['-s', serial, ...args], { encoding: 'utf8', timeout: 10_000 }).trim();
  const xmlFile = '/sdcard/coglatas-native-webview-trial.xml';
  const ime = adb('shell', 'settings', 'get', 'secure', 'default_input_method').split('/')[0];
  assert.match(ime, /^[\w.]+$/u);
  const imeShown = () => /\b(?:mInputShown|mIsInputViewShown)=true\b/u.test(adb('shell', 'dumpsys', 'input_method'));
  const hierarchy = () => {
    adb('shell', 'uiautomator', 'dump', xmlFile);
    return adb('shell', 'cat', xmlFile);
  };
  const find = descriptor => screenPoint(hierarchy(), { packageName: testPackage, ...descriptor });
  const draft = names => find({ className: 'android.widget.EditText', names });
  const tap = ([x, y]) => adb('shell', 'input', 'tap', String(x), String(y));
  const receipt = { stage: 'initial-ime', imeVisible: false, softwareKeyTapped: false, letterObserved: false,
    sendTapped: false, imeDismissed: false, draftRecovered: false,
    initial: { imeVisible: null, hierarchySamples: 0, hierarchyAvailable: null, editableCount: null,
      uniqueKnownLabel: null, uniqueDraftTarget: null, tapCompleted: false, failure: null } };
  try {
    receipt.initial.imeVisible = imeShown();
    assert.equal(receipt.initial.imeVisible, false);
    const initialPoint = await waitFor(() => {
      receipt.stage = 'initial-hierarchy';
      receipt.initial.hierarchySamples++;
      Object.assign(receipt.initial, { hierarchyAvailable: null, editableCount: null,
        uniqueKnownLabel: null, uniqueDraftTarget: null });
      const xml = hierarchy();
      Object.assign(receipt.initial, summarizeInitialDraftHierarchy(xml, testPackage));
      if (receipt.initial.hierarchyAvailable) receipt.stage = 'initial-draft';
      const target = screenPoint(xml, { packageName: testPackage, className: 'android.widget.EditText', names: emptyDraft });
      receipt.initial.uniqueDraftTarget = Boolean(target);
      return target;
    }, Boolean, 'Missing unique native draft');
    receipt.stage = 'initial-tap';
    tap(initialPoint);
    receipt.initial.tapCompleted = true;
    receipt.stage = 'native-ime';
    await waitFor(imeShown, Boolean, 'Native IME did not appear');
    receipt.imeVisible = true;

    receipt.stage = 'native-key';
    const key = await waitFor(() => {
      const xml = hierarchy();
      return screenPoint(xml, { packageName: ime, name: 'A' }) ?? screenPoint(xml, { packageName: ime, name: 'a' });
    }, Boolean, 'Missing unique visible software key');
    tap(key);
    receipt.softwareKeyTapped = true;
    await waitFor(() => draft(['A', 'a']), Boolean, 'Expected one typed letter in the native draft');
    receipt.letterObserved = true;

    receipt.stage = 'native-send';
    const send = await waitFor(() => find({ names: ['Send', '送信'] }), Boolean, 'Missing unique native Send target');
    assert.equal(imeShown(), true);
    tap(send);
    receipt.sendTapped = true;

    receipt.stage = 'recovery';
    if (imeShown()) adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
    await waitFor(imeShown, visible => !visible, 'Native IME did not dismiss');
    receipt.imeDismissed = true;
    await waitFor(() => draft(emptyDraft), Boolean, 'Native draft did not clear');
    receipt.draftRecovered = true;
    receipt.stage = 'await-fixture-receipt';
  } catch (error) {
    if (receipt.stage.startsWith('initial-')) {
      if (error?.code === 'ETIMEDOUT') receipt.initial.failure = 'adb-timeout';
      else if (Number.isInteger(error?.status)) receipt.initial.failure = 'adb-exit';
      else if (error?.code === 'ERR_ASSERTION') {
        if (receipt.stage === 'initial-ime') receipt.initial.failure = 'ime-already-visible';
        else if (receipt.stage === 'initial-hierarchy') receipt.initial.failure = 'hierarchy-unavailable';
        else if (receipt.stage === 'initial-draft') receipt.initial.failure = 'unique-draft-unavailable';
        else receipt.initial.failure = 'assertion';
      } else receipt.initial.failure = 'other';
    }
    throw error;
  } finally {
    try {
      adb('shell', 'rm', '-f', xmlFile);
    } finally {
      writeFileSync(receiptPath, `${JSON.stringify(receipt)}\n`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await run(process.argv.slice(2));
  } catch {
    process.exitCode = 1;
  }
}
