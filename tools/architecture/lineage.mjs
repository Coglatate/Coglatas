import {execFileSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';


export function rehearse() {
  const root=mkdtempSync(join(tmpdir(),'ck-synthetic-'));
  const env={...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:join(root,'empty'),
    GIT_AUTHOR_DATE:'2001-01-01T00:00:00Z',GIT_COMMITTER_DATE:'2001-01-01T00:00:00Z'};
  for (const k of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_OBJECT_DIRECTORY','GIT_COMMON_DIR']) delete env[k];
  function run(repo,args,input) {
    return execFileSync('git',args,{cwd:join(root,repo),env,input,encoding:'utf8'}).trim();
  }
  const git=(repo,...args)=>run(repo,args);
  function init(repo,algo) {
    mkdirSync(join(root,repo));
    git(repo,'init','-q','-b','main','--object-format='+algo);
    git(repo,'config','user.name','Fixture');
    git(repo,'config','user.email','fixture@example.invalid');
    git(repo,'config','core.autocrlf','false');
  }
  function commit(repo,path,text) {
    writeFileSync(join(root,repo,path),text);
    git(repo,'add',path);
    git(repo,'commit','-qm',text);
    return {repo,algorithm:git(repo,'rev-parse','--show-object-format'),oid:git(repo,'rev-parse','HEAD')};
  }
  try {
    init('original','sha1');
    const a=commit('original','legacy','first'), b=commit('original','other','excluded');
    const c=commit('original','legacy','second');
    git('original','tag','preserved');
    init('slice','sha1');
    const extract = x=>commit('slice','renamed',git('original','show',x.oid+':legacy'));
    const d=extract(a), e=extract(c);
    git('slice','tag','preserved');
    assert.equal(git('slice','ls-tree','--name-only','HEAD'),'renamed');
    assert.equal(git('slice','rev-list','--count','HEAD'),'2');
    init('converted','sha256');
    // Fixture uses ASCII text only. Preserve the fast-export stream including terminators.
    const stream=execFileSync('git',['fast-export','--all'],{cwd:join(root,'slice'),env});
    run('converted',['fast-import','--quiet'],stream);
    const converted=git('converted','rev-list','--reverse','main').split('\n');
    assert.equal(converted.length,2);
    const migration=[d,e].map((x,i)=>{
      const y={repo:'converted',algorithm:git('converted','rev-parse','--show-object-format'),oid:converted[i]};
      assert.equal(y.algorithm,'sha256');
      assert.match(y.oid,/^[a-f0-9]{64}$/);
      assert.equal(git('slice','show',x.oid+':renamed'),git('converted','show',y.oid+':renamed'));
      return {from:[x],to:[y]};
    });
    assert.equal(git('converted','rev-parse','preserved'),converted[1]);
    assert.equal(git('original','rev-parse','HEAD'),c.oid);
    for (const repo of ['slice','converted','original']) git(repo,'fsck','--strict');
    return {version:1,paths:[['legacy','renamed']],refs:['refs/heads/main','refs/tags/preserved'],
      extraction:[{from:[a],to:[d]},{from:[b],to:[],reason:'excluded path'},{from:[c],to:[e]}],migration};
  } finally {rmSync(root,{recursive:true,force:true});}
}
if (import.meta.main) console.log(JSON.stringify(rehearse(),null,2));
