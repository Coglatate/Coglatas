import assert from 'node:assert/strict';
import test from 'node:test';
import {classify,reconcile,digest,historicalGraph} from '../../tools/architecture/phase3/resolution.mjs';
import {analyze,exclusion,views} from '../../tools/architecture/phase3/projections.mjs';
import {inventory} from '../../tools/architecture/phase3/modules.mjs';
import {json} from '../../tools/architecture/registry.mjs';

const edge=(from,to,type='call')=>({from,to,type,id:from+'/'+to+'/'+type,source:'src/Coglatas.Application/'+from+'.cs',
  target:'src/Coglatas.Application/'+to+'.cs',location:from+':1',resolution:'resolved',scope:'runtime',evidence:type,revision:'fixture'});
test('mislabeled source and target both fail, including valid module names',()=>{
  const e=edge('project','task'), owners={[e.source]:e.from,[e.target]:e.to};
  assert.equal(reconcile([e],[],owners,{}).edges.length,1);
  for (const patch of [{from:'task'},{to:'project'},{to:undefined}])
    assert.throws(()=>reconcile([{...e,...patch}],[],owners,{}));
});
test('catalog and dependency policy require full registry coverage',()=>{
  const registry=json('architecture/modules.json');
  assert.throws(()=>inventory({production:[],modules:[]}));
  assert.ok(registry.modules.every(m=>m.allowed.every(id=>registry.modules.some(r=>r.id===id))));
});
test('compiler-only nameof cannot turn into a call, missing semantic evidence fails',()=>{
  const e=edge('iam',undefined);
  assert.equal(classify(e,{...e,operation:'NameOf'},{}).classification,'DUPLICATE_OR_INVALID_EDGE');
  assert.throws(()=>classify(e,undefined,{}));
  assert.throws(()=>classify(e,{...e,operation:'Other'},{}));
});
test('external transaction binds an assembly without assigning an owner',()=>{
  const e=edge('iam',undefined,'transaction');
  const result=classify(e,{...e,provider:'Microsoft.EntityFrameworkCore',method:'BeginTransactionAsync'},{});
  assert.equal(result.endpoint,'assembly:Microsoft.EntityFrameworkCore');
  assert.equal(result.classification,'EXTERNAL_PACKAGE');
  assert.equal(exclusion('G18',{...e,to:result.endpoint,classification:result.classification}),null);
});
test('unknown SQL remains visible in read, write and runtime subsets, fixture never disappears',()=>{
  const sql={...edge('project',undefined,'sql'),resolution:'unresolved'};
  assert.equal(classify(sql,{...sql,method:'FromSql'},{}).classification,'DYNAMIC_INVOCATION');
  for (const view of ['G01','G02','G07','G09','G10']) assert.equal(exclusion(view,sql),null);
  assert.throws(()=>exclusion('G01',{...sql,type:'new-mechanism'}));
  const seed={...sql,source:'DemoSeed.cs'};
  assert.equal(exclusion('G17',seed),null);
  assert.equal(exclusion('G10',seed),'fixture');
});
test('composition removal cannot hide implementation cycles',()=>{
  const ids=['host','project','task'], edges=[edge('host','task'),edge('task','host'),edge('project','task'),edge('task','project')];
  const run=v=>analyze(edges.filter(e=>!exclusion(v,e)),ids,v);
  assert.equal(run('G01').cycles[0].classification,'UNRESOLVED');
  assert.equal(analyze(edges.slice(0,2),ids,'G01').cycles[0].classification,'EXPECTED_COMPOSITION');
  for (const type of ['event-consumer','event-provider','event'])
    assert.equal(exclusion('G13',edge('project','task',type)),null);
  assert.equal(exclusion('G07',{...edge('project','iam','injection'),scope:'build'}),null);
  assert.deepEqual(run('G03').cycles[0].members,['project','task']);
  assert.equal(run('G03').cycles[0].classification,'INTERNAL_IMPLEMENTATION_COUPLING');
});
test('all views partition observations and preserve cross-owner SCCs under permutation',()=>{
  assert.deepEqual(Object.keys(views),Array.from({length:18},(_,i)=>'G'+String(i+1).padStart(2,'0')));
  const ids=['project','iam','task'];
  const kinds=['write','transaction','foreignKey','event','registration','import-type','data','package','call'];
  for(let n=0;n<64;n++){
    const edges=ids.flatMap((a,i)=>ids.map((b,j)=>edge(a,b,kinds[(i*3+j+n)%9])))
      .filter(e=>e.from!==e.to).filter((e,i)=>n&(1<<i));
    for(const v of Object.keys(views)){
      const included=edges.filter(e=>!exclusion(v,e));
      const g=analyze(included,ids,v);
      assert.equal(g.edges+edges.filter(e=>exclusion(v,e)).length,edges.length);
      assert.deepEqual(g,analyze(included.toReversed(),ids,v));
      for (const c of g.cycles) c.witness.forEach((e,i)=>assert.equal(e.source,c.witness.at(i-1).target));
    }
  }
});

test('external service tokens retain their own identity, unknown tokens never inherit a provider',()=>{
  const e={...edge('host',undefined,'resolution'),evidence:'GetRequiredService'};
  const result=classify(e,{...e,requestedType:'Microsoft.Extensions.Configuration.IConfiguration'},{});
  assert.equal(result.endpoint,'external-type:Microsoft.Extensions.Configuration.IConfiguration');
  assert.equal(exclusion('G18',{...e,to:result.endpoint}),null);
  assert.equal(classify(e,{...e,requestedType:'Unreviewed.IService'},{}).endpoint,undefined);
});

test('reviewed schema references preserve the old graph and reject unrelated drift',()=>{
  const source='src/Coglatas.Web/OpenApi/SecurityOpenApiSchemaTransformer.cs';
  const base={...edge('api','forms','type'),source,scope:'build',location:source+':35'};
  const expected=digest(JSON.stringify(base)+'\n');
  assert.deepEqual(historicalGraph([base],'fixture',expected).added,[]);
  const inserted=['AqWorkspaceResponseCatalogue','AqEventHeaderPublication'].map((symbol,i)=>({
    ...base,location:source+':'+(35+i),evidence:'Coglatas.Application.Forms.SurveyManagement.'+symbol+'.'+symbol,
    target:'src/Coglatas.Application/Forms/SurveyManagement/'+(i?'AqEventSurveyHeaderPublication':'AqWorkspaceSurveyResultsService')+'.cs'}));
  const shifted={...base,location:source+':37'};
  assert.equal(historicalGraph([...inserted,shifted],'fixture',expected).moved[0].originalLocation,base.location);
  assert.throws(()=>historicalGraph([...inserted,{...shifted,to:'iam'}],'fixture',expected));
  assert.throws(()=>historicalGraph([...inserted,inserted[0],shifted],'fixture',expected));
});
