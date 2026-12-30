import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {git} from './history.mjs';
import {json} from './registry.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');

export function comparisonInputs() {
  const paths = ['architecture/modules.json', 'frontend/tsconfig.json', 'global.json', 'tools/architecture'];
  if (git('status','--porcelain','--untracked-files=all')) throw Error('Use a clean checkout for architecture evidence');
  const tree = git('ls-tree','-r','-z','HEAD','--',...paths);
  const typescript=json('frontend/package-lock.json').packages['node_modules/typescript'];
  return digest(JSON.stringify([process.version,tree,typescript.version,typescript.integrity]));
}

export function reportInputs(dir, names) {
  return Object.fromEntries(names.map(name=>[name,digest(readFileSync(join(dir,name)))]));
}

export function compilationMatches(rows, revision) {
  return Array.isArray(rows) && rows.length>0 && rows.every(row=>row.revision===revision);
}

export function validateBaseline(current, prior, isAncestor) {
  assert.ok(prior && typeof prior==='object' && !Array.isArray(prior),'Expected a baseline report object');
  assert.equal(prior.version,1,'Regenerate the baseline with the current observer');
  assert.ok(current.complete===true && prior.complete===true,'Incomplete comparison');
  assert.equal(current.comparisonInputs,prior.comparisonInputs,'Analyzer or configuration changed');
  assert.deepEqual(current.unavailable,prior.unavailable,'Rule coverage changed');
  assert.ok(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(prior.revision),'Invalid baseline revision');
  assert.ok(isAncestor(prior.revision,current.revision),'Baseline revision is outside candidate history');
  assert.ok(Array.isArray(prior.api) && prior.api.length && Array.isArray(prior.findings),'Incomplete baseline findings');
}

export function observationFiles(dir, missing) {
  const names=['inventory.json','summary.json','edges.jsonl','history.json'];
  if (!missing.includes('compilations')) names.push('compilations.json');
  if (!missing.includes('backend')) names.push('compiler-inputs.json','stewardship.json');
  return reportInputs(dir,names);
}

export function validateObservation(dir, revision=git('rev-parse','HEAD'), analyzer=comparisonInputs()) {
  const inputs=json(join(dir,'observation-inputs.json'));
  const summary=json(join(dir,'summary.json'));
  assert.equal(summary.revision,revision,'Stale summary');
  assert.equal(inputs.revision,revision,'Stale observation inputs');
  assert.equal(inputs.comparisonInputs,analyzer,'Analyzer or configuration changed since observation');
  assert.deepEqual(inputs.files,observationFiles(dir,summary.missing),'Observation files changed');
  return inputs;
}

export function contractInputs(dir, catalog) {
  return {observation:reportInputs(dir,['observation-inputs.json']),
    catalog:digest(readFileSync(catalog))};
}
