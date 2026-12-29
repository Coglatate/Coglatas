import {execFileSync} from 'node:child_process';
export const git = (...args)=>execFileSync('git',args,{encoding:'utf8',maxBuffer:64*1024*1024}).trim();
export function history(ownership,ref) {
  const log = git('log','--first-parent','--diff-merges=first-parent','--no-renames','-100','--format=REV %H','--name-only',ref);
  const changes = {}, pairs = {}, modules = {}, together = {};
  let excluded = 0;
  const commits = log.split(/^REV /m).filter(Boolean);
  const inc = (map,k)=>map[k]=(map[k]??0)+1;
  function count(items,counts,links) {
    items.sort();
    for (const [i,a] of items.entries()) {
      inc(counts,a);
      for (const b of items.slice(i+1)) inc(links,a+' | '+b);
    }
  }
  for (const block of commits) {
    const files = block.split('\n').slice(1).filter(f=>ownership[f]);
    if (files.length>100) {excluded++;continue;}
    count(files,changes,pairs);
    count([...new Set(files.map(f=>ownership[f]))],modules,together);
  }
  return {shallow:git('rev-parse','--is-shallow-repository')==='true',commits:commits.length,
    first:commits.at(-1)?.split('\n')[0],last:commits[0]?.split('\n')[0],excluded,changes,pairs,modules,together};
}
