import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PactV3 } from '@pact-foundation/pact';

const directory = await mkdtemp(join(tmpdir(), 'coglatas-forms-pact-'));
const workspaceId = '00000000-0000-0000-0000-000000000001';
const formId = '00000000-0000-0000-0000-000000000002';
const route = `/api/v1/core/workspaces/${workspaceId}/survey-forms/${formId}`;
const description = 'Workshop feedback instructions';
const pact = new PactV3({
  consumer: 'FormsEditorPilot',
  provider: 'FormsApiPilot',
  dir: directory,
  logLevel: 'warn',
});

await pact
  .uponReceiving('the selected workspace draft with its description')
  .withRequest({ method: 'GET', path: route })
  .willRespondWith({
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: { data: { id: formId, title: 'Workshop feedback', versionNo: 1, description } },
  })
  .executeTest(async ({ url }) => {
    const endpoint = new URL(route, url);
    assert.equal(endpoint.hostname, '127.0.0.1');
    const response = await fetch(endpoint, { redirect: 'error' });
    assert.equal(response.status, 200);
    const { data } = await response.json();
    assert.equal(data.id, formId);
    assert.equal(data.description, description);
  });

console.log(join(directory, 'FormsEditorPilot-FormsApiPilot.json'));
