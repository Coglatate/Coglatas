import {validateCompiler} from './backend/replay.mjs';
import {join} from 'node:path';
import {existsSync,statSync,writeFileSync} from 'node:fs';
import {json,read} from './registry.mjs';
import {evaluate,regression} from './rules.mjs';
import {inventory} from './identity.mjs';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {comparisonInputs,compilationMatches,reportInputs,validateBaseline} from './evidence.mjs';

const [dir,date,baseline] = process.argv.slice(2);
const report=json(join(dir,'inventory.json'));
const summary=json(join(dir,'summary.json'));
const inputs=json(join(dir,'observation-inputs.json'));
const currentInputs=comparisonInputs();
if (!summary.missing.includes('backend')) validateCompiler(dir);
assert.equal(inputs.revision,report.revision,'Stale observation inputs');
assert.equal(inputs.comparisonInputs,currentInputs,'Analyzer or configuration changed since observation');
const reportFiles=['inventory.json','summary.json','edges.jsonl'];
if (!summary.missing.includes('compilations')) reportFiles.push('compilations.json');
assert.deepEqual(inputs.files,reportInputs(dir,reportFiles),'Observation files changed');

const edges=[], packages=new Set(), bindings=[];
const expectedBindings=['ProjectActivationService.cs -> Coglatas.Application.Projects.IProjectAuthorizationService.CanManageProject'];
const destination=join(dir,'findings.json');
if (baseline && existsSync(destination)) {
  const a=statSync(baseline,{bigint:true}), b=statSync(destination,{bigint:true});
  if (a.dev===b.dev && a.ino===b.ino) throw Error('Use separate baseline and output files');
}
const prior=baseline?json(baseline):null;
const deps=json('frontend/package.json');
const lines=read(join(dir,'edges.jsonl')).trim().split('\n');
if (lines.length!==summary.edges) throw Error('Edge count mismatch');
for (const line of lines) {
  const e=JSON.parse(line);
  if(e.revision!==report.revision) throw Error('Stale edge');
  if(e.type==='call' && e.resolution==='resolved' && e.source==='src/Coglatas.Application/Projects/ProjectActivationService.cs')
    bindings.push('ProjectActivationService.cs -> '+e.evidence);
  if (e.source.startsWith('frontend/') && e.target.startsWith('pkg:')) packages.add(e.target.slice(4));
  const source=e.from,target=e.to;
  if ((!source || !target) && !['assembly','project'].includes(e.type)) continue;
  const ui=e.source.startsWith('frontend/')||e.sourceAssembly==='Coglatas.UI.Core';
  const persistence=e.target.includes('/Persistence/') || (['project','assembly'].includes(e.type)
    && e.target.includes('/Coglatas.Infrastructure/'));
  edges.push({source:source??e.source,target:target??e.target,type:e.type,resolution:e.resolution,ui,persistence,
    internal:e.target.includes('/internal/') || persistence || e.targetNamespace?.split('.').includes('Internal'),
    path:e.source,symbol:e.evidence});
}
const widths=inventory();
if(report.revision!==widths.revision || summary.revision!==report.revision) throw Error('Stale report');
const compilations=summary.missing.includes('compilations')?[]:json(join(dir,'compilations.json'));
const currentCompilation=compilationMatches(compilations,report.revision);
const api=currentCompilation?compilations.flatMap(c=>c.publicTypes.map(t=>c.Assembly+' '+t)):[];
const unavailable=['ARCH-001','ARCH-002','ARCH-012',...summary.missing];
if (!currentCompilation) unavailable.push('ARCH-007');
const comparison={version:1,revision:report.revision,comparisonInputs:currentInputs,unavailable,
  frontendCacheUsed:inputs.frontendCacheUsed,
  complete:inputs.frontendCacheUsed===false && api.length>0 && summary.gaps===0 &&
    summary.missing.length===0 && summary.diagnostics.length===0};
if (baseline) validateBaseline(comparison,prior,(from,to)=>
  spawnSync('git',['merge-base','--is-ancestor',from,to]).status===0);
const findings=evaluate({edges,packages:[...packages],declared:Object.keys(deps.dependencies),
  widths:widths.hits,bindings,expectedBindings:summary.missing.includes('backend')?[]:expectedBindings,api,previousApi:prior?.api??[],manifestErrors:[]},
  date,json('architecture/exceptions.json'));
const counts=Object.fromEntries([...new Set(findings.map(x=>x.id))].sort().map(id=>[id,findings.filter(x=>x.id===id).length]));
writeFileSync(destination,JSON.stringify({...comparison,reportInputs:inputs.files,asOf:date,
  exceptionPolicy:reportInputs('architecture',['exceptions.json'])['exceptions.json'],
  apiCompared:Boolean(baseline),counts,api,findings},null,2));
console.log({counts,unavailable});
if (baseline) {
  const fresh=regression(findings,prior.findings);
  console.log({newFindings:fresh.length});
  if(fresh.length) process.exitCode=1;
}
