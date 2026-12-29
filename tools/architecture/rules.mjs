import {graph} from './graph.mjs';
import {createHash} from 'node:crypto';
const date = value=>typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10)===value;

export function evaluate(input,asOf,exceptions=[]) {
  if (!date(asOf)) throw Error('Supply ISO date');
  for (const key of ['edges','bindings','expectedBindings','api','previousApi','packages','declared','widths','manifestErrors'])
    if (!Array.isArray(input[key])) throw Error('Missing '+key);
  const results=[];
  function add(rule,scope,detail) {
    const id='ARCH-'+String(rule).padStart(3,'0');
    const fingerprint=createHash('sha256').update(JSON.stringify([id,scope,detail])).digest('hex');
    results.push({id,scope,detail,fingerprint});
  }
  for (const e of input.edges) if (e.resolution==='resolved' && e.ui && e.persistence)
    add(9,e.source+' -> '+e.target,[e.type,e.path,e.symbol]);
  const cross=input.edges.filter(e=>e.source!==e.target && e.resolution==='resolved');
  for (const e of cross) {
    const scope=e.source+' -> '+e.target, detail=[e.type,e.path,e.symbol];
    if (e.source==='kernel' && e.layer==='business') add(1,scope,detail);
    if (e.source==='kernel' && e.layer==='infrastructure') add(2,scope,detail);
    if (e.internal) add(4,scope,detail);
    if (e.type==='write' && !e.approved) add(5,scope,detail);

  }
  // Fingerprint every intra-SCC direction, including new shortcuts inside old cycles.
  const component=new Map();
  for (const {members} of graph(cross).cycles)
    for (const m of members) component.set(m,members);
  for (const e of cross) if (component.has(e.source) && component.get(e.source)===component.get(e.target))
    add(3,e.source+' -> '+e.target,e.type);
  for (const item of input.expectedBindings) if (!input.bindings.includes(item)) add(6,item,'binding removed');
  for (const item of input.previousApi) if (!input.api.includes(item)) add(7,item,'signature removed');
  for (const item of input.packages) if (!input.declared.includes(item)) add(8,item,'undeclared');
  for (const item of input.widths) add(11,item.path,[item.statement,item.occurrence,item.kind]);
  for (const err of input.manifestErrors) add(12,'manifest',err);
  const waived=new Set();
  for (const x of exceptions) {
    if (!/^ARCH-0(?:0[1-9]|1[012])$/.test(x.rule)||x.rule==='ARCH-010'||!date(x.created)||!date(x.expires)
      || x.created>asOf || x.created>=x.expires || !Number.isSafeInteger(x.issue) || x.issue<=0
      || ['scope','reason','owner','evidence'].some(k=>typeof x[k]!=='string'||!x[k].trim())
      || x.scope.includes('*') || !/^[0-9a-f]{64}$/.test(x.fingerprint)) throw Error('Invalid exception');
    if (x.expires<=asOf) add(10,x.scope,x.expires);
    else waived.add(JSON.stringify([x.rule,x.scope,x.fingerprint]));
  }
  return [...new Map(results.map(r=>[r.fingerprint,{...r,
    waived:waived.has(JSON.stringify([r.id,r.scope,r.fingerprint]))}])).values()]
    .sort((a,b)=>a.fingerprint.localeCompare(b.fingerprint));
}
export function regression(current,baseline) {
  const prior=new Set(baseline.filter(r=>!r.waived && r.id!=='ARCH-010').map(r=>r.fingerprint));
  return current.filter(r=>!r.waived && !prior.has(r.fingerprint));
}
