import assert from 'node:assert/strict';
import {analyze,exclusion} from './projections.mjs';
import {json,owners,read} from '../registry.mjs';

const unique = a=>[...new Set(a.filter(Boolean))].sort();
const local = (nodes,m)=>nodes.includes(m);
const profiles={
  RETAIN:['Keep lifecycle rules together','Leaves cross-owner coordination','Fuse with parent, risking unrelated authorization changes'],
  REFINE:['Clarify semantic responsibility without moving state','Additional adapter and contract review','Keep current file grouping and carry attribution ambiguity'],
  SPLIT:['Review compatibility per provider','Mixed declaration migration needs facades','One shared package amplifies unrelated changes'],
  COMPOSITION_ONLY:['Isolate wiring from domain decisions','Wiring still needs integrated tests','Treat as a feature and obscure boot dependencies'],
  INFRASTRUCTURE_ONLY:['Keep implementation behind ports','Requires caller and adapter conformance','Let storage or transport define the business API'],
  DEFER:['Avoid speculative split','Retains unresolved ownership','Assign early and risk incorrect lifecycle assumptions']
};

export function inventory(input) {
  const registry=json('architecture/modules.json'), notes=json('architecture/phase3/responsibilities.json');
  const ids=registry.modules.map(m=>m.id);
  const {ownership,gaps}=owners(registry,input.production);
  assert.deepEqual(gaps,[]);
  assert.deepEqual(ids.toSorted(),Object.keys(notes).sort());
  assert.deepEqual(input.modules.map(m=>m.id),ids);
  assert.deepEqual(input.modules.flatMap(m=>m.sourcePaths).sort(),input.production.toSorted());
  for(const m of input.modules) {
    assert.ok(m.sourcePaths.every(p=>ownership[p]===m.id),'Wrong owner '+m.id);
    assert.deepEqual(m.allowed,registry.modules.find(r=>r.id===m.id).allowed);
    assert.equal(unique(m.allowed).length,m.allowed.length);
    assert.ok(!m.allowed.includes(m.id));
    assert.ok(Object.hasOwn(profiles,notes[m.id].decision));
  }
  return {ids,ownership,notes};
}

export function assess(input,history,edges,resources,save) {
  const {ids,notes}=inventory(input);
  const production=edges.filter(e=>!exclusion('G02',e));
  const modules=input.modules.map(m=>{
    const {id}=m, note=notes[id];
    const related=production.filter(e=>e.from===id||e.to===id);
    const outgoing=unique(related.filter(e=>e.from===id&&e.to!==id).map(e=>e.to));
    const incoming=unique(related.filter(e=>e.to===id&&e.from!==id).map(e=>e.from));
    const evidence=type=>related.filter(e=>type.includes(e.type)).map(e=>e.id);
    const [benefit,drawback,alternative]=profiles[note.decision];
    const tables=resources.filter(r=>r.proposedOwner===id);
    assert.deepEqual(tables.map(t=>t.table).sort(),m.tables.toSorted());
    const writes=related.filter(e=>e.type==='write'&&e.from!==e.to&&e.table);
    const fks=related.filter(e=>e.type==='foreignKey'&&e.from!==e.to);
    const internal=related.filter(e=>e.from===id&&e.to===id).length;
    return {...m,...note,benefit,drawback,alternative,
      incoming,outgoing,consumerCount:incoming.filter(x=>local(ids,x)).length,
      entities:tables.map(t=>t.entity),transactionEvidence:evidence(['transaction','write','mutation']),
      services:evidence(['registration','injection','angular-inject']),events:evidence(['event']),
      operations:unique(related.filter(e=>e.to===id&&e.from!==id&&e.type==='call').map(e=>e.evidence)),
      changeCount:history.modules[id]??0,cochange:Object.fromEntries(Object.entries(history.together)
        .filter(([pair])=>pair.split(' | ').includes(id))),
      internalSites:internal,incidentSites:related.length,foreignKeys:fks.length,staging:writes.length,
      reviewSites:unique([...writes,...fks].map(e=>e.id)),
      impact:'Keep existing entry points and requalify '+incoming.join(', ')+' before any move',
      package:related.some(e=>e.type==='transaction'||e.type==='write')?'Keep transaction owner in process':'Standalone consumer unproven',
      repository:'Defer pending lifecycle, consumer and independent rollback proof',
      validation:[note.transaction,note.authorization,...m.testCandidates],
      confidence:note.decision==='DEFER'?'low':'inferred',
      unknowns:'Test names are leads only. Compatibility, full runtime reachability and owner approval remain open.'};
  });
  save('module-assessments.json',modules);
  save('proposed-module-registry.json',modules.map(m=>({id:m.id,decision:m.decision,proposal:m.proposal,
    source:'architecture/modules.json',ownerApproval:false})));
  return modules;
}

// Sensitivity models only. For entity edges the physical resource overrides the file.
export function compare(edges,ids,resources,ownership) {
  const grouped={group:'workspace',iam:'auth',planning:'project',task:'project',feedback:'forms',
    outbox:'realtime',client:'host',api:'host'};
  const finer=(owner,path,table)=>{
    if (owner==='task' && (table?/^task_execution_/.test(table):/TaskExecution/.test(path))) return 'execution';
    if (owner==='projectide' && path?.startsWith('tools/projectide-preview/')) return 'preview';
    if (owner==='interaction' && path?.includes('JournalCoordinator')) return 'journal';
    return owner;
  };
  const corrections={system_settings:'iam',export_package_grants:'student'};
  const mixed='src/Coglatas.Infrastructure/Persistence/OrganizationRepositories.cs';
  const declarations=read(mixed).split('\n').map((l,i)=>[i+1,l.match(/class (Workspace|Group|Channel)Repository\b/)?.[1]]).filter(([,x])=>x);
  assert.deepEqual(declarations.map(([,x])=>x),['Workspace','Group','Channel']);
  const adapters={Workspace:'workspace',Group:'group',Channel:'messaging'};
  const refine=(owner,path,table)=>corrections[table]??
    (!table && owner==='project' && /ResearchPlan/.test(path)?'planning':owner);
  const result={};
  for(const [name,map] of Object.entries({original:x=>x,A:refine,
    B:(...args)=>{const id=refine(...args);return grouped[id]??id;},C:(...args)=>finer(refine(...args),args[1],args[2])})) {
    const nodes=unique([...Object.entries(ownership).map(([p,id])=>map(id,p)),
      ...resources.map(t=>map(t.proposedOwner,t.source,t.table))]);
    assert.ok(ids.every(id=>nodes.includes(map(id,''))));
    const transform=e=>{
      const fk=e.type==='foreignKey';
      const part = name!=='original' && e.source===mixed && !fk ?
        declarations.findLast(([line])=>line<=Number(e.location.split(':').at(-1)))?.[1] : null;
      const from=map(adapters[part]??e.from,e.source,fk?e.evidence.split('(')[0]:undefined);
      const adapter = name!=='original' && e.target===mixed ?
        e.evidence.split('.').at(-2)?.replace(/Repository$/, '') : null;
      const to=map(adapters[adapter]??e.to,e.target,fk?e.evidence.split(' -> ')[1].split(' ')[0]:e.table);
      return {...e,from,to};
    };
    const remapped=edges.map(transform);
    const scoped=remapped.filter(e=>!exclusion('G02',e)&&nodes.includes(e.from)&&nodes.includes(e.to));
    const {cross,directions,cyclic,largest,concentration}=analyze(scoped,nodes,'G02');
    const foreignKeys=remapped.filter(e=>e.type==='foreignKey'&&e.from!==e.to).length;
    const writes=remapped.filter(e=>e.type==='write'&&e.table&&e.from!==e.to&&!e.source.endsWith('Seed.cs')).length;
    result[name]={nodes,cross,directions,cyclic,largest,concentration,foreignKeys,writes,
      changed:remapped.flatMap((e,i)=>e.from!==edges[i].from||e.to!==edges[i].to?[{id:e.id,from:e.from,to:e.to}]:[])};
  }
  return result;
}
