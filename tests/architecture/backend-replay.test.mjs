import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {fingerprint,validateCompiler} from '../../tools/architecture/backend/replay.mjs';
import {reportInputs,observationFiles,validateObservation,contractInputs} from '../../tools/architecture/evidence.mjs';

test('evaluated source, configuration and reference closure invalidates as one unit',()=>{
  const project='App.csproj', manifest=join('obj/Debug/net11.0/architecture.inputs');
  const lines=['App','App.dll','Ca.cs','Cpart.cs','Gg.cs','Rref.dll','PDomain.csproj','Npkg','DTRACE'];
  const inputs=new Map([[manifest,lines.join('\n')],[project,'sdk'],['App.dll','binary'],
    ['a.cs','partial class A {}'],['part.cs','partial class A {}'],['g.cs','generated'],
    ['Domain.csproj','project'],['ref.dll','reference']]);
  const key=(map=inputs,identity='revision')=>fingerprint([project],identity,file=>{
    assert.ok(map.has(file),'missing '+file);
    return Buffer.from(map.get(file));
  });
  const baseline=key();
  assert.equal(key(),baseline);
  for (const file of inputs.keys()) {
    if (file!==manifest) assert.notEqual(key(new Map(inputs).set(file,'changed')),baseline);
    const absent=new Map(inputs);
    absent.delete(file);
    assert.throws(()=>key(absent),/missing/);
  }
  for (const source of ['interface IA {}','partial class A { int F()=>1; }',
    'class A<T> where T : struct {}','static class A { public static int F(this int x)=>x; }'])
    assert.notEqual(key(new Map(inputs).set('a.cs',source)),baseline);
  for (const change of [s=>s+'\nCnew.cs',s=>s.replace('Ca.cs','Cnew.cs'),s=>s.replace('Ca.cs\n',''),
    s=>s.replace('TRACE','DEBUG'),s=>s.replace('Npkg','Nother')])
    assert.notEqual(key(new Map(inputs).set('new.cs','partial class A {}').set(manifest,change(inputs.get(manifest)))),baseline);
  assert.notEqual(key(inputs,'other revision'),baseline);
});

test('compiler replay rejects stale, truncated and mixed sidecars even with matching row count',t=>{
  const dir=mkdtempSync(join(tmpdir(),'compiler-proof-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const expected={revision:'current',inputs:'inputs',sdk:'sdk',analyzer:'analyzer'};
  const products=['backend.jsonl','symbols.jsonl','compilations.json','ownership.json','migrations.json'];
  const write=(file,value)=>writeFileSync(join(dir,file),JSON.stringify(value));
  for(const name of products) write(name,[]);
  const rows=Array.from({length:5},(_,i)=>({revision:'current',Assembly:String(i),errors:[],publicTypes:['A']}));
  const seal=()=>{
    write('compilations.json',rows);
    write('compiler-inputs.json',{version:1,...expected,files:reportInputs(dir,products)});
  };
  seal();
  validateCompiler(dir,expected);
  for (const field of Object.keys(expected))
    assert.throws(()=>validateCompiler(dir,{...expected,[field]:'changed'}),/Stale/);
  write('symbols.jsonl',['changed']);
  assert.throws(()=>validateCompiler(dir,expected),/Stale/);
  rows[2].revision='old';
  seal();
  assert.throws(()=>validateCompiler(dir,expected),/stale compiler rows/);
});

test('current projections reject stale input sets and same-count edge or catalog replacement',t=>{
  const dir=mkdtempSync(join(tmpdir(),'observation-proof-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const write=(file,value)=>writeFileSync(join(dir,file),JSON.stringify(value));
  const missing=[];
  const catalog=join(dir,'contract-inventory.json');
  for(const file of ['inventory.json','history.json','compilations.json','compiler-inputs.json',
      'stewardship.json','contract-inventory.json','edges.jsonl']) write(file,{revision:'current'});
  write('summary.json',{revision:'current',missing});
  write('observation-inputs.json',{revision:'current',comparisonInputs:'tool',files:observationFiles(dir,missing)});
  const inputs=contractInputs(dir,catalog);
  validateObservation(dir,'current','tool');
  assert.throws(()=>validateObservation(dir,'new','tool'),/Stale summary/);
  for (const file of ['edges.jsonl','inventory.json','history.json','stewardship.json','compiler-inputs.json']) {
    write(file,{revision:'replacement'});
    assert.throws(()=>validateObservation(dir,'current','tool'),/Observation files changed/);
    write(file,{revision:'current'});
  }
  write('contract-inventory.json',{revision:'replacement'});
  assert.notDeepEqual(inputs,contractInputs(dir,catalog));
});
