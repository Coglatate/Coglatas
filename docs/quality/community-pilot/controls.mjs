import { readFileSync } from 'node:fs'
import { strict as assert } from 'node:assert'
import { checkConfig, plan, verifyBytes } from './preflight.mjs'

const config = JSON.parse(readFileSync(new URL('./compose.json', import.meta.url)))
checkConfig(config)
const abc = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
await verifyBytes([Buffer.from('a'), Buffer.from('bc')], abc)
await assert.rejects(verifyBytes([], abc))
await assert.rejects(verifyBytes([Buffer.from('abd')], abc))
for (const mutate of [
  c => c.services.community.image = 'sonarqube:community',
  c => c.services.community.ports = ['9000:9000'],
  c => c.services.db.ports = ['5432:5432'],
  c => c.services.db.secrets = [],
  c => c.services.community.environment.SONAR_JDBC_URL = 'jdbc:postgresql://other/sonar',
  c => c.services.community.environment.SONAR_TELEMETRY_ENABLE = 'true',
  c => c.services.community.environment.SONAR_UPDATECENTER_ACTIVATE = 'true',
  c => c.services.db.environment.SONAR_JDBC_PASSWORD = 'fixture',
  c => c.services.community.environment.SONAR_FORCEAUTHENTICATION = 'false',
  c => c.networks.pilot.internal = false,
  c => c.services.db.volumes = [],
]) {
  const copy = structuredClone(config)
  mutate(copy)
  assert.throws(() => checkConfig(copy))
}

const sha = 'a'.repeat(40), tree = 'b'.repeat(40)
const env = { GITHUB_REPOSITORY:'Coglatate/Coglatas', GITHUB_REPOSITORY_ID:'1261244608',
  GITHUB_REPOSITORY_OWNER_ID:'362703801', GITHUB_EVENT_NAME:'workflow_dispatch',
  GITHUB_REF:'refs/heads/main', GITHUB_SHA:sha, GITHUB_RUN_ID:'1', GITHUB_RUN_ATTEMPT:'1' }
const checkout = { sha, tree, main:sha, dirty:false }
const evidence = { event:'workflow_dispatch', mode:'REPORT_ONLY', run:'1', attempt:'1', tree,
  tested:sha, head:sha, base:sha, angularTests:1, backendExecuted:1,
  reports:{ angular:'c'.repeat(64), dotnet:'d'.repeat(64) },
  totals:{ dotnet:{covered:1,lines:1}, angular:{covered:1,lines:2} } }
const result = plan(env, checkout, evidence)
assert.equal(result.state,'PLAN_ONLY')
assert.equal(result.properties['sonar.scm.revision'], sha)
assert.ok(!Object.keys(result.properties).some(key => /branch|pullrequest/i.test(key)))
for (const override of [{GITHUB_EVENT_NAME:'pull_request'}, {GITHUB_EVENT_NAME:'merge_group'},
  {GITHUB_REF:'refs/heads/other'}, {GITHUB_REPOSITORY_ID:'1'}, {GITHUB_SHA:tree}]) {
  assert.throws(() => plan({...env,...override}, checkout, evidence))
}
for (const override of [{dirty:true}, {main:tree}, {tree:sha}]) {
  assert.throws(() => plan(env, {...checkout,...override}, evidence))
}
for (const override of [{tested:tree}, {base:tree}, {event:'pull_request'}, {reports:{}},
  {angularTests:0}, {backendExecuted:0}, {totals:{}}, {run:'2'}, {attempt:'2'}]) {
  assert.throws(() => plan(env, checkout, {...evidence,...override}))
}
console.log('PASS isolated configuration and Main planning controls')
