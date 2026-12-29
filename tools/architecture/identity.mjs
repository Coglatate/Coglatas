import {createHash} from 'node:crypto';
import {git} from './history.mjs';
import {read} from './registry.mjs';

export function classify(line) {
  const width=/\{40\}|\b(?:length|len\([^)]*\))\s*(?:[!=]=?=?|-(?:eq|ne))\s*40\b|\b(?:var)?char\(40\)/i;
  if (!width.test(line)) return null;
  if (/\{64\}/.test(line)) return 'mixed-review';
  if (/sha|commit|object.?id|head|revision|\boid\b|candidate|git/i.test(line)) return 'source-candidate';
  return 'unknown-width';
}
export function inventory() {
  const hits=[];
  const files=git('ls-files','-z').split('\0').filter(f=>/\.(cs|[cm]?js|ts|ps1|sh|bash|py|ya?ml|json|sql|md|csproj|props|targets)$/i.test(f));
  for (const path of files) {
    const counts=new Map();
    read(path).split('\n').forEach((line,i)=>{
      const kind=classify(line);
      if (kind) {
        const statement=createHash('sha256').update(line.trim()).digest('hex');
        const occurrence=(counts.get(statement)??0)+1;
        counts.set(statement,occurrence);
        hits.push({path,line:i+1,kind,statement,occurrence});
      }
    });
  }
  return {revision:git('rev-parse','HEAD'),files:files.length,hits};
}
if (import.meta.main) console.log(JSON.stringify(inventory(),null,2));
