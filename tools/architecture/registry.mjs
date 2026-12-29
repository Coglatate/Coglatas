import {readFileSync} from 'node:fs';
export const read = path=>readFileSync(path,'utf8');
export const json = path=>JSON.parse(read(path));
export function validate(registry) {
  if (registry.version!==1) throw Error('Unknown registry version');
  const ids = new Set();
  for (const m of registry.modules) {
    if (!/^[a-z][a-z0-9-]+$/.test(m.id) || ids.has(m.id)) throw Error('Duplicate or invalid '+m.id);
    ids.add(m.id);
    for (const key of ['displayName','responsibility','pattern','contractHint','ownership','lifecycle'])
      if (!m[key]) throw Error('Missing '+key);
  }
  for (const m of registry.modules) for (const id of m.allowed)
    if (!ids.has(id)) throw Error('Unknown dependency '+id);
}
export function owners(registry,files) {
  validate(registry);
  const patterns = registry.modules.map(m=>[m.id,new RegExp(m.pattern,'i')]);
  const ownership = {}, gaps = [];
  for (const file of files) {
    const [,layer,dir,sub,name] = file.split('/');
    const base = file.split('/').at(-1);
    let key = dir;
    if (file.startsWith('frontend/')) {
      key = dir==='app' ? (['core','features'].includes(sub)?name:sub) : undefined;
      if (key==='projects' && /^(my-tasks|task-)/.test(file.split('/')[5])) key='Task';
      key ??= 'routing';
    } else if (layer==='Coglatas.UI.Core') key='Interaction';
    else if (sub==='Migrations') key=sub;
    else if (['Persistence','Entities','Controllers','Projects'].includes(dir)) {
      key = base.replace(/^(Db|Ef(?=[A-Z])|Guarded|CanonicalCurrent(?=Authorization))/,'');
      if (dir==='Projects' && /^I[A-Z]/.test(key)) key=key.slice(1);
      if (dir==='Projects' && !/^(CanonicalTask|Task)/.test(key)) key='Project';
    } else if (layer==='projectide-preview') key=layer;
    const matches = patterns.filter(([,p])=>p.test(key)).map(([id])=>id);
    if (matches.length!==1 || /(?:\.g\.cs|generated\.)/i.test(base)) {
      gaps.push({file,key,matches,reason:matches.length>1?'overlap':matches.length?'generated':'unmapped'});
    } else ownership[file] = matches[0];
  }
  for (const {id} of registry.modules)
    if (!Object.values(ownership).includes(id)) gaps.push({id,reason:'stale selector'});
  return {ownership,gaps};
}
