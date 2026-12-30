import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {test} from 'node:test';
import {frontend} from '../../tools/architecture/frontend.mjs';
import {graph} from '../../tools/architecture/graph.mjs';

test('warm frontend observations match fresh graphs across source and resolver changes',()=>{
  const original=process.cwd();
  const require=createRequire(resolve('frontend/package.json'));
  const typescript=dirname(dirname(require.resolve('typescript')));
  const lock=require('./package-lock.json');
  const fixture=mkdtempSync(join(tmpdir(),'coglatas-frontend-cache-'));
  try {
    mkdirSync(join(fixture,'frontend','node_modules'),{recursive:true});
    symlinkSync(typescript,join(fixture,'frontend','node_modules','typescript'),'junction');
    process.chdir(fixture);
    writeFileSync('frontend/package.json','{}');
    writeFileSync('frontend/package-lock.json',JSON.stringify(lock));
    writeFileSync('frontend/tsconfig.json','{"compilerOptions":{"module":"esnext","moduleResolution":"bundler"}}');
    const a='frontend/a.ts', b='frontend/b.ts', c='frontend/c.ts', cache='cache.json';
    const compare=files=>{
      const reused=frontend(files,cache), fresh=frontend(files);
      assert.deepEqual(reused,fresh);
      assert.deepEqual(graph(reused,files),graph(fresh,files));
      return reused;
    };

    writeFileSync(a,"import { b } from './b'; export const a = () => b();");
    writeFileSync(b,"import { a } from './a'; export const b = () => a();");
    const first=compare([a,b]);
    assert.equal(graph(first,[a,b]).cycles.length,1);
    assert.deepEqual(compare([a,b]),first);

    renameSync(b,c);
    const renamed=compare([a,c]);
    assert.equal(renamed.find(edge=>edge.source===a).resolution,'unresolved');
    assert.equal(graph(renamed,[a,c]).cycles.length,0);
    assert.equal(JSON.parse(readFileSync(cache,'utf8')).files.some(file=>file.path===b),false);

    writeFileSync(a,"import type { Item } from './c'; export const a = (item: Item) => item;");
    writeFileSync(c,'export interface Item { id: string }');
    assert.equal(compare([a,c]).find(edge=>edge.source===a).type,'import-type');

    writeFileSync('frontend/tsconfig.json','{"compilerOptions":{"module":"esnext","moduleResolution":"node"}}');
    compare([a,c]);
    rmSync(c);
    const remaining=compare([a]);
    assert.equal(remaining.find(edge=>edge.source===a).resolution,'unresolved');

    writeFileSync(cache,'{ interrupted');
    assert.deepEqual(compare([a]),remaining);
    assert.equal(readFileSync(cache,'utf8'),'{ interrupted');
  } finally {
    process.chdir(original);
    rmSync(fixture,{recursive:true,force:true});
  }
});
