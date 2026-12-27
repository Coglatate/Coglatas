import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export const prospective = { name: 'prospective-r2413', version: '1.66.1', revision: '2413', browserVersion: '27.2' };
const packages = {
  '@playwright/test': ['@playwright/test/-/test', 'JDVkFvGJAOGyod8pCw6ts/Xz/IWaL0zo9VFLMRwZhrHocq2jEohmLJo1urZBTISHj2OGodaJX9y+O5Jpi85TgA==', { playwright: prospective.version }],
  playwright: ['playwright/-/playwright', 'dc9JMi1mUPTn0lNKkxLZQBFbFV3pU2xJjjCKx6mNi20ipII36WjWGsf+Yh/J7HrL5dxl4QtR3G892K/FLabMPw==', { 'playwright-core': prospective.version }],
  'playwright-core': ['playwright-core/-/playwright-core', 'lP5efAl+gYWinAxY57w9Nmrx84KG5xTxwNkMp+wygEFVXHLLjSIoVqRqW0DgJlLcTdr4qOKjyiyMb3tLHxJBAg=='],
};
const manifest = { name: 'coglatas-cocoa-u22-prospective-browser', private: true, dependencies: { '@playwright/test': prospective.version } };
const lock = {
  name: manifest.name, lockfileVersion: 3, requires: true,
  packages: {
    '': { name: manifest.name, dependencies: manifest.dependencies },
    ...Object.fromEntries(Object.entries(packages).map(([name, [tarball, integrity, dependencies]]) => [
      `node_modules/${name}`,
      {
        version: prospective.version, resolved: `https://registry.npmjs.org/${tarball}-${prospective.version}.tgz`,
        integrity: 'sha512-' + integrity, license: 'Apache-2.0',
        ...(dependencies ? { dependencies } : {}), engines: { node: '>=20' },
      },
    ])),
  },
};
const json = value => JSON.stringify(value, null, 2) + '\n';
const sha = value => createHash('sha256').update(value).digest('hex');
const write = (path, value) => writeFileSync(path, json(value), { flag: 'wx', mode: 0o600 });

function scratchTooling(product) {
  return join(dirname(product), 'prospective-tooling');
}

function verifyTooling(product) {
  const root = scratchTooling(product);
  assert.equal(realpathSync(root), root);
  assert.equal(readFileSync(join(root, 'package.json'), 'utf8'), json(manifest));
  assert.equal(readFileSync(join(root, 'package-lock.json'), 'utf8'), json(lock));
  for (const name of Object.keys(packages)) {
    const path = join(root, 'node_modules', name, 'package.json');
    assert.equal(realpathSync(path), path);
    const installed = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(installed.name, name);
    assert.equal(installed.version, prospective.version);
    assert.deepEqual(installed.dependencies, packages[name][2]);
  }
  const catalog = JSON.parse(readFileSync(join(root, 'node_modules/playwright-core/browsers.json'), 'utf8'));
  const webkit = catalog.browsers.find(entry => entry.name === 'webkit');
  assert.deepEqual([webkit?.revision, webkit?.browserVersion], [prospective.revision, prospective.browserVersion]);
  return root;
}

export function verifyProspectiveResolution(product, from = []) {
  const root = verifyTooling(product);
  const contexts = ['playwright.config.ts', 'tests/ui/real-backend-smoke.spec.ts',
    'tests/ui/run-real-backend-playwright.mjs', 'tests/ui/real-backend-failure-correlation.mjs'].map(name => join(product, name));
  for (const file of [...contexts, ...from]) {
    const require = createRequire(file);
    for (const name of Object.keys(packages)) {
      const expected = join(root, 'node_modules', name, 'package.json');
      assert.equal(realpathSync(require.resolve(name + '/package.json')), expected);
    }
  }
  const cache = join(dirname(product), 'prospective-browsers');
  assert.equal(process.env.PLAYWRIGHT_BROWSERS_PATH, cache);
  assert.equal(realpathSync(cache), cache);
  const browser = createRequire(join(product, 'playwright.config.ts'))('playwright').webkit;
  const executable = realpathSync(browser.executablePath());
  assert.equal(relative(cache, executable).split(sep)[0], `webkit-${prospective.revision}`);
  return { ...prospective, lockfileSha256: sha(json(lock)), moduleResolution: 'single-scratch-graph' };
}

function prepare(product) {
  const root = scratchTooling(product);
  mkdirSync(root, { mode: 0o700 });
  write(join(root, 'package.json'), manifest);
  write(join(root, 'package-lock.json'), lock);
}

function activate(product) {
  const root = verifyTooling(product);
  const modules = join(product, 'node_modules');
  assert.equal(realpathSync(modules), modules);
  const originals = join(root, 'replaced-locked-packages');
  const entries = Object.keys(packages).map(name => {
    const path = join(modules, name);
    assert.equal(realpathSync(path), path);
    assert.equal(JSON.parse(readFileSync(join(path, 'package.json'), 'utf8')).version, '1.64.1');
    return { name, path, original: join(originals, name) };
  });
  mkdirSync(join(originals, '@playwright'), { recursive: true, mode: 0o700 });
  for (const { name, path, original } of entries) {
    renameSync(path, original);
    symlinkSync(join(root, 'node_modules', name), path, 'dir');
  }
  const proof = verifyProspectiveResolution(product);
  write(join(dirname(product), 'prospective-engine-sanitized.json'), proof);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, product, ...extra] = process.argv.slice(2);
  assert((mode === 'prepare' || mode === 'activate') && product && extra.length === 0);
  assert.equal(realpathSync(product), product);
  assert.equal(product, join(dirname(product), 'product'));
  (mode === 'prepare' ? prepare : activate)(product);
}
