import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { parseTemplate } from '@angular/compiler';
import ts from 'typescript';
import { SourceInventory } from './check-av-mig-source.mjs';

const root = SourceInventory.root;
const routerPath = 'frontend/src/app/app.routes.ts';
const reviewPath = 'docs/verification/angular-web-route-review.json';
const protectedInputs = [
  'frontend/src',
  'frontend/scripts/check-av-mig-source.mjs',
  'frontend/scripts/export-web-route-inventory.mjs',
  'frontend/package-lock.json',
  'tests/ui',
  'tests/functional',
  'docs/migration/avalonia/angular-frontend-inventory.json',
  'docs/migration/avalonia/angular-feature-freeze-matrix.json',
  'docs/migration/avalonia/angular-target-surface-map-v5.8.1.json',
  'docs/verification/current-web-wave-inventory-20261019.json',
  'docs/verification/aq-web-route-inventory.json',
  reviewPath,
];
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
const repoPath = (absolute) => relative(root, absolute).replaceAll('\\', '/');
const trackedFiles = new Set(git('ls-files', '-z', '--', 'frontend/src', 'tests/ui', 'tests/functional').split('\0').filter(Boolean));
const sourceText = new Map();

function readTracked(path) {
  assert.ok(trackedFiles.has(path), `Inventory source must be a tracked file: ${path}`);
  if (!sourceText.has(path)) sourceText.set(path, readFileSync(resolve(root, path), 'utf8'));
  return sourceText.get(path);
}

function readRouteOwners(routes) {
  const review = SourceInventory.read(reviewPath);
  assert.equal(review.schemaVersion, 1, 'Unsupported route review schema');
  assert.match(review.comparisonProductRevision, /^[0-9a-f]{40}$/u, 'A product comparison revision is required');
  const knownStatuses = new Set(['exact', 'partial', 'absent', 'unsupported']);
  const routeReviews = new Map();
  for (const group of review.groups) {
    assert.ok(knownStatuses.has(group.referenceCoverage), 'Unknown comparison category');
    assert.ok(group.paths.length && group.workstreamIssues.length && group.workstreamIssues.every((id) =>
      Number.isInteger(id) && id >= 3719 && id <= 3759), 'A route group needs a Web modernization workstream owner');
    for (const path of group.paths) {
      assert.ok(!routeReviews.has(path), `Duplicate review entry: ${path}`);
      routeReviews.set(path, { issues: group.workstreamIssues, referenceCoverage: group.referenceCoverage });
    }
  }
  assert.deepEqual([...routeReviews.keys()].sort(), routes.map((route) => route.path).sort(),
    'The reviewed route list must match the live router declarations');
  for (const route of routes) {
    if (route.kind !== 'screen') assert.equal(routeReviews.get(route.path).referenceCoverage, 'unsupported',
      `Router-only entry has an unexpected screen comparison: ${route.path}`);
  }
  return { comparisonProductRevision: review.comparisonProductRevision, routeReviews };
}

function routeLocations(router) {
  const routeArray = router.statements.filter(ts.isVariableStatement)
    .flatMap((statement) => [...statement.declarationList.declarations])
    .find((item) => item.name.getText() === 'routes').initializer;
  const properties = ['canActivate', 'canActivateChild', 'canMatch', 'canDeactivate', 'resolve'];
  const locations = new Map();
  function visit(nodes, parents, ancestors) {
    for (const node of nodes.elements) {
      const property = (name) => SourceInventory.property(node, name);
      const path = [...parents, property('path').text];
      const declaration = {
        line: router.getLineAndCharacterOfPosition(node.getStart()).line + 1,
        guards: Object.fromEntries(properties.flatMap((name) => property(name) ? [[name, property(name).getText()]] : [])),
      };
      const fragments = path.filter(Boolean).join('/');
      const routePath = fragments === '**' ? '**' : `/${fragments}`;
      const children = property('children');
      if (children) {
        visit(children, path, [...ancestors, { path: routePath, ...declaration, component: property('component')?.getText() ?? null }]);
        continue;
      }
      locations.set(routePath, {
        ...declaration,
        ancestors,
        loadMode: property('loadComponent') ? 'lazy' : property('component') ? 'eager' : 'redirect',
        pathMatch: property('pathMatch')?.getText() ?? null,
      });
    }
  }
  visit(routeArray, [], []);
  return locations;
}

const adapterSelectors = new Set([
  'app-data-grid', 'coglatas-kanban', 'coglatas-gantt', 'app-task-table', 'coglatas-tree-grid',
  'app-coglatas-file-uploader', 'app-coglatas-date-time-picker', 'app-coglatas-dialog',
  'app-confirm-dialog', 'app-audit-reason-dialog', 'app-mention-input',
]);

function inspectTemplate(sourcePath, componentName) {
  const file = ts.createSourceFile(sourcePath, readTracked(sourcePath), ts.ScriptTarget.Latest, true);
  const component = file.statements.find((node) => ts.isClassDeclaration(node) && node.name?.text === componentName);
  const declaration = (component ? ts.getDecorators(component) ?? [] : []).map((node) => node.expression)
    .find((node) => ts.isCallExpression(node) && node.expression.getText() === 'Component')?.arguments[0];
  const property = (key) => declaration && ts.isObjectLiteralExpression(declaration) ?
    SourceInventory.property(declaration, key) : undefined;
  const external = property('templateUrl');
  const inline = property('template');
  const resolveAsset = (asset) => repoPath(resolve(root, dirname(sourcePath), asset));
  const templatePath = external && ts.isStringLiteral(external) ? resolveAsset(external.text) : sourcePath;
  const template = templatePath !== sourcePath ? readTracked(templatePath) : undefined;
  const literal = inline && (ts.isNoSubstitutionTemplateLiteral(inline) || ts.isStringLiteral(inline)) ? inline.text : undefined;
  const content = template ?? literal;
  if (content === undefined) return { status: 'template-not-resolved', source: templatePath, actions: [], adapters: [], viewportRules: [] };

  const parsed = parseTemplate(content, templatePath);
  assert.equal(parsed.errors?.length ?? 0, 0, `Cannot parse route component template: ${templatePath}`);
  const inlineOffset = template === undefined ? file.getLineAndCharacterOfPosition(inline.getStart() + 1).line : 0;
  const actions = [];
  const adapters = [];
  function visitTemplate(node) {
    if (adapterSelectors.has(node.name)) adapters.push(node.name);
    for (const event of node.outputs ?? []) {
      actions.push({ event: event.fullName, handler: event.handler.source,
        line: inlineOffset + event.sourceSpan.start.line + 1 });
    }
    for (const key of ['children', 'branches', 'cases', 'empty', 'placeholder', 'loading', 'error', 'mainBlock']) {
      const child = node[key];
      if (Array.isArray(child)) child.forEach(visitTemplate);
      else if (child && typeof child === 'object') visitTemplate(child);
    }
  }
  parsed.nodes.forEach(visitTemplate);

  const many = property('styleUrls');
  const sheets = [property('styleUrl'), ...(many && ts.isArrayLiteralExpression(many) ? many.elements : [])]
    .filter((style) => style && ts.isStringLiteral(style))
    .map((style) => resolveAsset(style.text));
  const inlineStyles = property('styles');
  const stylesheetSources = sheets.map((source) => [source, readTracked(source)]);
  if (inlineStyles) stylesheetSources.push([sourcePath, inlineStyles.getText()]);
  const viewportRules = stylesheetSources.flatMap(([source, text]) =>
    [...text.matchAll(/@(?:media|container)\s+[^{}]+(?=\{)/gu)].map((match) => ({ source, condition: match[0].trim() })));
  return { status: 'direct-template', source: templatePath, actions, adapters: [...new Set(adapters)].sort(), viewportRules };
}

function describeTests(route, sourcePath, tests) {
  const component = new RegExp(`\\b${route.component}\\b`, 'u');
  const testPaths = [route.path, `/app${route.path}`];
  return tests.flatMap((source) => {
    const content = readTracked(source);
    if (source.startsWith(`${dirname(sourcePath).replaceAll('\\', '/')}/`) && component.test(content)) {
      return [{ source, basis: 'nearby-component-reference' }];
    }
    if (source.startsWith('tests/') && !route.path.includes(':') &&
      testPaths.some((path) => content.includes(`'${path}'`) || content.includes(`"${path}"`))) {
      return [{ source, basis: 'literal-route-reference' }];
    }
    return [];
  });
}

function exportInventory() {
  const revision = git('rev-parse', 'HEAD').trim();
  assert.equal(git('status', '--porcelain', '--untracked-files=all', '--', ...protectedInputs), '',
    'Commit route-inventory inputs before exporting revision-bound evidence');
  const router = SourceInventory.parse(resolve(root, routerPath));
  const existing = SourceInventory.inputs();
  const verifiedCount = SourceInventory.verify(existing, router);
  const declared = SourceInventory.routeRecordsFrom(router);
  const locations = routeLocations(router);
  const { comparisonProductRevision, routeReviews } = readRouteOwners(declared);
  assert.equal(locations.size, verifiedCount, 'Router source location count differs from the validated route set');

  const [historical, , , current, aq] = existing;
  const owners = new Map([historical, current, aq].flatMap((inventory) => inventory.stateOwners)
    .map((owner) => [owner.name, owner.sourcePath]));
  const known = new Map([historical, current, aq].flatMap((inventory) => inventory.routes).map((route) => [route.path, route]));
  const extensions = new Map(current.routeOwnerExtensions.map((route) => [route.path, route.stateOwners]));
  const sources = SourceInventory.classSources();
  const tests = [...trackedFiles].filter((path) => path.endsWith('.spec.ts'));
  const templates = new Map();
  const rows = declared.map((route) => {
    const product = known.get(route.path);
    const ownerNames = [...new Set([...product.stateOwners, ...(extensions.get(route.path) ?? [])])];
    const stateOwners = ownerNames.map((name) => ({ name, source: owners.get(name) ?? null }));
    const stateSources = stateOwners.map((owner) => owner.source).filter((path) => trackedFiles.has(path));
    const apiDeclarations = [...new Set(stateSources)].flatMap((source) => {
      const fragments = [...readTracked(source).matchAll(/['"`]([^'"`\s]*\/api\/[A-Za-z0-9_./${}:-]+)/gu)]
        .map((match) => match[1]);
      return [...new Set(fragments)].map((fragment) => ({ source, fragment }));
    });
    const componentPath = sources.get(route.component);
    const source = componentPath ? repoPath(componentPath) : routerPath;
    if (route.kind === 'screen' && !templates.has(route.component)) {
      assert.ok(componentPath, `Missing active route component: ${route.path}`);
      templates.set(route.component, inspectTemplate(source, route.component));
    }
    const template = templates.get(route.component) ?? null;
    const candidates = route.kind === 'screen' ? describeTests(route, source, tests) : [];
    const review = routeReviews.get(route.path);
    return {
      id: `web:${route.path}`,
      ...route,
      source,
      declaration: { source: routerPath, ...locations.get(route.path) },
      access: { declared: product.access ?? null, serverActionVerification: 'unverified' },
      stateOwners,
      integrationLabels: product.integrations ?? null,
      apiDeclarations,
      target: { issueOwners: review.issues, referenceCoverage: review.referenceCoverage },
      migrationStatus: 'baseline-only',
      directTemplate: template,
      viewportVerification: 'unverified',
      tests: { associations: candidates, qualification: 'unverified' },
    };
  });
  return {
    schemaVersion: 1,
    revision,
    comparisonProductRevision,
    entryPoint: 'frontend/src/main.ts',
    routeSource: routerPath,
    verifiedRouteCount: verifiedCount,
    routes: rows,
  };
}

try {
  process.stdout.write(`${JSON.stringify(exportInventory(), null, 2)}\n`);
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
