import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, constants, statSync} from 'node:fs';
import {join, resolve, dirname} from 'node:path';
import {git} from '../history.mjs';
import {comparisonInputs, reportInputs} from '../evidence.mjs';
import {json} from '../registry.mjs';

const producer = 'tools/architecture/backend';
const products = ['backend.jsonl','symbols.jsonl','compilations.json','ownership.json','migrations.json'];
const receipt = 'compiler-inputs.json';
const hash = data => createHash('sha256').update(data).digest('hex');

// Global declaration and method indexes and the EF export span projects. Never splice
// partial results or stamp an old result with a new revision.
export function fingerprint(projects, identity, load = readFileSync) {
  const files = new Set();
  for (const project of projects) {
    const root = dirname(project);
    const path = join(root, 'obj/Debug/net11.0/architecture.inputs');
    const [assembly, target, ...items] = load(path).toString().trimEnd().split(/\r?\n/);
    assert.ok(assembly && target && items.some(x=>x.startsWith('C')) && items.some(x=>x.startsWith('R')),
      'Incomplete evaluated inputs');
    files.add(project);
    files.add(path);
    files.add(target);
    for (const item of items) {
      assert.match(item,/^[CGRPND].+$/);
      if ('CGRP'.includes(item[0])) files.add(item.slice(1));
    }
  }
  const inputs = [...files].sort().map(file=>[file,hash(load(file))]);
  return hash(JSON.stringify([identity,inputs]));
}

function current() {
  const revision = git('rev-parse','HEAD');
  const analyzer = comparisonInputs(); // also rejects changed or untracked source
  const projects = git('ls-files','--','src/*.csproj').split('\n');
  assert.equal(projects.length,5,'Review the project graph before reusing compiler evidence');
  const sdk = execFileSync('dotnet',['--version'],{encoding:'utf8'}).trim();
  const tool = join(producer,'bin/Debug/net11.0/backend.dll');
  const identity = [revision,analyzer,sdk,process.platform,process.arch,hash(readFileSync(tool))];
  return {revision,analyzer,sdk,inputs:fingerprint(projects,identity)};
}

export function validateCompiler(dir, expected = current()) {
  const manifest = json(join(dir,receipt));
  assert.deepEqual(manifest,{version:1,...expected,files:reportInputs(dir,products)},'Stale compiler evidence');
  const rows = json(join(dir,'compilations.json'));
  assert.equal(rows.length,5);
  assert.equal(new Set(rows.map(row=>row.Assembly)).size,5);
  assert.ok(rows.every(row=>row.revision===expected.revision && row.errors.length===0 && row.publicTypes.length),
    'Incomplete or stale compiler rows');
  return manifest;
}

function compile(dir, prior) {
  const start = performance.now();
  // A fresh locked evaluation is mandatory even for a hit. Only Roslyn and EF
  // observations are reusable. Use an isolated checkout and trusted local receipts.
  const run = (...args)=>execFileSync('dotnet',args,{stdio:'inherit'});
  run('build','src/Coglatas.Web','--no-incremental','-p:RestoreLockedMode=true',
    '-p:CustomAfterMicrosoftCommonTargets='+resolve(producer,'Capture.targets'));
  run('build',producer,'--no-dependencies');
  const expected = current();
  const evaluated = performance.now();
  mkdirSync(dir); // never overwrite an earlier capture
  let reused = false;
  if (prior && existsSync(join(prior,receipt))) {
    try {
      validateCompiler(prior,expected);
      reused = true;
    } catch {
      console.warn('Incompatible or missing compiler evidence. Recomputing the entire backend.');
    }
  }
  if (reused) {
    for (const file of [...products,receipt])
      copyFileSync(join(prior,file),join(dir,file),constants.COPYFILE_EXCL);
  } else {
    run(join(producer,'bin/Debug/net11.0/backend.dll'),dir);
    assert.deepEqual(current(),expected,'Compiler inputs changed during analysis');
    writeFileSync(join(dir,receipt),JSON.stringify({version:1,...expected,files:reportInputs(dir,products)}));
  }
  validateCompiler(dir,expected);
  const metrics = {...expected,reused,projectsReused:reused?5:0,projects:5,
    bytes:[...products,receipt].reduce((n,f)=>n+statSync(join(dir,f)).size,0),
    buildAndHashMs:evaluated-start,semanticAndValidationMs:performance.now()-evaluated};
  writeFileSync(join(dir,'replay.json'),JSON.stringify(metrics));
  console.log(metrics);
}

if (import.meta.main) {
  const [dir,prior,...extra] = process.argv.slice(2);
  assert.ok(dir && !extra.length,'Supply a fresh output directory and optionally a prior capture');
  compile(dir,prior);
}
