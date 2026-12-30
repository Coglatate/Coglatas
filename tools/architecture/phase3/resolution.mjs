import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {read} from '../registry.mjs';

export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export const key = e => JSON.stringify([e.location,e.type,e.evidence]);
const project = p => /^src\/(Coglatas\.[^/]+)\/\1\.csproj$/.exec(p)?.[1];
const assembly = p => project(p) && 'assembly:'+project(p);
const service = new Set(['GetService','GetRequiredService']);
const externalTokens = new Set([
  'Microsoft.Extensions.Options.IOptions<TOptions>',
  'Microsoft.EntityFrameworkCore.Infrastructure.IDbContextOptions',
  'Microsoft.AspNetCore.Antiforgery.IAntiforgery',
  'Microsoft.Extensions.Hosting.IHostEnvironment',
  'Microsoft.Extensions.Configuration.IConfiguration',
  'Microsoft.Extensions.DependencyInjection.IServiceScopeFactory',
  'Microsoft.AspNetCore.Authentication.IAuthenticationSchemeProvider',
  'Microsoft.AspNetCore.Authorization.IAuthorizationPolicyProvider'
]);
const tokens = new Map();

function angularToken(edge) {
  const require = createRequire(resolve('frontend/package.json'));
  const ts = require('typescript');
  assert.equal(ts.version,require('./package-lock.json').packages['node_modules/typescript'].version);
  if (!tokens.has(edge.source)) {
    const source = ts.createSourceFile(edge.source,read(edge.source),ts.ScriptTarget.Latest,true);
    const byLine = new Map();
    const declarations = new Set();
    for (const stmt of source.statements) {
      if (ts.isClassDeclaration(stmt)) declarations.add(stmt.name?.text);
      if (ts.isVariableStatement(stmt))
        for (const d of stmt.declarationList.declarations) declarations.add(d.name.getText(source));
    }
    function visit(n) {
      if (ts.isCallExpression(n) && n.expression.getText(source)==='inject') {
        const token = n.arguments[0]?.getText(source);
        const line = source.getLineAndCharacterOfPosition(n.getStart()).line+1;
        if (declarations.has(token)) byLine.set(line,byLine.has(line)?null:token);
      }
      ts.forEachChild(n,visit);
    }
    visit(source);
    tokens.set(edge.source,byLine);
  }
  return tokens.get(edge.source).get(Number(edge.location.split(':').at(-1)));
}

export function classify(e,s,owners) {
  const answer = (classification,action,uncertainty,endpoint,confidence='high') =>
    ({classification,action,uncertainty,endpoint,confidence});
  if (e.type==='angular-inject') {
    const token = angularToken(e);
    return token ? answer('DEPENDENCY_INJECTION','Local declaration '+token,'Provider and runtime selection',e.from,'inferred')
      : answer('DYNAMIC_INVOCATION','Keep computed token visible','Binding and provider',null,'unknown');
  }
  assert.ok(s && key(s)===key(e) && s.revision===e.revision,'Missing matching compiler evidence '+key(e));
  if (e.type==='call' && s.operation==='NameOf')
    return answer('DUPLICATE_OR_INVALID_EDGE','Exclude compile-time nameof from execution','No invocation');
  if (e.type==='call' && s.localFunction && s.declaration===e.source)
    return answer('ANALYZER_LIMITATION','Resolve local function to its declaring file','Invocation frequency',e.from);
  if (e.type==='type' && s.anonymous)
    return answer('GENERATED_CODE','Keep anonymous shape local to use','No reusable declaration',e.from);
  if (e.type==='transaction' && s.method && s.provider && !s.provider.startsWith('Coglatas.')) {
    const bcl = s.provider==='System.Data.Common' || s.provider==='System.Runtime';
    return answer(bcl?'STANDARD_LIBRARY':'EXTERNAL_PACKAGE','Bind operation to compiler assembly',
      'No participant or commit proof','assembly:'+s.provider);
  }
  if (e.type==='resolution' && service.has(e.evidence)) {
    let endpoint = owners[s.tokenFile];
    if (!endpoint && externalTokens.has(s.requestedType))
      endpoint='external-type:'+s.requestedType;
    if (!s.requestedType && s.method==='System.IServiceProvider.GetService(System.Type)') {
      // The pinned non-generic calls have explicit typeof expressions. Fail closed
      // on source drift instead of interpreting arbitrary service locators.
      const line=read(e.source).split('\n')[Number(e.location.split(':').at(-1))-1]?.trim();
      if (e.location==='src/Coglatas.Web/Models/ApiEnvelope.cs:51' &&
          line==='requestServices?.GetService(typeof(IRedactionService)) as IRedactionService ??')
        endpoint=owners['src/Coglatas.Application/Security/Redaction/IRedactionService.cs'];
      if (e.location==='src/Coglatas.Web/OpenApi/SecurityOpenApiOperationTransformer.cs:240' &&
          line==='var jsonOptions = context.ApplicationServices.GetService(typeof(IOptions<JsonOptions>)) as IOptions<JsonOptions>;')
        endpoint='external-type:Microsoft.Extensions.Options.IOptions<Microsoft.AspNetCore.Mvc.JsonOptions>';
    }
    return answer('DEPENDENCY_INJECTION',endpoint?'Bind requested type only':'Retain lookup without a unique internal token',
      'Provider, lifetime and runtime availability',endpoint,'inferred');
  }
  if (e.type==='resolution' && ['GetType','CreateInstance','GetTypes'].includes(e.evidence))
    return answer('REFLECTION','Retain API identity only','Runtime type or activation');
  if (e.type==='sql' && s.method)
    return answer('DYNAMIC_INVOCATION','Retain SQL API and source for statement review','Statement, parameters and affected resources');
  if (e.type==='write' && ['T.Add','T.Remove'].includes(e.evidence))
    return answer('ANALYZER_LIMITATION','Open DbSet type parameter needs call-site substitution','Concrete entity');
  throw Error('Unclassified '+key(e));
}

export function reconcile(raw,symbols,owners,tables) {
  const seen = new Set(), occurrences = new Map(), fixes = [], rows = [];
  const symbolsByKey = new Map(symbols.map(s=>[key(s),s]));
  assert.equal(symbolsByKey.size,symbols.length,'Ambiguous compiler sidecar');
  const edges = raw.map(e=>{
    const fingerprint = digest(JSON.stringify([e.source,e.location,e.type,e.target,e.evidence,e.scope]));
    const occurrence = occurrences.get(fingerprint)??0;
    occurrences.set(fingerprint,occurrence+1);
    const id = fingerprint+':'+occurrence;
    assert.ok(!seen.has(id)); seen.add(id);
    let from = e.from ?? assembly(e.source), to = e.to ?? assembly(e.target);
    let resolution = e.resolution, classification, confidence = e.confidence;
    const external = e.target.startsWith('pkg:');
    if (external) to=e.target;
    if (e.type==='foreignKey') {
      assert.equal(from,tables[e.evidence.split('(')[0]]);
      assert.equal(to,tables[e.evidence.split(' -> ')[1].split(' ')[0]]);
    } else {
      assert.ok(from && (from===owners[e.source] || from===assembly(e.source)),'Source '+e.location);
      if (e.table) assert.ok(to && to===tables[e.table],'Table '+e.location);
      else if (e.to) assert.equal(e.to,owners[e.target],'Target '+e.location);
    }
    if (resolution==='unresolved') {
      const symbol=symbolsByKey.get(key(e));
      const result=classify(e,symbol,owners);
      ({classification,confidence}=result);
      to=result.endpoint;
      if (to) resolution='resolved';
      else if (classification==='DUPLICATE_OR_INVALID_EDGE') resolution='invalid';
      rows.push({id,original:e,symbol,...result,resolution});
    } else if (!external && (!e.from || !e.to)) {
      if (['assembly','project'].includes(e.type)) {
        assert.ok(project(e.source)===e.sourceAssembly && project(e.target)===e.targetAssembly);
        classification='ASSEMBLY_SCOPE';
      } else if (e.type==='write' && e.target.endsWith('/MembershipAdmission/WorkspaceAdmission.cs') &&
          /^Coglatas\.Domain\.MembershipAdmission\.WorkspaceAdmission(Link|Request)\.Add$/.test(e.evidence)) {
        to=owners[e.target];
        classification='UNREGISTERED_MODEL';
      } else throw Error('Unjustified omission '+key(e));
      fixes.push({id,original:e,from,to,classification,confidence,
        evidence:classification==='ASSEMBLY_SCOPE'?'Evaluated project and assembly identity':
          'MembershipAdmission/WorkspaceAdmissionPersistenceModel.cs explicitly excludes automatic registration. Declaration only.'});
    }
    assert.ok(from && (to || resolution!=='resolved'),'Missing endpoint '+key(e));
    return {...e,id,from,to,resolution,classification,confidence,originalResolution:e.resolution};
  });
  assert.equal(rows.filter(r=>r.symbol).length,symbols.length);
  return {edges,fixes,rows};
}

// #3898 inserted two typeof references before the prior line 35. Preserve
// all current locations. Only the comparison copy uses historical coordinates.
export function historicalGraph(observed,revision,expected) {
  const hash=rows=>digest(rows.map(e=>JSON.stringify({...e,revision})).join('\n')+'\n');
  const normalized=hash(observed);
  if (normalized===expected) return {normalized,added:[],moved:[]};
  const path='src/Coglatas.Web/OpenApi/SecurityOpenApiSchemaTransformer.cs';
  const additions=[
    ['AqWorkspaceResponseCatalogue','AqWorkspaceSurveyResultsService'],
    ['AqEventHeaderPublication','AqEventSurveyHeaderPublication']
  ];
  const added=[], moved=[], prior=[];
  for (const e of observed) {
    if (e.source!==path) { prior.push(e); continue; }
    const line=Number(e.location.split(':').at(-1));
    if (line===35 || line===36) {
      const [symbol,file]=additions[line-35];
      assert.equal(e.evidence,'Coglatas.Application.Forms.SurveyManagement.'+symbol+'.'+symbol);
      assert.equal(e.target,'src/Coglatas.Application/Forms/SurveyManagement/'+file+'.cs');
      assert.deepEqual([e.type,e.from,e.to,e.scope,e.resolution],['type','api','forms','build','resolved']);
      added.push(e);
    } else if (line>36) {
      const location=path+':'+(line-2);
      moved.push({location:e.location,originalLocation:location,evidence:e.evidence});
      prior.push({...e,location});
    } else prior.push(e);
  }
  assert.deepEqual(added.map(e=>e.location),[path+':35',path+':36'],'Unknown source delta');
  assert.equal(hash(prior),expected,'Unexpected graph drift outside reviewed #3898 delta');
  return {normalized,added,moved};
}
