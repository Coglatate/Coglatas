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
  const version='0.0.0-preview.g'+git('rev-parse','--short=12','HEAD');
  const lib=join(root,'library'), consumer=join(root,'consumer'), feed=join(root,'feed');
  for(const path of [lib,consumer,feed]) mkdirSync(path);
  copyFileSync('global.json',join(root,'global.json'));
  const run=(cwd,...args)=>execFileSync('dotnet',args,{cwd,stdio:'inherit',env:{...process.env,
    NUGET_PACKAGES:join(root,'packages')}});
  for(const file of candidate.files) copyFileSync(join(candidate.src,file+'.cs'),join(lib,file+'.cs'));
  writeFileSync(join(lib,id+'.csproj'),'<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup>'+properties+
    '<Version>'+version+'</Version></PropertyGroup></Project>');
  run(lib,'pack','-o',feed);
  const bytes=readFileSync(join(feed,id+'.'+version+'.nupkg'));
  console.log({id,version,revision:git('rev-parse','HEAD'),sha256:createHash('sha256').update(bytes).digest('hex')});

  // Source mapping keeps the candidate off public package indexes.
  writeFileSync(join(consumer,'NuGet.Config'),'<configuration><packageSources><clear/>'+
    '<add key="pilot" value="../feed"/><add key="nuget" value="https://api.nuget.org/v3/index.json"/>'+
    '</packageSources><packageSourceMapping><packageSource key="pilot"><package pattern="'+id+'"/>'+
    '</packageSource><packageSource key="nuget"><package pattern="*"/></packageSource></packageSourceMapping></configuration>');
  for (const file of candidate.tests) copyFileSync(join(tests,file+'.cs'),join(consumer,file.split('/').at(-1)+'.cs'));
  if (name==='SourceCodec') cpSync(join(tests,'ProjectIde/Fixtures'),join(consumer,'ProjectIde/Fixtures'),{recursive:true});
  writeFileSync(join(consumer,'Consumer.csproj'),'<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup>'+properties+
    '</PropertyGroup><ItemGroup><Using Include="Xunit"/>'+packages.join('')+
    '<None Update="ProjectIde/Fixtures/*" CopyToOutputDirectory="PreserveNewest"/>'+
    '<PackageReference Include="'+id+'" Version="['+version+']"/></ItemGroup></Project>');
  run(consumer,'restore','--use-lock-file');
  run(consumer,'restore','--locked-mode');
  run(consumer,'test','--no-restore','--logger','trx;LogFileName=consumer.trx');
  const result=readFileSync(join(consumer,'TestResults/consumer.trx'),'utf8');
  const counts=result.match(/<Counters total="(\d+)" executed="(\d+)" passed="(\d+)"/);
  assert.ok(counts && Number(counts[1])>0 && counts[1]===counts[2] && counts[1]===counts[3]);
});
