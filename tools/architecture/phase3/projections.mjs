import assert from 'node:assert/strict';
import {graph} from '../graph.mjs';

const business = new Set('workspace group tenant auth iam project task projectide planning forms feedback messaging files notification calendar search audit integration announcement student artifact'.split(' '));
const types = 'import angular-providers import-erased lazy angular-component angular-canActivate angular-imports angular-inject import-type inherits implements type call injection constraint project assembly mutation transaction event event-provider event-consumer resolution extension registration attribute package write data sql foreignKey export export-type export-erased angular-loadComponent angular-loadChildren runtime'.split(' ');
const surface = p => /\/(?:I[A-Z]\w*|\w*(?:Dtos?|Contracts?|Controller|Requests?|Responses?|Events?))\.cs$|\.(?:types|models|api)\.ts$/.test(p);
const fixture = p => /Seed\.cs$|\/(?:Testing|Tests|Fixtures)\/|\.(?:stories|spec)\.ts$|\/test_[^/]+\.py$/.test(p);
const contract = e => surface(e.target) || surface(e.source);
const external = e => e.to?.startsWith('pkg:') || e.to?.startsWith('external-type:') || ['STANDARD_LIBRARY','EXTERNAL_PACKAGE'].includes(e.classification);
const di = e => ['registration','injection','angular-inject','angular-providers'].includes(e.type) || e.classification==='DEPENDENCY_INJECTION';
const policy = [
  ['Complete observed',()=>true],
  ['Production candidates',()=>true],
  ['Business implementation',e=>business.has(e.from) && (!e.to || business.has(e.to)) &&
    /^src\/Coglatas\.(Domain|Application)\//.test(e.source) &&
    !['foreignKey','registration','project','assembly','package'].includes(e.type)],
  ['Public surface candidates',contract],
  ['Implementation outside surface',e=>!contract(e)],
  ['Compile and assembly',e=>e.scope==='build'||['import','export','call','extension','injection','attribute','constraint','inherits','implements','type','project','assembly'].includes(e.type)],
  ['Potential runtime',e=>(e.scope==='runtime'||di(e)) && e.type!=='foreignKey'],
  ['DI and resolution',e=>di(e)||e.type==='resolution'],
  ['Possible reads',e=>['data','sql'].includes(e.type)],
  ['Possible writes',e=>['write','mutation','sql'].includes(e.type)],
  ['Foreign keys',e=>e.type==='foreignKey'],
  ['Transaction calls',e=>e.type==='transaction'],
  ['Event signals',e=>['event','event-provider','event-consumer'].includes(e.type)],
  ['Frontend features',e=>e.source.startsWith('frontend/')],
  ['Build and packages',e=>['package','project','assembly'].includes(e.type)||e.target.startsWith('pkg:')],
  ['Composition',e=>['host','client'].includes(e.from)||e.type==='registration'||e.type==='angular-providers'],
  ['Seed and fixtures',()=>true],
  ['External targets',external]
];

export const views = Object.fromEntries(policy.map(([name,match],i)=>['G'+String(i+1).padStart(2,'0'),{name,match}]));
export function exclusion(view,e) {
  assert.ok(types.includes(e.type),'Unhandled dependency '+e.type);
  assert.ok(['resolved','unresolved','invalid'].includes(e.resolution));
  if (view==='G01') return null;
  if (e.resolution==='invalid') return 'not-an-invocation';
  const test = fixture(e.source)||fixture(e.target);
  if (view==='G17') return test ? null : 'non-fixture';
  if (test) return 'fixture';
  return views[view].match(e)?null:'outside-'+view;
}

function explain(view,cycle) {
  const contains = id=>cycle.members.includes(id);
  const [classification,why,review] =
    view==='G11'?['VALID_REFERENTIAL_INTEGRITY','Model constrains deletion order','Preserve keys and test tenant and delete behavior'] :
    view==='G10'||view==='G12'?['UNRESOLVED','Staging or coordination can span owners','Join the write ledger and prove rollback before moving a command'] :
    view==='G03'?['INTERNAL_IMPLEMENTATION_COUPLING','Feature references survive removal of technical owners','Inspect call direction and invert only through an owned operation'] :
    (contains('host')||contains('client')) && cycle.members.length>2?['UNRESOLVED','Mixed composition can hide business cycles','Compare induced G03 and G10 and inspect wiring witnesses'] :
    contains('host')||contains('client')?['EXPECTED_COMPOSITION','Includes wiring or routing, which can mask inner cycles','Review G03, G05 and G10 separately before accepting composition'] :
    contains('shared')||contains('persistence')?['INTENTIONAL_SHARED_INFRASTRUCTURE','Shared files or adapters participate','Separate provider declarations from file ownership and inspect each remaining pair'] :
    ['INTERNAL_IMPLEMENTATION_COUPLING','Mutual static reachability','Review owner interfaces and covering tests before a split'];
  return {...cycle,classification,why,review,confidence:'inferred',verdict:'review'};
}

// Count sites independently of the simple directed graph. Keep a representative
// per typed direction for witnesses. Self references stay in the site inventory.
export function analyze(edges,ids,view) {
  const matrix={}, pairs=new Map(), counts={resolved:0,unresolved:0,invalid:0};
  let peak=0, directions=0;
  for (const e of edges) {
    counts[e.resolution]++;
    if (e.resolution!=='resolved' || e.from===e.to) continue;
    assert.ok(e.from && e.to);
    const cells=(matrix[e.from]??={});
    const cell=(cells[e.to]??={sites:0,types:{}});
    peak=Math.max(peak,++cell.sites);
    if (cell.sites===1) directions++;
    cell.types[e.type]=(cell.types[e.type]??0)+1;
    const k=JSON.stringify([e.from,e.to,e.type]);
    if (!pairs.has(k) || pairs.get(k).id>e.id) pairs.set(k,{source:e.from,target:e.to,type:e.type,
      location:e.location,id:e.id,resolution:e.resolution});
  }
  const {cycles,metrics}=graph([...pairs.values()],ids);
  const component=new Map(cycles.flatMap(c=>c.members.map(m=>[m,c.members[0]])));
  const representative=m=>component.get(m)??m;
  const dag=new Set();
  for (const p of pairs.values()) {
    const a=representative(p.source), b=representative(p.target);
    if (a!==b) dag.add(a+' -> '+b);
  }
  const cross=Object.values(matrix).flatMap(r=>Object.values(r)).reduce((a,c)=>a+c.sites,0);
  return {view,nodes:metrics.length,edges:edges.length,...counts,cross,directions,concentration:cross?peak/cross:null,
    scc:metrics.length-component.size+cycles.length,cyclic:cycles.length,
    largest:Math.max(metrics.length?1:0,...cycles.map(c=>c.members.length)),
    dag:[...dag].sort(),metrics,cycles:cycles.map(c=>explain(view,c)),matrix};
}

export function project(edges,ids,save) {
  const exclusions = edges.map(e=>({id:e.id,reasons:{}}));
  const summaries={};
  for (const [view,{name}] of Object.entries(views)) {
    const include=[];
    edges.forEach((e,i)=>{
      const reason=exclusion(view,e);
      if (reason) exclusions[i].reasons[view]=reason;
      else include.push(e);
    });
    const {matrix,metrics,cycles,dag,...summary}=analyze(include,ids,view);
    summaries[view]={name,...summary};
    save(view+'.json',{name,...summary,matrix,metrics,cycles,dag,ids:include.map(e=>e.id)});
    save(view+'.dot','digraph '+view+' {\n'+metrics.map(m=>'  '+JSON.stringify(m.id)+';').join('\n')+'\n'+
      Object.entries(matrix).flatMap(([a,r])=>Object.entries(r).map(([b,c])=>
        '  '+JSON.stringify(a)+' -> '+JSON.stringify(b)+' [label="'+c.sites+'"];')).join('\n')+'\n}\n');
  }
  save('exclusions.jsonl',exclusions.map(x=>JSON.stringify(x)).join('\n')+'\n');
  return summaries;
}
