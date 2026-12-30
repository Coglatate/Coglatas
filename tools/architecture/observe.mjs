import {validateCompiler} from './backend/replay.mjs';
import {existsSync,mkdirSync,writeFileSync} from 'node:fs';
import {isAbsolute,join,relative,resolve,sep} from 'node:path';
import {graph} from './graph.mjs';
import {frontend} from './frontend.mjs';
import {read,json,owners} from './registry.mjs';
import {git,history} from './history.mjs';
import {comparisonInputs,reportInputs} from './evidence.mjs';

const start = performance.now();
const [dir,cachePath,...unexpected] = process.argv.slice(2);
if (!dir || unexpected.length) throw Error('Supply output directory and optionally a frontend cache file');
if (cachePath && ['.',dir].some(root=>{
  const offset=relative(resolve(root),resolve(cachePath));
  return !isAbsolute(offset) && offset!=='..' && !offset.startsWith('..'+sep);
})) throw Error('Keep the frontend cache outside the checkout and report directory');
mkdirSync(dir,{recursive:true});
const save = (name,data)=>writeFileSync(join(dir,name+'.json'),JSON.stringify(data,null,2)+'\n');
const revision = git('rev-parse','HEAD');
const inputs = comparisonInputs();
if (git('status','--porcelain','--','src','frontend/src','frontend/package.json','frontend/tsconfig.json','tools/projectide-preview'))
  throw Error('Dirty product inputs');
const files = git('ls-files','-z').split('\0').filter(Boolean).sort();
const registry = json('architecture/modules.json');
const production = files.filter(f=>/^(src|frontend\/src|tools\/projectide-preview)\//.test(f)
  && /\.(cs|ts|html|css|scss|py)$/.test(f) && !/(\.(spec|stories)\.ts|\/test_[^/]+\.py)$/.test(f));
const {ownership,gaps} = owners(registry,production);
const ids = registry.modules.map(m=>m.id);
const backend = join(dir,'backend.jsonl');
const missing = [];
const edges = frontend(production.filter(p=>p.startsWith('frontend/')),cachePath).map(e=>({...e,revision}));
if (existsSync(backend)) {
  validateCompiler(dir);
  for (const line of read(backend).trim().split('\n')) {
    const e = JSON.parse(line);
    if (e.revision!==revision) throw Error('Stale backend '+e.revision);
    edges.push(e);
  }
} else missing.push('backend');
function sidecar(name) {
  const path=join(dir,name+'.json');
  const rows=existsSync(path)?json(path):[];
  if (!Array.isArray(rows)||!rows.length) missing.push(name);
  return rows;
}
const compilations=sidecar('compilations');
const diagnostics=compilations.flatMap(c=>c.errors);
if (diagnostics.length) missing.push('complete compilation');
if (new Set(compilations.map(c=>c.Assembly)).size!==5) missing.push('five assemblies');
sidecar('migrations');
const physical=sidecar('ownership'), data=sidecar('stewardship');
if (physical.length!==data.length || [...physical,...data].some(r=>r.revision!==revision))
  throw Error('Inconsistent data inventory');
const tables=new Map(data.map(r=>[r.table,r.proposedOwner]));
const entities=new Map(data.map(r=>[r.entity,r]));
if (data.some(r=>!ids.includes(r.proposedOwner))) throw Error('Unknown data owner');
for (const e of edges) {
  e.from=ownership[e.source];
  e.to=ownership[e.target];
  if (['data','write','mutation'].includes(e.type)) {
    const row=entities.get(e.evidence.slice(0,e.evidence.lastIndexOf('.')));
    e.to=row?.proposedOwner;
    e.table=row?.table;
  } else if (e.type==='foreignKey') {
    e.from=tables.get(e.evidence.split('(')[0]);
    e.to=tables.get(e.evidence.split(' -> ')[1]?.split(' ')[0]);
  }
}
const historyData = history(ownership,revision);
if (historyData.shallow || historyData.commits<100) missing.push('history');
save('history',historyData);
const matrix = {}, seen = new Map(), projections = {};
const add = (view,e,source,target)=>{
  if (!source || !target || source===target || e.resolution!=='resolved') return;
  const key = JSON.stringify([view,source,target,e.type]);
  if (!seen.has(key)) {
    seen.set(key,true);
    (projections[view]??=[]).push({...e,source,target,sourcePath:e.source,targetPath:e.target});
  }
};
const modules = registry.modules.map(m=>({...m,sourcePaths:[],frontendPaths:[],assemblyIdentities:[],
  namespaces:[],entryPoints:[],internals:[],ownedDataCandidates:[],contracts:[],runtime:[],build:[],
  testCandidates:[],evidence:{revision,issue:3900}}));
const byId = new Map(modules.map(m=>[m.id,m]));
for (const [file,id] of Object.entries(ownership)) {
  const m = byId.get(id);
  m.sourcePaths.push(file);
  if (file.startsWith('frontend/')) m.frontendPaths.push(file);
  if (file.startsWith('src/')) m.assemblyIdentities.push(file.split('/')[1]);
  if (/Controller\.cs$|\.api\.ts$|preview\.py$/.test(file)) m.entryPoints.push(file);
  else if (/\/(I[A-Z]\w+|\w+Dtos)\.cs$|\.(types|models)\.ts$/.test(file)) m.contracts.push(file);
  else m.internals.push(file);
  if (file.includes('/Entities/')) m.ownedDataCandidates.push(file);
}
for (const e of edges) {
  const a=e.from, b=e.to;
  if (a && e.sourceNamespace) byId.get(a).namespaces.push(e.sourceNamespace);
  if (e.type==='project') add('project',e,e.source,e.target);
  if (e.type==='assembly') add('assembly',e,e.sourceAssembly,e.targetAssembly);
  add('namespace',e,e.sourceNamespace,e.targetNamespace);
  if (a && e.target.startsWith('pkg:')) byId.get(a)[e.scope==='runtime'?'runtime':'build'].push(e.target);
  if (!a || !b || a===b || e.resolution!=='resolved') continue;
  byId.get(a)[e.scope==='runtime'?'runtime':'build'].push(b);
  const row = (matrix[a]??={})[b]??={};
  row[e.type]=(row[e.type]??0)+1;
  add('combined',e,a,b);
  add('type-'+e.type,e,a,b);
  if (e.scope==='runtime') add('runtime',e,a,b);
  if (['data','write','transaction','event'].includes(e.type)) add(e.type,e,a,b);
}
for (const m of modules) {
  for (const key of ['namespaces','assemblyIdentities','build','runtime']) m[key]=[...new Set(m[key])].sort();
  m.testCandidates=files.filter(f=>/(^tests\/.*\.cs|\.spec\.ts)$/.test(f) && f.toLowerCase().includes(m.contractHint.toLowerCase()));
  m.reviewDirections=[...new Set([...m.build,...m.runtime])].filter(id=>ids.includes(id)&&!m.allowed.includes(id));
}
const views = {};
for (const view of new Set(['project','assembly','namespace','runtime','event','data','transaction','combined',...Object.keys(projections)].values())) {
  const pairs = projections[view]??[];
  views[view] = {edges:pairs.length,...graph(pairs,view==='combined'?ids:[])};
}
for (const [name,view] of Object.entries(views)) for (const cycle of view.cycles) {
  const dataRisk=['data','transaction','write','foreignKey','mutation'].some(t=>cycle.categories.includes(t));
  cycle.impact=dataRisk?'Potential joint consistency boundary':'Coupled build or consumption';
  cycle.review=dataRisk?'Check table owners, transaction scope and authority before moving writes':
    'Confirm ownership, remove unused references, then invert through a provider contract';
  cycle.scope={participants:cycle.members.length,view:name};
  cycle.issue=dataRisk?3904:3901;
}
const unresolved=edges.filter(e=>e.resolution!=='resolved');
const unassigned=edges.filter(e=>e.resolution==='resolved' && (!e.from || !e.to) && !e.target.startsWith('pkg:'));
const summary = {revision,diagnostics,modules:ids.length,files:production.length,gaps:gaps.length,missing,edges:edges.length,
  unresolved:unresolved.length,unassigned:unassigned.length,
  views:Object.fromEntries(Object.entries(views).map(([k,v])=>[k,[v.edges,v.cycles.length]]))};
for (const m of modules) {
  m.tables=data.filter(r=>r.proposedOwner===m.id).map(r=>r.table);
  m.crossWrites=edges.filter(e=>e.type==='write'&&e.from===m.id&&e.to&&e.to!==e.from&&e.resolution==='resolved').length;
}
save('inventory',{revision,production,gaps,modules,components:files.filter(f=>/\.(slnx?|csproj|targets|props|fsproj|vbproj)$|(^|\/)(package|angular|global|dotnet-tools)\.json$|Dockerfile|^(deploy|infra|scripts|tools|\.github\/workflows)\//.test(f))});
save('matrix',matrix);
save('views',views);
save('summary',summary);
save('unresolved',{unresolved,unassigned});
writeFileSync(join(dir,'edges.jsonl'),edges.map(e=>JSON.stringify(e)).join('\n')+'\n');
const reportFiles=['inventory.json','summary.json','edges.jsonl'];
if (!missing.includes('compilations')) reportFiles.push('compilations.json');
save('observation-inputs',{revision,comparisonInputs:inputs,frontendCacheUsed:Boolean(cachePath),files:reportInputs(dir,reportFiles)});
writeFileSync(join(dir,'modules.dot'),'digraph modules {\n'+Object.entries(matrix).flatMap(([a,r])=>Object.keys(r).map(b=>'  "'+a+'" -> "'+b+'";')).join('\n')+'\n}\n');
console.log({...summary,elapsedMs:Math.round(performance.now()-start),peakKiB:process.resourceUsage().maxRSS});
if (gaps.length || missing.length) process.exitCode=2;
