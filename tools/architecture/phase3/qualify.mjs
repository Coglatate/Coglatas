import {validateObservation,contractInputs} from '../evidence.mjs';
import {validateCompiler} from '../backend/replay.mjs';
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {read,json} from '../registry.mjs';
import {git} from '../history.mjs';
import {digest,reconcile,historicalGraph} from './resolution.mjs';
import {analyze,project,exclusion} from './projections.mjs';
import {inventory,assess,compare} from './modules.mjs';

const start=performance.now();
const args=process.argv.slice(2);
const current=args[0]==='--current';
if (current) args.shift();
const [dir,out]=args;
assert.ok(dir && out && args.length<=3 && resolve(dir)!==resolve(out),'Use separate input and output directories');
const contracts=args[2]??join(dir,'contract-inventory.json');
mkdirSync(out,{recursive:true});
const save=(file,obj)=>writeFileSync(join(out,file),typeof obj==='string'?obj:JSON.stringify(obj,null,2)+'\n');
const raw=p=>read(join(dir,p));
const load=p=>json(join(dir,p+'.json'));
const lines=p=>raw(p+'.jsonl').trim().split('\n').map(JSON.parse);
const summary=load('summary'), input=load('inventory'), tables=load('stewardship');
const history=load('history');
assert.deepEqual([...summary.diagnostics,...summary.missing,...input.gaps],[]);
assert.equal(summary.revision,input.revision);
const originalRevision='11107b849502fbbac4c4f3519f390df5ecf5b78a';
const originalDigest='d8d0fa8282acaeecf71b2d0814100a729dbb022041734e9a4fe1e30cb7487c84';
const observed=lines('edges');
assert.ok(observed.every(e=>e.revision===summary.revision));
assert.ok(tables.every(t=>t.revision===summary.revision));
const delta=current?null:historicalGraph(observed,originalRevision,originalDigest);
if (current) {
  validateObservation(dir);
  validateCompiler(dir);
  assert.deepEqual(json(join(dirname(contracts),'contract-inputs.json')),contractInputs(dir,contracts),'Stale catalog');
  assert.equal(git('rev-parse','HEAD'),summary.revision,'Use the checkout that produced the observation');
  assert.equal(git('status','--porcelain'),'','Use a clean checkout for current qualification');
  assert.equal(observed.length,summary.edges,'Observation edge count changed');
  assert.equal(history.last,summary.revision,'History and observation revisions differ');
}
const lineage=current?{
  mode:'current',revision:summary.revision,node:process.version,
  analyzerTree:git('rev-parse','HEAD:tools/architecture'),
  inputs:Object.fromEntries(['summary.json','inventory.json','history.json','stewardship.json','edges.jsonl','symbols.jsonl']
    .map(path=>[path,digest(raw(path))]).concat([['contract-inventory.json',digest(read(contracts))]])),
}: {originalRevision,originalDigest};
const {ids,ownership}=inventory(input);
const {edges,rows,fixes}=reconcile(observed,lines('symbols'),ownership,
  Object.fromEntries(tables.map(r=>[r.table,r.proposedOwner])));
assert.equal(rows.length,summary.unresolved);
assert.equal(fixes.length,summary.unassigned);
const count=(a,field)=>Object.fromEntries(Object.entries(Object.groupBy(a,e=>e[field])).map(([k,g])=>[k,g.length]));
const counts=current?{observedUnresolved:rows.length}:{original:rows.length};
const resolution={...lineage,...counts,classification:count(rows,'classification'),
  outcomes:count(rows,'resolution'),endpoints:count(fixes,'classification'),unknown:count(rows.filter(r=>r.resolution==='unresolved'),'classification')};
save('unresolved-reconciliation.json',{...lineage,rows});
save('endpoint-resolution.json',fixes);
save('unresolved-classification.json',resolution);
const catalog=json(contracts);
assert.equal(catalog.revision,summary.revision);
const events=catalog.records.filter(r=>r.kind==='event');
assert.equal(new Set(events.map(r=>r.id)).size,18,'Review changed event catalog');
for (const r of events) {
  assert.ok(ownership[r.path] && ownership[r.path]===r.currentOwner);
  for (const [type,locations] of [['event-provider',r.providerEvidence],['event-consumer',r.consumerEvidence]]) {
    for (const location of locations) {
      const source=location.split(':')[0];
      assert.ok(ownership[source]);
      edges.push({id:digest(JSON.stringify([r.id,location,type])),type,location,source,target:r.path,
        from:ownership[source],to:r.currentOwner,evidence:r.id,scope:'runtime',direct:true,
        confidence:'inferred',revision:summary.revision,resolution:'resolved',origin:'contract-key'});
    }
  }
}
assert.equal(new Set(edges.map(e=>e.id)).size,edges.length);
save('canonical.jsonl',edges.map(e=>JSON.stringify(e)).join('\n')+'\n');
const afterResolution=performance.now();
const summaries=project(edges,ids,save);
save('comparison.json',summaries);
const afterProjection=performance.now();
const modules=assess(input,history,edges,tables,save);
const candidates=compare(edges,ids,tables,ownership);
save('candidates.json',candidates);
const compact=Object.fromEntries(Object.entries(candidates).map(([id,{nodes,changed,...rest}])=>
  [id,{nodes:nodes.length,changed:changed.length,...rest}]));
const tests={
  host:e=>e.from==='host'||e.to==='host',
  persistence:e=>e.from==='persistence'||e.to==='persistence',
  shared:e=>e.from==='shared'||e.to==='shared',
  di:e=>!exclusion('G08',e)||['registration','injection'].includes(e.type),
  entities:e=>e.target.includes('/Entities/')&&e.to==='shared',
  seed:e=>e.source.endsWith('Seed.cs')||e.target.endsWith('Seed.cs'),
  staging:e=>e.type==='write',
  fk:e=>e.type==='foreignKey',
  authorization:e=>e.type==='call'&&/(?:Authoriz|CanManage|Capability)/.test(e.evidence),
  surface:e=>!exclusion('G04',e)
};
const ablations={};
const measured=observed.filter(e=>e.from&&e.to&&e.resolution==='resolved'&&e.from!==e.to);
for (const [name,drop] of Object.entries({none:()=>false,...tests,
    composition:e=>tests.host(e)||tests.persistence(e)||tests.shared(e)||tests.seed(e)||tests.di(e)})) {
  const subset=measured.filter(e=>!drop(e));
  const {cyclic,largest,cycles}=analyze(subset,ids,'baseline');
  ablations[name]={removed:measured.length-subset.length,cyclic,largest,members:cycles.map(c=>c.members)};
}
save('ablations.json',ablations);
save('overview.json',{revision:summary.revision,resolution,candidates:compact,
  modules:count(modules,'decision'),projections:summaries});
save('source-delta.json',delta??lineage);
console.log(JSON.stringify({resolution,candidates:compact,validationAndResolutionMs:afterResolution-start,
  projectionMs:afterProjection-afterResolution,totalMs:performance.now()-start,peakKiB:process.resourceUsage().maxRSS}));
