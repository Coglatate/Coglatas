// Temporary local feed only. Compile the existing product sources unchanged and
// run the existing consumer tests with a PackageReference instead of the solution.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFileSync,cpSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {git} from '../history.mjs';

const cases = {
  Interaction: {
    src:'src/Coglatas.UI.Core/Interaction',
    files:['InteractionModel','InteractionStateTransitionEngine'],
    tests:['CoglatasUiCore/InteractionStateTransitionEngineTests']
  },
  SourceCodec: {
    src:'src/Coglatas.Domain/ProjectIde',
    files:['CanonicalJson','ContentDigest','ProjectIdentities','SourceContext','ProjectSource',
      'ProjectSourceCodec','ProjectLocation'],
    tests:['ProjectIde/ProjectSourceTests','ProjectIde/ProjectIdentityBoundaryTests','ProjectIde/ProjectLocationTests']
  }
};
const tests='tests/Coglatas.Tests';
const project=readFileSync(join(tests,'Coglatas.Tests.csproj'),'utf8');
const packages=project.match(/<PackageReference Include="(?:Microsoft\.NET\.Test\.Sdk|xunit|xunit\.runner\.visualstudio)" Version="[^"]+" \/>/g);
assert.equal(packages?.length,3);
const properties='<TargetFramework>net11.0</TargetFramework><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings>';

for (const [name,candidate] of Object.entries(cases)) test(name+' isolated consumer',t=>{
  const root=mkdtempSync(join(tmpdir(),'ck-pilot-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const id='Coglatas.Experiment.'+name;
  const baseline='74ec8bb88a6dc9082e8aa1862515ef4a1d176f9e';
  const current=git('rev-parse','HEAD');
  const consumer=join(root,'consumer'), feed=join(root,'feed');
  for(const path of [consumer,feed]) mkdirSync(path);
  copyFileSync('global.json',join(root,'global.json'));
  const run=(cwd,...args)=>execFileSync('dotnet',args,{cwd,stdio:'inherit',env:{...process.env,
    NUGET_PACKAGES:join(root,'packages')}});
  function pack(revision) {
    const version='0.0.0-preview.g'+revision.slice(0,12);
    const lib=join(root,revision);
    mkdirSync(lib);
    for (const file of candidate.files) {
      const bytes=execFileSync('git',['show',revision+':'+candidate.src+'/'+file+'.cs']);
      writeFileSync(join(lib,file+'.cs'),bytes);
    }
    writeFileSync(join(lib,id+'.csproj'),'<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup>'+properties+
      '<Version>'+version+'</Version></PropertyGroup></Project>');
    run(lib,'pack','-o',feed);
    const bytes=readFileSync(join(feed,id+'.'+version+'.nupkg'));
    console.log({id,version,revision,sha256:createHash('sha256').update(bytes).digest('hex')});
    return version;
  }
  const previous=pack(baseline), candidateVersion=pack(current);

  // Source mapping keeps the candidate off public package indexes.
  writeFileSync(join(consumer,'NuGet.Config'),'<configuration><packageSources><clear/>'+
    '<add key="pilot" value="../feed"/><add key="nuget" value="https://api.nuget.org/v3/index.json"/>'+
    '</packageSources><packageSourceMapping><packageSource key="pilot"><package pattern="'+id+'"/>'+
    '</packageSource><packageSource key="nuget"><package pattern="*"/></packageSource></packageSourceMapping></configuration>');
  for (const file of candidate.tests) copyFileSync(join(tests,file+'.cs'),join(consumer,file.split('/').at(-1)+'.cs'));
  if (name==='SourceCodec') cpSync(join(tests,'ProjectIde/Fixtures'),join(consumer,'ProjectIde/Fixtures'),{recursive:true});
  let expectedCases;
  function exercise(round, version, lock) {
    const projectFile=join(consumer,'Consumer.csproj');
    const lockFile=join(consumer,'packages.lock.json');
    writeFileSync(projectFile,'<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup>'+properties+
      '</PropertyGroup><ItemGroup><Using Include="Xunit"/>'+packages.join('')+
      '<None Update="ProjectIde/Fixtures/*" CopyToOutputDirectory="PreserveNewest"/>'+
      '<PackageReference Include="'+id+'" Version="['+version+']"/></ItemGroup></Project>');
    if (lock) writeFileSync(lockFile,lock);
    else run(consumer,'restore','--use-lock-file');
    run(consumer,'restore','--locked-mode');
    const pinned=readFileSync(lockFile);
    if (lock) assert.deepEqual(pinned,lock);
    assert.equal(JSON.parse(pinned).dependencies['net11.0'][id].resolved,version);
    run(consumer,'clean','--verbosity','quiet');
    const report=round+'.trx';
    run(consumer,'test','--no-restore','--logger','trx;LogFileName='+report);
    const result=readFileSync(join(consumer,'TestResults',report),'utf8');
    const counts=result.match(/<Counters total="(\d+)" executed="(\d+)" passed="(\d+)"/);
    assert.ok(counts && Number(counts[1])>0 && counts[1]===counts[2] && counts[1]===counts[3]);
    const names=Array.from(result.matchAll(/<UnitTestResult\b[^>]*\btestName="([^"]+)"/g),m=>m[1]).sort();
    assert.equal(names.length,Number(counts[1]));
    assert.ok(names.length >= (name==='Interaction'?23:63));
    if (round==='baseline') expectedCases=names;
    else assert.deepEqual(names,expectedCases);
    const dll=id+'.dll';
    assert.deepEqual(readFileSync(join(consumer,'bin/Debug/net11.0',dll)),
      readFileSync(join(root,'packages',id.toLowerCase(),version,'lib/net11.0',dll)));
    console.log({id,version,round,tests:names.length,rollback:Boolean(lock)});
    return pinned;
  }

  const originalLock=exercise('baseline',previous);
  exercise('candidate',candidateVersion);
  exercise('rollback',previous,originalLock);
});
