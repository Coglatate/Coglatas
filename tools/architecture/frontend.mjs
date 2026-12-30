import {createRequire} from 'node:module';
import {resolve,relative} from 'node:path';
import {readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';

const hash = bytes=>createHash('sha256').update(bytes).digest('hex');
const cacheFormat='coglatas-frontend-emissions-v1';

export function frontend(files,cachePath) {
  const require = createRequire(resolve('frontend/package.json'));
  const ts = require('typescript');
  if (require('./package-lock.json').packages['node_modules/typescript'].version !== ts.version)
    throw Error('Use the locked frontend TypeScript');
  const config = ts.readConfigFile('frontend/tsconfig.json', ts.sys.readFile);
  const options = ts.convertCompilerOptionsFromJson(config.config.compilerOptions,resolve('frontend'));
  if (config.error || options.errors.length) throw Error('Unsupported tsconfig');
  const previous=new Map(), next=[];
  let cacheIdentity, writable=true, reused=0;
  if (cachePath) {
    cacheIdentity=hash(JSON.stringify([process.version,options.options,
      hash(readFileSync(new URL(import.meta.url))),hash(readFileSync(require.resolve('typescript')))]));
    try {
      const cache=JSON.parse(readFileSync(cachePath,'utf8'));
      writable=cache?.format===cacheFormat;
      if (writable && cache.identity===cacheIdentity && Array.isArray(cache.files) && cache.digest===hash(JSON.stringify(cache.files))) {
        for (const entry of cache.files) {
          if (typeof entry?.path==='string' && typeof entry.digest==='string' &&
              Array.isArray(entry.imports) && entry.imports.every(item=>typeof item==='string'))
            previous.set(entry.path,entry);
        }
      }
    } catch (error) {
      if (error.code!=='ENOENT' && !(error instanceof SyntaxError)) throw error;
      writable=error.code==='ENOENT';
    }
  }
  const entries = new Set(files);
  const edges = [];
  for (const source of files.filter(f=>f.endsWith('.ts'))) {
    const root = ts.createSourceFile(source,readFileSync(source,'utf8'),ts.ScriptTarget.Latest,true);
    if (root.parseDiagnostics.length) throw Error('Parse failure '+source);
    const digest=cachePath?hash(root.text):undefined;
    const cached=previous.get(source);
    let imports;
    if (cached && cached.digest===digest) {
      imports=cached.imports;
      reused++;
    } else {
      const emitted=ts.transpileModule(root.text,{fileName:source,compilerOptions:options.options}).outputText;
      const js=ts.createSourceFile('out.js',emitted,ts.ScriptTarget.Latest);
      imports=js.statements.filter(n=>ts.isImportDeclaration(n)||ts.isExportDeclaration(n))
        .flatMap(n=>n.moduleSpecifier?[n.moduleSpecifier.text]:[]);
    }
    if (cachePath) next.push({path:source,digest,imports});
    const runtime=new Set(imports);
    const bindings = new Map();
    function add(node,target,type,evidence,scope='runtime') {
      const line = root.getLineAndCharacterOfPosition(node.getStart()).line+1;
      edges.push({source,target:target??'unknown:dynamic',type,location:source+':'+line,evidence,
        confidence:type.startsWith('angular')?'inferred':'syntax',scope,direct:true,
        resolution:target && (entries.has(target)||target.startsWith('pkg:'))?'resolved':'unresolved'});
    }
    function dependency(node,specifier,type,only=false) {
      let target;
      const name = specifier && ts.isStringLiteralLike(specifier) && specifier.text;
      if (name) {
        const result = ts.resolveModuleName(name,resolve(source),options.options,ts.sys).resolvedModule;
        if (result && !result.isExternalLibraryImport)
          target = relative('.',result.resolvedFileName).replaceAll('\\','/');
        else if (!name.startsWith('.') && !name.startsWith('/'))
          target = 'pkg:'+name.split('/').slice(0,name.startsWith('@')?2:1).join('/');
        else target = 'unknown:'+name;
      }
      const erased = !only && ['import','export'].includes(type) && !runtime.has(name);
      add(node,target,erased?type+'-erased':type,name||'computed',only||erased?'build':'runtime');
      return target;
    }
    for (const n of root.statements) {
      if (ts.isImportDeclaration(n)) {
        const c = n.importClause, b = c?.namedBindings;
        const names = b && ts.isNamedImports(b) ? b.elements : [];
        const only = c?.isTypeOnly || (!c?.name && names.length && names.every(x=>x.isTypeOnly));
        const target = dependency(n,n.moduleSpecifier,only?'import-type':'import',only);
        for (const x of names) {
          if (!only && x.isTypeOnly) add(x,target,'import-type',x.name.text,'build');
          if (!only && !x.isTypeOnly) bindings.set(x.name.text,target);
        }
        if (c?.name && !only) bindings.set(c.name.text,target);
      } else if (ts.isExportDeclaration(n) && n.moduleSpecifier) {
        const only = n.isTypeOnly || (n.exportClause && ts.isNamedExports(n.exportClause)
          && n.exportClause.elements.length && n.exportClause.elements.every(x=>x.isTypeOnly));
        dependency(n,n.moduleSpecifier,only?'export-type':'export',only);
      }
    }
    function visit(n) {
      if (ts.isCallExpression(n)) {
        if (n.expression.kind===ts.SyntaxKind.ImportKeyword) dependency(n,n.arguments[0],'lazy');
        if (n.expression.getText(root)==='inject') {
          const name = n.arguments[0]?.getText(root);
          add(n,bindings.get(name),'angular-inject',bindings.has(name)?name:'local or computed');
        }
      }
      if (ts.isImportTypeNode(n)) dependency(n,n.argument.literal,'import-type',true);
      if (ts.isPropertyAssignment(n) && ['imports','component','providers','canActivate','loadComponent','loadChildren'].includes(n.name.getText(root))) {
        const scan = child => {
          if (ts.isIdentifier(child) && bindings.has(child.text))
            add(child,bindings.get(child.text),'angular-'+n.name.getText(root),child.text);
          ts.forEachChild(child,scan);
        };
        scan(n.initializer);
      }
      ts.forEachChild(n,visit);
    }
    visit(root);
  }
  if (cachePath && writable) {
    const content=JSON.stringify({format:cacheFormat,identity:cacheIdentity,digest:hash(JSON.stringify(next)),files:next});
    const temporary=cachePath+'.'+randomUUID()+'.tmp';
    writeFileSync(temporary,content,{flag:'wx'});
    try {
      renameSync(temporary,cachePath);
    } catch (error) {
      unlinkSync(temporary);
      throw error;
    }
    console.error(JSON.stringify({frontendFiles:next.length,reusedEmissions:reused,cacheBytes:Buffer.byteLength(content)}));
  } else if (cachePath) {
    console.error('Frontend cache file is unrecognized. Completed a fresh scan and left the file untouched.');
  }
  return edges;
}
