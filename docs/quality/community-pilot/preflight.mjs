// Offline checks only. Never start containers, call Sonar or accept scanner options here.
import { createReadStream, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { strict as assert } from 'node:assert'
import { pathToFileURL } from 'node:url'

export function checkConfig(config) {
  const { db, community } = config.services
  assert.deepEqual(Object.keys(config.services).sort(), ['community', 'db'])
  assert.deepEqual(config.networks, { pilot: { internal: true } })
  assert.equal(db.image, 'postgres:17.12@sha256:00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57')
  assert.equal(community.image, 'sonarqube:26.12.0.136340-community@sha256:823d10b1fb7b1524c9abd339f13caefbe52a5d1e26f5b3d436099b0aa7e941dc')
  for (const service of [db, community]) {
    assert.deepEqual(service.networks, ['pilot'])
    assert.equal(service.pull_policy, 'never')
    assert.ok(service.healthcheck.test.length)
    assert.ok(!service.privileged && !service.build && !service.network_mode)
    assert.ok(service.environment.SONAR_JDBC_PASSWORD.startsWith('$' + '{SONAR_JDBC_PASSWORD:?'))
  }
  assert.equal(db.ports, undefined)
  assert.deepEqual(community.ports, ['127.0.0.1:19000:9000'])
  assert.equal(community.environment.SONAR_FORCEAUTHENTICATION, 'true')
  assert.equal(community.environment.SONAR_JDBC_USERNAME, 'sonar')
  assert.equal(community.environment.SONAR_JDBC_URL, 'jdbc:postgresql://db:5432/sonar')
  assert.equal(community.environment.SONAR_TELEMETRY_ENABLE, 'false')
  assert.equal(community.environment.SONAR_UPDATECENTER_ACTIVATE, 'false')
  assert.deepEqual(db.secrets, ['admin'])
  assert.ok(config.secrets.admin.file.startsWith('$' + '{PILOT_ADMIN_SECRET_FILE:?'))
  assert.equal(db.environment.POSTGRES_PASSWORD_FILE, '/run/secrets/admin')
  assert.deepEqual(community.volumes, ['data:/opt/sonarqube/data','logs:/opt/sonarqube/logs','extensions:/opt/sonarqube/extensions'])
  assert.deepEqual(db.volumes, ['database:/var/lib/postgresql/data','./bootstrap.sql:/docker-entrypoint-initdb.d/10-sonar.sql:ro'])
}

export function plan(env, checkout, evidence) {
  assert.equal(env.GITHUB_REPOSITORY, 'Coglatate/Coglatas')
  assert.equal(env.GITHUB_REPOSITORY_ID, '1261244608')
  assert.equal(env.GITHUB_REPOSITORY_OWNER_ID, '362703801')
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch')
  assert.equal(env.GITHUB_REF, 'refs/heads/main')
  assert.match(checkout.sha, /^[0-9a-f]{40}$/)
  assert.match(checkout.tree, /^[0-9a-f]{40}$/)
  assert.equal(checkout.sha, env.GITHUB_SHA)
  assert.equal(checkout.sha, checkout.main)
  assert.equal(checkout.dirty, false)
  assert.equal(evidence.event, 'workflow_dispatch')
  assert.equal(evidence.run, env.GITHUB_RUN_ID)
  assert.equal(evidence.attempt, env.GITHUB_RUN_ATTEMPT)
  assert.equal(evidence.mode, 'REPORT_ONLY')
  assert.equal(evidence.tree, checkout.tree)
  for (const field of ['tested','head','base']) assert.equal(evidence[field], checkout.sha)
  for (const field of ['run','attempt']) assert.match(evidence[field], /^[1-9]\d*$/)
  for (const [language, tests] of [['dotnet','backendExecuted'], ['angular','angularTests']]) {
    assert.match(evidence.reports[language], /^[0-9a-f]{64}$/)
    const { covered, lines } = evidence.totals[language]
    assert.ok(Number.isSafeInteger(evidence[tests]) && evidence[tests] > 0)
    assert.ok(Number.isSafeInteger(covered) && Number.isSafeInteger(lines) && covered > 0 && covered <= lines)
  }
  return {
    state: 'PLAN_ONLY', revision: checkout.sha, tree: checkout.tree,
    properties: {
      'sonar.projectKey': 'Coglatate_Coglatas_pilot',
      'sonar.scm.revision': checkout.sha,
      'sonar.scanner.scanAll': 'true',
      'sonar.cs.opencover.reportsPaths': 'artifacts/sonar-dotnet/verified.opencover.xml',
      'sonar.javascript.lcov.reportPaths': 'frontend/coverage/frontend/lcov.info',
    },
  }
}

export async function verifyBytes(stream, expected) {
  const hash = createHash('sha256')
  let size = 0
  for await (const chunk of stream) {
    size += chunk.length
    hash.update(chunk)
  }
  assert.ok(size > 0 && hash.digest('hex') === expected)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    checkConfig(JSON.parse(readFileSync(new URL('./compose.json', import.meta.url))))
    const git = (...args) => execFileSync('git', args, {encoding:'utf8', stdio:['ignore','pipe','pipe']}).trim()
    const checkout = { sha: git('rev-parse','HEAD'), tree: git('rev-parse','HEAD^{tree}'),
      main: git('rev-parse','refs/remotes/origin/main'),
      dirty: Boolean(git('status','--porcelain','--untracked-files=all')) }
    const evidence = JSON.parse(readFileSync(process.argv[2], 'utf8'))
    const result = plan(process.env, checkout, evidence)
    await verifyBytes(createReadStream(result.properties['sonar.cs.opencover.reportsPaths']), evidence.reports.dotnet)
    await verifyBytes(createReadStream(result.properties['sonar.javascript.lcov.reportPaths']), evidence.reports.angular)
    console.log(JSON.stringify(result))
  } catch {
    console.error('BLOCKED pilot plan. Check Main identity, checkout, configuration and native evidence.')
    process.exitCode = 1
  }
}
