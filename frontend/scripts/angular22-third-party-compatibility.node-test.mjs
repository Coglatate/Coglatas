import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import test from 'node:test';

const angularJson = JSON.parse(await readFile(new URL('../angular.json', import.meta.url), 'utf8')),
  frontendPackageLock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url), 'utf8')),
  coglatasPackageJson = JSON.parse(await readFile(new URL('../../coglatas-frontend/package.json', import.meta.url), 'utf8')),
  coglatasPackageLock = JSON.parse(await readFile(new URL('../../coglatas-frontend/package-lock.json', import.meta.url), 'utf8')),
  qualifiedLucideVersions = ['1.94.0', '1.95.0', '1.96.0'],
  expectedDependencies = {
    '@lucide/angular': qualifiedLucideVersions[0],
    // This major update is explicitly part of the coordinated .NET 11 migration PR.
    '@microsoft/signalr': '11.0.0',
    '@syncfusion/ej2-angular-gantt': '34.2.8',
    'ag-grid-angular': '37.0.0',
    'ag-grid-community': '37.0.0',
    'dhtmlx-gantt': '10.1.2',
    rxjs: '7.8.2',
    tslib: '2.9.1',
    'zone.js': '0.16.4',
  },
  qualifiedJsdomRanges = Object.freeze({ '30.1.3': '^30.1.3', '31.0.0': '^31.0.0', '31.0.1': '^31.0.0', '31.2.0': '^31.0.0', '31.3.0': '^31.0.0' }),
  qualifiedStorybookVersions = ['11.0.7', '11.1.0'],
  expectedDevDependencies = {
    '@angular-devkit/build-angular': '22.3.2',
    '@storybook/angular': qualifiedStorybookVersions[0],
    jsdom: '30.1.3',
    storybook: qualifiedStorybookVersions[0],
    vitest: '5.1.2',
  },
  packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

// Node's test runner owns completion and reports callback failures.

void test('keeps Angular 22.3 on chokidar 6 and webpack-dev-server on Watchpack', () => {
  assert.equal(packageJson.overrides['@angular-devkit/core'], '22.3.2');
  const rootDevKit = frontendPackageLock.packages['node_modules/@angular-devkit/core'];
  assert.equal(rootDevKit?.version, '22.3.2');
  assert.equal(rootDevKit?.peerDependencies?.chokidar, '^6.0.0');
  assert.match(rootDevKit?.integrity ?? '', /^sha512-/u);

  const rootWatcher = frontendPackageLock.packages['node_modules/chokidar'];
  assert.equal(rootWatcher?.version, '6.0.0');
  assert.match(rootWatcher?.integrity ?? '', /^sha512-/u);
  assert.equal(frontendPackageLock.packages['node_modules/readdirp']?.version, '5.1.1');

  for (const lockfile of [frontendPackageLock, coglatasPackageLock]) {
    const webpackServer = lockfile.packages['node_modules/webpack-dev-server'];
    assert.equal(webpackServer?.dependencies?.watchpack, '^2.8.0');
    assert.equal(webpackServer?.dependencies?.chokidar, undefined);

    const watchpack = lockfile.packages['node_modules/watchpack'];
    assert.match(watchpack?.version ?? '', /^2\.8\.\d+$/u);
    assert.match(watchpack?.integrity ?? '', /^sha512-/u);
    assert.equal(lockfile.packages['node_modules/webpack-dev-server/node_modules/chokidar'], undefined);
  }
});

void test('keeps the reviewed Angular 22 third-party versions pinned in manifests and lockfile', () => {
  for (const [dependencyType, expected] of [
    ['dependencies', expectedDependencies],
    ['devDependencies', expectedDevDependencies],
  ]) {
    for (const [name, version] of Object.entries(expected)) {
      // Keep each accepted dependency candidate exact (no semver ranges).
      // Explicitly reviewed jsdom candidates retain exact manifest and lockfile matching.
      let permitted = [version];
      if (name === '@lucide/angular') permitted = qualifiedLucideVersions;
      if (name === 'jsdom') permitted = Object.keys(qualifiedJsdomRanges);
      if (name === 'storybook' || name === '@storybook/angular') permitted = qualifiedStorybookVersions;
      const manifestVersion = packageJson[dependencyType][name];
      assert.ok(permitted.includes(manifestVersion),
        `${name} drifted outside the explicitly reviewed version candidates`);
      assert.equal(frontendPackageLock.packages[''][dependencyType][name], manifestVersion,
        `${name} lockfile root differs from the manifest`);
      const installed = frontendPackageLock.packages[`node_modules/${name}`];
      assert.equal(installed?.version, manifestVersion,
        `${name} lockfile node differs from the manifest`);
      assert.match(installed?.integrity ?? '', /^sha512-/u,
        `${name} must retain its immutable registry integrity`);
    }
  }
});


test('keeps the coordinated Storybook dependency graph pinned in both workspaces', () => {
  const version = packageJson.devDependencies.storybook;
  assert.ok(qualifiedStorybookVersions.includes(version), 'Storybook version must be explicitly qualified');
  const core = ['storybook', '@storybook/angular'];
  const addons = ['@storybook/addon-a11y', '@storybook/addon-docs', '@storybook/addon-onboarding'];
  for (const [workspace, manifest, lockfile, direct] of [
    ['frontend', packageJson, frontendPackageLock, core],
    ['coglatas-frontend', coglatasPackageJson, coglatasPackageLock, [...core, ...addons]],
  ]) {
    for (const name of direct) {
      assert.equal(manifest.devDependencies[name], version, `${workspace}: ${name} manifest version`);
      assert.equal(lockfile.packages[''].devDependencies[name], version,
        `${workspace}: ${name} lockfile root version`);
    }
    for (const name of [...direct, '@storybook/builder-webpack5', '@storybook/core-webpack']) {
      const installed = lockfile.packages[`node_modules/${name}`];
      assert.equal(installed?.version, version, `${workspace}: ${name} installed version`);
      assert.match(installed?.integrity ?? '', /^sha512-/u,
        `${workspace}: ${name} registry integrity`);
    }
    assert.equal(lockfile.packages['node_modules/@storybook/angular'].dependencies['@storybook/builder-webpack5'],
      version, `${workspace}: Angular builder dependency`);
    assert.equal(lockfile.packages['node_modules/@storybook/builder-webpack5'].dependencies['@storybook/core-webpack'],
      version, `${workspace}: webpack core dependency`);
  }
  // Storybook 11 Docs uses React and React DOM directly instead of the v10 shim.
  const docs = coglatasPackageLock.packages['node_modules/@storybook/addon-docs'];
  assert.equal(docs.dependencies['react'], '^18.0.0 || ^19.0.0');
  assert.equal(docs.dependencies['react-dom'], '^18.0.0 || ^19.0.0');
  assert.equal(Object.hasOwn(docs.dependencies, '@storybook/react-dom-shim'), false);
  assert.equal(Object.keys(coglatasPackageLock.packages).some(
    (name) => name.endsWith('/@storybook/react-dom-shim')), false);
  const react = coglatasPackageLock.packages['node_modules/react'];
  const reactDom = coglatasPackageLock.packages['node_modules/react-dom'];
  assert.match(react?.version ?? '', /^(18|19)\.\d+\.\d+$/u);
  assert.equal(reactDom?.version, react.version);
  assert.match(react?.integrity ?? '', /^sha512-/u);
  assert.match(reactDom?.integrity ?? '', /^sha512-/u);
});

test('keeps the approved Angular 22.3.4 runtime and compiler patches pinned in both workspaces', () => {
  const runtime = ['@angular/animations', '@angular/common', '@angular/compiler', '@angular/core',
    '@angular/forms', '@angular/platform-browser', '@angular/router'];
  for (const [workspace, manifest, lockfile] of [
    ['frontend', packageJson, frontendPackageLock],
    ['coglatas-frontend', coglatasPackageJson, coglatasPackageLock],
  ]) {
    for (const name of [...runtime, '@angular/platform-browser-dynamic', '@angular/compiler-cli']) {
      const section = Object.hasOwn(manifest.dependencies ?? {}, name) ? 'dependencies' : 'devDependencies';
      assert.equal(manifest[section][name], '22.3.4', `${workspace}: ${name} manifest`);
      assert.equal(lockfile.packages[''][section][name], '22.3.4', `${workspace}: ${name} lock root`);
      const installed = lockfile.packages[`node_modules/${name}`];
      assert.equal(installed?.version, '22.3.4', `${workspace}: ${name} installed version`);
      assert.match(installed?.integrity ?? '', /^sha512-/u, `${workspace}: ${name} integrity`);
    }
    assert.equal(lockfile.packages['node_modules/vitest']?.version, '5.1.2', `${workspace}: Vitest`);
    assert.match(lockfile.packages['node_modules/vitest']?.integrity ?? '', /^sha512-/u);
  }
  assert.equal(packageJson.devDependencies['@vitest/coverage-istanbul'], '5.1.2');
  assert.equal(frontendPackageLock.packages[''].devDependencies['@vitest/coverage-istanbul'], '5.1.2');
  assert.equal(frontendPackageLock.packages['node_modules/@vitest/coverage-istanbul']?.version, '5.1.2');
  assert.match(frontendPackageLock.packages['node_modules/@vitest/coverage-istanbul']?.integrity ?? '', /^sha512-/u);
});

void test('retains one explicitly qualified jsdom version across both Angular workspaces', () => {
  const frontendJsdom = frontendPackageLock.packages['node_modules/jsdom']?.version;
  assert.ok(Object.hasOwn(qualifiedJsdomRanges, frontendJsdom), 'Unreviewed jsdom version');
  const siblingRange = qualifiedJsdomRanges[frontendJsdom];
  assert.equal(coglatasPackageLock.packages['node_modules/jsdom']?.version, frontendJsdom);
  assert.match(coglatasPackageLock.packages['node_modules/jsdom']?.integrity ?? '', /^sha512-/u);
  assert.equal(coglatasPackageJson.devDependencies.jsdom, siblingRange);
  assert.equal(coglatasPackageLock.packages[''].devDependencies.jsdom, siblingRange);
});

void test('denies unreviewed nested Syncfusion installers with a package-wide fallback', () => {
  assert.equal(Object.hasOwn(packageJson.allowScripts, '@syncfusion/ej2-angular-base@36.1.28'), false);
  const retainedBase = frontendPackageLock.packages['node_modules/@syncfusion/ej2-angular-base'];
  assert.equal(retainedBase?.version, '34.2.8', 'Gantt must retain its reviewed base version');
  assert.equal(retainedBase?.hasInstallScript, true, 'the retained base script must remain observable');
  assert.ok(Object.entries(frontendPackageLock.packages).every(([path, entry]) =>
    !path.endsWith('/@syncfusion/ej2-angular-base') || entry.version !== '36.1.28'),
  'the standalone Angular Grid base installer must be absent');
  assert.equal(Object.hasOwn(packageJson.allowScripts, '@syncfusion/ej2-angular-base@35.2.15'), false,
    'the approved component patch must not independently authorize a base installer');
  assert.equal(packageJson.allowScripts['@syncfusion/ej2-angular-base'], false,
    'unreviewed Syncfusion base lifecycle scripts must not execute');
  assert.equal(packageJson.allowScripts['@syncfusion/ej2-angular-base@34.2.8'], true,
    'the existing reviewed v34 script must remain explicitly version-approved');
  assert.equal(Object.hasOwn(packageJson.allowScripts, '@syncfusion/ej2-angular-base@35.2.12'), false,
    'updated v35 version must not gain independent exact-version approval');
  assert.equal(Object.hasOwn(packageJson.allowScripts, '@syncfusion/ej2-angular-base@35.1.41'), false,
    'previous v35 version must not stay explicitly approved');
  assert.equal(Object.hasOwn(packageJson.allowScripts, '@syncfusion/ej2-angular-base@35.1.37'), false,
    'stale base version must not stay approved');
  assert.equal(Object.hasOwn(packageJson.allowScripts, '@syncfusion/ej2-angular-base@35.1.39'), false,
    'stale base version must not stay classified');
});

test('keeps the standalone Angular Grid out of the manifests and locks', () => {
  const retired = '@syncfusion/ej2-angular-grids';
  const sections = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
  for (const [manifest, lockfile] of [[packageJson, frontendPackageLock], [coglatasPackageJson, coglatasPackageLock]]) {
    for (const section of sections) {
      assert.equal(manifest[section]?.[retired], undefined, `${retired} manifest ${section}`);
    }
    for (const [path, entry] of Object.entries(lockfile.packages)) {
      assert.ok(!path.endsWith(`/node_modules/${retired}`) && path !== `node_modules/${retired}`,
        `${retired} package restored at ${path}`);
      for (const section of sections) {
        assert.equal(entry[section]?.[retired], undefined, `${retired} lockfile ${section} of ${path || 'root'}`);
      }
    }
  }
});

test('retains the embedded Grid and TreeGrid used by the licensed Gantt', () => {
  const packages = frontendPackageLock.packages;
  const gantt = packages['node_modules/@syncfusion/ej2-gantt'];
  assert.equal(gantt?.version, '34.2.8');
  for (const [name, version] of [['ej2-grids', '34.2.9'], ['ej2-treegrid', '34.2.8']]) {
    const packageName = `@syncfusion/${name}`;
    assert.equal(gantt?.dependencies?.[packageName], '~34.2.8');
    assert.equal(packages[`node_modules/${packageName}`]?.version, version);
    assert.match(packages[`node_modules/${packageName}`]?.integrity ?? '', /^sha512-/u);
  }
  assert.ok(Object.keys(packages).every((path) => !path.endsWith('/@syncfusion/ej2-querybuilder')),
    'the standalone Grid QueryBuilder edge must be absent');
});

void test('pins the qualified Angular 22 CDK and sibling CLI/DevKit package integrity', () => {
  const cdkVersion = packageJson.dependencies['@angular/cdk'];
  assert.ok(['22.3.4', '22.3.5'].includes(cdkVersion), 'Unreviewed Angular CDK version');
  assert.equal(frontendPackageLock.packages[''].dependencies['@angular/cdk'], cdkVersion);
  assert.equal(frontendPackageLock.packages['node_modules/@angular/cdk'].version, cdkVersion);
  assert.match(frontendPackageLock.packages['node_modules/@angular/cdk'].integrity ?? '', /^sha512-/u);
  for (const [name, version] of Object.entries({
    '@angular-devkit/architect': '0.2203.2',
    '@angular-devkit/build-angular': '22.3.2',
    '@angular-devkit/core': '22.3.2',
    '@angular/build': '22.3.2',
    '@angular/cli': '22.3.2',
  })) {
    assert.equal(coglatasPackageJson.devDependencies[name], version);
    assert.equal(coglatasPackageLock.packages[''].devDependencies[name], version);
    const installed = coglatasPackageLock.packages[`node_modules/${name}`];
    assert.equal(installed?.version, version);
    assert.match(installed?.integrity ?? '', /^sha512-/u);
  }
});

void test('keeps retired Angular Inputs and Popups wrappers out of the lock', () => {
  for (const name of ['@syncfusion/ej2-angular-inputs', '@syncfusion/ej2-angular-popups']) {
    assert.equal(packageJson.dependencies[name], undefined, `${name} manifest dependency`);
    assert.equal(frontendPackageLock.packages[''].dependencies[name], undefined, `${name} lockfile dependency`);
    assert.ok(Object.keys(frontendPackageLock.packages).every((path) => !path.endsWith(`/node_modules/${name}`) && path !== `node_modules/${name}`),
      `${name} must not be restored through another dependency`);
  }
});

test('keeps the sibling Storybook documentation workspace on Compodoc 2.x', () => {
  assert.equal(coglatasPackageJson.devDependencies['@compodoc/compodoc'], '^2.0.0');
  assert.equal(coglatasPackageLock.packages['node_modules/@compodoc/compodoc'].version, '2.0.0');
});

test('retains the Angular Storybook browser builder and zone.js runtime', () => {
  const { architect } = angularJson.projects.frontend;
  const browserTarget = architect['storybook-browser'];
  const storybookTarget = architect.storybook;
  const buildStorybookTarget = architect['build-storybook'];

  assert.equal(browserTarget.builder, '@angular-devkit/build-angular:browser');
  assert.deepEqual(browserTarget.options.polyfills, ['zone.js']);
  assert.equal(storybookTarget.options.browserTarget, 'frontend:storybook-browser');
  assert.equal(buildStorybookTarget.options.browserTarget, 'frontend:storybook-browser');
  assert.equal(storybookTarget.options.compodoc, false);
  assert.equal(buildStorybookTarget.options.compodoc, false);
});

test('retains Syncfusion license and theme sanitation gates', async () => {
  assert.match(packageJson.scripts['syncfusion:activate'], /require-syncfusion-license\.mjs/u);
  assert.match(packageJson.scripts['build-storybook'], /sanitize-syncfusion-theme-css\.mjs/u);

  const { assets } = angularJson.projects.frontend.architect.build.options,
    assetInputs = assets.map((asset) => typeof asset === 'string' ? asset : asset.input),
    requiredInputs = [
    'node_modules/@syncfusion/ej2-base/styles',
    'node_modules/@syncfusion/ej2-grids/styles',
    'node_modules/@syncfusion/ej2-treegrid/styles',
    'node_modules/@syncfusion/ej2-layouts/styles',
    'node_modules/@syncfusion/ej2-popups/styles',
    'node_modules/@syncfusion/ej2-gantt/styles',
  ];
  for (const requiredInput of requiredInputs) {
    assert.equal(assetInputs.includes(requiredInput), true, `${requiredInput} is missing from the production asset contract`);
  }
  await Promise.all(requiredInputs.map((requiredInput) =>
    assert.doesNotReject(
      access(new URL(`../${requiredInput}/material3.css`, import.meta.url)),
      `${requiredInput}/material3.css is missing from the installed Syncfusion package`,
    )
  ));
});

test('keeps the Angular 22 Vitest runner contract on the reviewed jsdom toolchain', () => {
  const testTarget = angularJson.projects.frontend.architect.test;

  assert.equal(testTarget.builder, '@angular/build:unit-test');
  assert.equal(testTarget.options.runnerConfig, 'vitest.config.ts');
});

test('retains the reviewed Storybook type-checker graph without introducing minimatch 9.0.9', () => {
  for (const [workspace, manifest, lockfile] of [
    ['frontend', packageJson, frontendPackageLock],
    ['coglatas-frontend', coglatasPackageJson, coglatasPackageLock],
  ]) {
    assert.equal(manifest.overrides['@storybook/builder-webpack5']['fork-ts-checker-webpack-plugin'], '9.1.0', workspace);
    const builder = 'node_modules/@storybook/builder-webpack5';
    const checkerName = 'fork-ts-checker-webpack-plugin';
    const checkerPath = Object.hasOwn(lockfile.packages, `${builder}/node_modules/${checkerName}`)
      ? `${builder}/node_modules/${checkerName}`
      : `node_modules/${checkerName}`;
    const checker = lockfile.packages[checkerPath];
    assert.equal(checker?.version, '9.1.0', workspace);
    assert.match(checker?.integrity ?? '', /^sha512-/u, workspace);
    const minimatch = lockfile.packages[`${checkerPath}/node_modules/minimatch`]
      ?? (checkerPath.startsWith(`${builder}/`) ? lockfile.packages[`${builder}/node_modules/minimatch`] : undefined)
      ?? lockfile.packages['node_modules/minimatch'];
    assert.equal(minimatch?.version, '3.1.5', workspace);
    assert.match(minimatch?.integrity ?? '', /^sha512-/u, workspace);
    assert.equal(Object.entries(lockfile.packages).some(([name, entry]) =>
      name.endsWith('/minimatch') && entry.version === '9.0.9'), false, workspace);
  }
});
