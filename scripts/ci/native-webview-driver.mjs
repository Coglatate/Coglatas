import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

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
  const emptyDraft = ['Message', 'Enter a message', 'メッセージ', '本文を入力'];
  const tap = ([x, y]) => adb('shell', 'input', 'tap', String(x), String(y));
  const receipt = { stage: 'initial-draft', imeVisible: false, softwareKeyTapped: false, letterObserved: false,
    sendTapped: false, imeDismissed: false, draftRecovered: false };
  try {
    assert.equal(imeShown(), false);
    tap(await waitFor(() => draft(emptyDraft), Boolean, 'Missing unique native draft'));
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
