import {test} from 'node:test';
import assert from 'node:assert/strict';
import {graph} from '../../tools/architecture/graph.mjs';
import {evaluate,regression} from '../../tools/architecture/rules.mjs';
import {compilationMatches,validateBaseline} from '../../tools/architecture/evidence.mjs';
import {classify} from '../../tools/architecture/identity.mjs';
import {validate,owners,json} from '../../tools/architecture/registry.mjs';
import {rehearse} from '../../tools/architecture/lineage.mjs';
const edge=(source,target,extra={})=>({source,target,type:'call',resolution:'resolved',...extra});
const clean={edges:[],bindings:[],expectedBindings:[],previousApi:[],api:[],packages:[],declared:[],widths:[],manifestErrors:[]};
const day='2026-12-29';
const expired={scope:'a -> b',owner:'architecture',reason:'transition',created:'2026-09-01',
  expires:day,rule:'ARCH-004',issue:3905,evidence:'fixture',fingerprint:'c'.repeat(64)};
const cases=[
  {edges:[edge('kernel','task',{layer:'business'})]},
  {edges:[edge('kernel','ef',{layer:'infrastructure'})]},
  {edges:[edge('a','b'),edge('b','a')]},
  {edges:[edge('a','b',{internal:true})]},
  {edges:[edge('a','b',{type:'write'})]},
  {expectedBindings:['activate:manage']},
  {previousApi:['activate(Guid)']},
  {packages:['unknown']},
  {edges:[edge('interaction','interaction',{ui:true,persistence:true})]},
  {},
  {widths:[{path:'ci',kind:classify('sha.length === 40')}]},
  {manifestErrors:['lock mismatch']}
];
for (const [i,delta] of cases.entries()) {
  const rule='ARCH-'+String(i+1).padStart(3,'0');
  test(rule+' detects intended regression and accepts control',()=>{
    const control={...clean,edges:[edge('a','b',{type:'write',approved:true})],packages:['known'],declared:['known'],
      bindings:['activate:manage'],expectedBindings:['activate:manage'],api:['create()'],previousApi:['create()']};
    assert.deepEqual(evaluate(control,day,[{...expired,expires:'2027-01-01'}]),[]);
    const results=evaluate({...clean,...delta},day,i===9?[expired]:[]);
    assert.deepEqual([...new Set(results.map(r=>r.id))],[rule]);
    assert.ok(regression(results,[]).length);
    if(i!==9) assert.deepEqual(regression(results,results),[]);
  });
}
test('exact exception expires without laundering debt',()=>{
  const input={...clean,...cases[3]};
  const [finding]=evaluate(input,day);
  const x={...expired,fingerprint:finding.fingerprint};
  const prior=evaluate(input,'2026-12-28',[x]);
  assert.equal(prior[0].waived,true);
  assert.equal(regression(evaluate(input,day,[x]),prior).length,2);
  assert.throws(()=>evaluate(input,day,[{...x,scope:'*'}]));
  assert.throws(()=>evaluate({},day));
});
test('ratchet requires complete comparable observations in the candidate history',()=>{
  const baseline={version:1,revision:'a'.repeat(40),comparisonInputs:'policy',complete:true,
    unavailable:['ARCH-012'],api:['Example Export'],findings:[]};
  const current={...baseline,revision:'b'.repeat(40)};
  const isAncestor=(from,to)=>from===baseline.revision && to===current.revision;
  assert.doesNotThrow(()=>validateBaseline(current,baseline,isAncestor));
  for (const invalid of [null,false,0,'',[]])
    assert.throws(()=>validateBaseline(current,invalid,isAncestor),/Expected a baseline report object/);
  assert.throws(()=>validateBaseline({...current,complete:false},baseline,isAncestor),/Incomplete comparison/);
  assert.throws(()=>validateBaseline(current,{...baseline,complete:false},isAncestor),/Incomplete comparison/);
  assert.throws(()=>validateBaseline(current,{...baseline,comparisonInputs:'changed'},isAncestor),/configuration changed/);
  assert.throws(()=>validateBaseline(current,{...baseline,unavailable:[]},isAncestor),/coverage changed/);
  assert.throws(()=>validateBaseline(current,{...baseline,revision:'c'.repeat(40)},isAncestor),/outside candidate history/);
  assert.throws(()=>validateBaseline(current,{...baseline,version:undefined},isAncestor),/Regenerate the baseline/);
});
test('legacy and mixed-revision compilation sidecars cannot qualify API comparisons',()=>{
  assert.equal(compilationMatches([{revision:'current'}],'current'),true);
  assert.equal(compilationMatches([{revision:'current'},{revision:'old'}],'current'),false);
  assert.equal(compilationMatches([{Assembly:'Example'}],'current'),false);
  assert.equal(compilationMatches([],'current'),false);
});
test('registry rejects duplicate and dangling ids and reports ambiguous, stale and missing selectors',()=>{
  const r=json('architecture/modules.json');
  validate(r);
  assert.throws(()=>validate({...r,modules:r.modules.concat(r.modules[0])}));
  const bad=structuredClone(r);
  bad.modules[0].allowed.push('unknown');
  assert.throws(()=>validate(bad));
  r.modules[0].pattern=r.modules[1].pattern;
  const result=owners(r,['src/X/Groups/X.cs','src/X/Unknown/X.cs','src/X/Forms/X.g.cs']);
  for(const reason of ['overlap','stale selector','unmapped','generated'])
    assert.ok(result.gaps.some(g=>g.reason===reason));
});
test('isolates, missing target, dynamic input, diamond and duplicates',()=>{
  assert.deepEqual(graph([]),{cycles:[],metrics:[]});
  assert.equal(graph([],['single']).metrics.length,1);
  const g=graph([edge('a','b'),edge('b','d'),edge('a','c'),edge('c','d'),edge('a','c'),
    edge('d','a',{resolution:'unresolved'}),edge('d',null)],['isolated']);
  assert.equal(g.metrics[0].depth,2);
  assert.equal(g.metrics[0].fanOut,2);
  assert.deepEqual(g.cycles,[]);
});
test('all three-node digraphs agree with independent transitive closure and reverse order',()=>{
  for(let mask=0;mask<512;mask++){
    const edges=[], reach=Array.from({length:3},()=>[false,false,false]);
    for(let a=0;a<3;a++) for(let b=0;b<3;b++) if(mask & (1<<(3*a+b))){
      edges.push(edge(String(a),String(b)));
      reach[a][b]=true;
    }
    for(let k=0;k<3;k++) for(let a=0;a<3;a++) for(let b=0;b<3;b++)
      reach[a][b] ||= reach[a][k] && reach[k][b];
    const g=graph(edges);
    assert.deepEqual(g,graph(edges.toReversed()));
    for(let a=0;a<3;a++) for(let b=0;b<3;b++)
      assert.equal(g.cycles.some(c=>c.members.includes(String(a))&&c.members.includes(String(b))),reach[a][b]&&reach[b][a]);
    for(const {witness} of g.cycles) witness.forEach((e,i)=>assert.equal(e.source,witness.at(i-1).target));
  }
});
test('long graph does not require recursive stack',()=>{
  const g=graph(Array.from({length:12000},(_,i)=>edge(String(i),String((i+1)%12000))));
  assert.equal(g.cycles[0].witness.length,12000);
});
test('source widths stay distinct from ordinary digest values',()=>{
  assert.equal(classify('artifact sha256:'+'d'.repeat(64)),null);
  assert.equal(classify('sha.length === 40'),'source-candidate');
});
test('synthetic extraction and conversion preserve reachable content',()=>{
  assert.equal(rehearse().extraction[1].to.length,0);
});
