import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadOsPortabilityContract, verifyRepositoryOsPortability } from '../../scripts/ci/os-portability-contract.mjs';
import { readOwnedRepositoryText } from '../../scripts/ci/verify-sonar-node-coverage.mjs';

async function checkout(t) {
  const parent = await mkdtemp(path.join(os.homedir(), 'coglatas-repository-read-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const root = path.join(parent, 'checkout');
  const contract = await loadOsPortabilityContract();
  const contractPath = path.join(parent, 'contract.json');
  await mkdir(root);
  await writeFile(contractPath, JSON.stringify(contract));
  return { parent, root, contractPath, workflow: contract.workflow };
}

test('a linked workflow directory cannot redirect the verifier outside the checkout', async t => {
  const { parent, root, contractPath, workflow } = await checkout(t);
  const outside = path.join(parent, 'outside');
  await mkdir(path.join(outside, 'workflows'), { recursive: true });
  await writeFile(path.join(outside, 'workflows', path.basename(workflow)), 'external fixture');
  await symlink(outside, path.join(root, '.github'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => readOwnedRepositoryText(root, workflow), { code: 'SOURCE' });
  await assert.rejects(verifyRepositoryOsPortability(root, { contractPath }),
    error => error.message.startsWith('Unable to read ' + workflow + ':') && !error.message.includes('external fixture'));
});

test('an individual input link is refused even when its contents match an ordinary input', async t => {
  const { parent, root, contractPath, workflow } = await checkout(t);
  await mkdir(path.dirname(path.join(root, workflow)), { recursive: true });
  const file = path.join(parent, 'other.yml');
  await writeFile(file, 'identical');
  await writeFile(path.join(root, 'owned.yml'), 'identical');
  assert.equal(readOwnedRepositoryText(root, 'owned.yml'), 'identical');
  if (process.platform === 'win32') {
    // A directory junction is covered above without requiring local symlink privileges.
    await mkdir(path.join(root, workflow));
  } else {
    await symlink(file, path.join(root, workflow));
  }
  assert.throws(() => readOwnedRepositoryText(root, workflow), { code: 'SOURCE' });
  await assert.rejects(verifyRepositoryOsPortability(root, { contractPath }),
    error => error.message.startsWith('Unable to read ' + workflow + ':'));
});

test('repository path fields reject drive-relative and noncanonical forms on every OS', async t => {
  const { root, contractPath } = await checkout(t);
  const contract = await loadOsPortabilityContract();
  for (const workflow of ['C:workflow.yml', 'dir//file.yml', 'dir/./file.yml', 'workflow.yml\0', ' workflow.yml']) {
    await writeFile(contractPath, JSON.stringify({ ...contract, workflow }));
    await assert.rejects(verifyRepositoryOsPortability(root, { contractPath }),
      /workflow must be a normalized repository-relative path/u);
  }
});