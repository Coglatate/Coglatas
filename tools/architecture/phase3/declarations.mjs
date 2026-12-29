import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {readFileSync} from 'node:fs';
import {readFile} from 'node:fs/promises';

export const unique = items => [...new Set(items)].sort();
const cache = new Map();
// Bound IO and preserve deterministic iteration order in all projections.
export async function preload(paths) {
  const remaining = paths.values();
  async function load() {
    for (const path of remaining) cache.set(path, (await readFile(path, 'utf8')).replace(/\r\n/g, '\n'));
  }
  await Promise.all(Array.from({length: 4}, load));
}

export function source(path) {
  if (!cache.has(path)) cache.set(path, readFileSync(path, 'utf8').replace(/\r\n/g, '\n'));
  return cache.get(path);
}

function add(index, key, item) {
  if (!index.has(key)) index.set(key, []);
  index.get(key).push(item);
}

// Only accept a declaration if it agrees with the Roslyn assembly, namespace and type.
// Public nested types may be inside a non-public type. Exposure is a separate decision.
export function backend(files, assemblies, stewardship) {
  const byName = new Map();
  const model = new Map(stewardship.map(item => [item.entity, item.proposedOwner]));
  for (const path of files) {
    const code = source(path);
    const namespace = code.match(/^\s*namespace\s+([\w.]+)/m)?.[1];
    const declaration = /^\s*public\s+(?:(?:readonly|abstract|sealed|static|partial|new|ref)\s+)*(class|interface|enum|struct|record(?:\s+(?:class|struct))?)\s+(\w+(?:<[\w, ]+>)?)/gm;
    for (const match of code.matchAll(declaration)) {
      const name = match[2].replace(/\b(in|out) /g, '');
      add(byName, name, {path, namespace, kind: match[1], line: code.slice(0,
        match.index + match[0].indexOf('public')).split('\n').length});
    }
  }
  return assemblies.flatMap(({Assembly, publicTypes}) => publicTypes.map(symbol => {
    const name = symbol.split('.').at(-1);
    const matches = (byName.get(name) ?? []).filter(({path, namespace}) => {
      if (!path.startsWith('src/' + Assembly + '/') || !symbol.startsWith(namespace + '.')) return false;
      const outer = symbol.slice(namespace.length + 1).split('.').slice(0, -1);
      return outer.every(parent => source(path).includes(' ' + parent));
    });
    if (!matches.length) throw Error('Missing declaration ' + symbol);
    const paths = unique(matches.map(m => m.path));
    if (paths.length > 1 && !paths.every(p => source(p).includes('partial ')))
      throw Error('Ambiguous declaration ' + symbol);
    return {id: 'dotnet:' + Assembly + ':' + symbol, symbol, name: name.split('<')[0],
      path: paths[0], paths, declarations: matches.map(m => m.path + ':' + m.line),
      kind: matches[0].kind, modelOwner: model.get(symbol)};
  }));
}

export function angular(files, imports) {
  const require = createRequire(resolve('frontend/package.json'));
  const ts = require('typescript');
  if (ts.version !== require('./package-lock.json').packages['node_modules/typescript'].version)
    throw Error('Use the locked frontend TypeScript');
  const rows = [];
  const refs = new Map();
  const links = new Map(imports.map(edge => [edge.source + ':' + edge.evidence, edge.target]));
  for (const path of files) {
    const code = ts.createSourceFile(path, source(path), ts.ScriptTarget.Latest, false);
    if (code.parseDiagnostics.length) throw Error('TypeScript parse error ' + path);
    for (const item of code.statements) {
      if (ts.isImportDeclaration(item)) {
        const target = links.get(path + ':' + item.moduleSpecifier.text);
        const bindings = item.importClause?.namedBindings;
        if (target && bindings && ts.isNamedImports(bindings)) {
          for (const spec of bindings.elements)
            add(refs, target + '#' + (spec.propertyName ?? spec.name).text,
              path + ':' + (code.getLineAndCharacterOfPosition(spec.getStart(code)).line + 1));
        }
      }
      if (!item.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
      const kind = ts.isInterfaceDeclaration(item) ? 'interface' : ts.isTypeAliasDeclaration(item)
        ? 'alias' : ts.isEnumDeclaration(item) ? 'enum' : null;
      if (!kind) continue;
      const name = item.name.text;
      const declarations = [path + ':' + (code.getLineAndCharacterOfPosition(item.getStart(code)).line + 1)];
      rows.push({id: 'ts:' + path + '#' + name, name, kind, path, paths: [path], declarations});
    }
  }
  return rows.map(row => ({...row, references: refs.get(row.path + '#' + row.name) ?? []}));
}

export function events(files = []) {
  const path = 'src/Coglatas.Application/Realtime/RealtimeContracts.cs';
  const feedback = 'src/Coglatas.Application/SurveyFeedback/SurveyFeedbackInvalidation.cs';
  const client = 'frontend/src/app/core/realtime/realtime.models.ts';
  const types = source(path).split('EventTypes =')[1].split('};')[0];
  const constant = (file, name) => source(file).split('const string ' + name + ' = "')[1].split('"')[0];
  const names = types.split('{')[1].split(',').map(raw => raw.trim()).filter(Boolean).map(value => {
    if (value.startsWith('"')) return JSON.parse(value);
    if (value === 'SurveyFeedback.SurveyFeedbackInvalidation.EventName') return constant(feedback, 'EventName');
    return constant(path, value);
  });
  const observed = [...source(client).split('export type RealtimeEventType =')[1].split(';')[0]
    .matchAll(/'([^']+)'/g)].map(m => m[1]);
  const rows = names.map(name => {
    const file = name.startsWith('Feedback.') ? feedback : path;
    const declarations = [file + ':' + source(file).split(name)[0].split('\n').length];
    const references = observed.includes(name) ? [client + ':' + source(client).split(name)[0].split('\n').length] : [];
    const alias = name.startsWith('Forms.') ? 'RealtimeEventCatalog.' + name.split('.')[1] : null;
    const providerEvidence = [];
    for (const p of files) {
      const code = source(p);
      const token = alias && code.includes(alias) ? alias : name;
      if (!code.includes(token)) continue;
      const hit = p + ':' + code.split(token)[0].split('\n').length;
      if (/\/(ConversationService|DbNotificationService|NotificationOpenService|BusinessInvalidationPublisher|AuthorizationStateChangePublisher|AqWorkspaceDraftInvalidation|AqSurveyCatalogueInvalidation|SurveyFeedbackInvalidation)\.cs$/.test(p))
        providerEvidence.push(hit);
      else if (p !== path && p !== client && !p.includes('/Testing/')) references.push(hit);
    }
    return {id: 'event:' + name, path, name, paths: unique([path, file]), kind: 'event',
      declarations, providerEvidence, references};
  });
  return {rows, missingClient: names.filter(n => !observed.includes(n)), extraClient: observed.filter(n => !names.includes(n))};
}

export function engine() {
  const path = 'tools/projectide-preview/preview.py';
  const name = source(path).match(/^FORMAT = "([^"]+)"/m)[1];
  return {id: 'adapter:' + name, name, path, paths: [path], kind: 'engine',
    declarations: [path + ':' + source(path).split(name)[0].split('\n').length], references: [path + ':' + source(path).split('request = json.dumps')[0].split('\n').length],
    providerEvidence: ['external:ProjectIDE runner pinned in tools/projectide-preview/README.md']};
}
