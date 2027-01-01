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
    '@syncfusion/ej2-angular-grids': '36.1.28',
    'ag-grid-angular': '37.0.0',
    'ag-grid-community': '37.0.0',
    rxjs: '7.8.2',
    tslib: '2.9.1',
    'zone.js': '0.16.4',
  },
  qualifiedJsdomRanges = Object.freeze({ '30.1.3': '^30.1.3', '31.0.0': '^31.0.0', '31.0.1': '^31.0.0', '31.2.0': '^31.0.0', '31.3.0': '^31.0.0' }),
  qualifiedStorybookVersions = ['11.1.0'],
  expectedDevDependencies = {
    '@analogjs/vite-plugin-angular': '3.2.1',
    '@angular/build': '22.3.2',
    '@storybook/angular-vite': qualifiedStorybookVersions[0],
    jsdom: '30.1.3',
    storybook: qualifiedStorybookVersions[0],
    vitest: '5.1.2',
  },
  storybookConfig = (await import(new URL('../.storybook/main.ts', import.meta.url))).default,
  packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

// Node's test runner owns completion and reports callback failures.

void test('keeps Angular 22.3 on the reviewed chokidar 6 runtime', () => {
  assert.equal(packageJson.overrides['@angular-devkit/core'], '22.3.2');
  const rootDevKit = frontendPackageLock.packages['node_modules/@angular-devkit/core'];
  assert.equal(rootDevKit?.version, '22.3.2');
  assert.equal(rootDevKit?.peerDependencies?.chokidar, '^6.0.0');
  assert.match(rootDevKit?.integrity ?? '', /^sha512-/u);

  const rootWatcher = frontendPackageLock.packages['node_modules/chokidar'];
  assert.equal(rootWatcher?.version, '6.0.0');
  assert.match(rootWatcher?.integrity ?? '', /^sha512-/u);
  assert.equal(frontendPackageLock.packages['node_modules/readdirp']?.version, '5.1.1');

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
      if (name === '@syncfusion/ej2-angular-grids') permitted = ['36.1.28', '36.1.31'];
      if (name === 'jsdom') permitted = Object.keys(qualifiedJsdomRanges);
      if (name === 'storybook' || name === '@storybook/angular-vite') permitted = qualifiedStorybookVersions;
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
  const core = ['storybook', '@storybook/angular-vite'];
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
    for (const name of [...direct, '@storybook/builder-vite']) {
      const installed = lockfile.packages[`node_modules/${name}`];
      assert.equal(installed?.version, version, `${workspace}: ${name} installed version`);
      assert.match(installed?.integrity ?? '', /^sha512-/u,
        `${workspace}: ${name} registry integrity`);
    }
    assert.equal(lockfile.packages['node_modules/@storybook/angular-vite'].dependencies['@storybook/builder-vite'],
      version, `${workspace}: Angular Vite builder dependency`);
    const angularPlugin = '@analogjs/vite-plugin-angular';
    assert.equal(manifest.devDependencies[angularPlugin], '3.2.1', workspace);
    assert.equal(lockfile.packages[''].devDependencies[angularPlugin], '3.2.1', workspace);
    assert.equal(lockfile.packages[`node_modules/${angularPlugin}`].version, '3.2.1', workspace);
    assert.match(lockfile.packages[`node_modules/${angularPlugin}`].integrity, /^sha512-/u, workspace);
    assert.equal(lockfile.packages[`node_modules/${angularPlugin}`].dependencies['oxc-parser'], '^0.158.0', workspace);
    assert.equal(lockfile.packages['node_modules/oxc-parser'].version,
      lockfile.packages['node_modules/@angular/build'].dependencies['oxc-parser'], workspace);
    assert.equal(lockfile.packages[`node_modules/${angularPlugin}/node_modules/oxc-parser`], undefined, workspace);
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
  const nestedGridBase = frontendPackageLock.packages[
    'node_modules/@syncfusion/ej2-angular-grids/node_modules/@syncfusion/ej2-angular-base'
  ];
  assert.equal(nestedGridBase?.version, '36.1.28', 'the retained Grid must pin its reviewed nested base version');
  assert.equal(nestedGridBase?.hasInstallScript, true, 'the retained Grid base script must remain observable');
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

void test('pins the qualified Angular 22 CDK and sibling CLI/DevKit package integrity', () => {
  const cdkVersion = packageJson.dependencies['@angular/cdk'];
  assert.ok(['22.3.4', '22.3.5'].includes(cdkVersion), 'Unreviewed Angular CDK version');
  assert.equal(frontendPackageLock.packages[''].dependencies['@angular/cdk'], cdkVersion);
  assert.equal(frontendPackageLock.packages['node_modules/@angular/cdk'].version, cdkVersion);
  assert.match(frontendPackageLock.packages['node_modules/@angular/cdk'].integrity ?? '', /^sha512-/u);
  for (const [name, version] of Object.entries({
    '@angular-devkit/architect': '0.2203.2',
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

test('uses the application styles and assets in both active Storybook builders and retains zone.js', () => {
  const { architect } = angularJson.projects.frontend;
  assert.equal(architect['storybook-browser'], undefined);
  assert.equal(architect.storybook.builder, '@storybook/angular-vite:start-storybook');
  assert.equal(architect['build-storybook'].builder, '@storybook/angular-vite:build-storybook');
  for (const target of [architect.storybook, architect['build-storybook']]) {
    assert.equal(target.options.browserTarget, 'frontend:build');
    assert.equal(target.options.tsConfig, 'tsconfig.storybook.json');
    assert.equal(target.options.zoneless, false);
  }
  assert.equal(architect['build-storybook'].options.outputDir, 'storybook-static');
  assert.equal(storybookConfig.framework.name, '@storybook/angular-vite');
});

test('keeps the retired Webpack and Compodoc dependency paths out of both workspaces', () => {
  const retired = ['@angular-devkit/build-angular', '@storybook/angular', '@storybook/builder-webpack5',
    'html-minifier-terser', 'html-webpack-plugin', 'webpack-dev-server', 'fork-ts-checker-webpack-plugin',
    '@compodoc/compodoc', 'terser', 'i18next'];
  for (const [workspace, lockfile] of [
    ['frontend', frontendPackageLock],
    ['coglatas-frontend', coglatasPackageLock],
  ]) {
    const entries = Object.entries(lockfile.packages);
    for (const name of retired) {
      assert.ok(entries.every(([path]) => path !== `node_modules/${name}` &&
        !path.endsWith(`/node_modules/${name}`)), `${workspace}: ${name} must not return to the lock`);
    }
    assert.ok(entries.every(([path, entry]) =>
      !path.endsWith('/css-what') || entry.version === '8.1.0'), `${workspace}: retired selector parsers`);
    assert.ok(entries.every(([path, entry]) =>
      !path.endsWith('/minimatch') || entry.version !== '9.0.9'), `${workspace}: vulnerable checker glob dependency`);
  }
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
  assert.deepEqual(storybookConfig.staticDirs, assets.filter(({ input }) => requiredInputs.includes(input))
    .map(({ input, glob, output }) => ({ from: `../${input}/${glob}`, to: `/${output}/${glob}` })));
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
