import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mapCurrentUserResponse } from '../src/app/core/auth/auth-session.api.ts';

const directory = process.argv[2];
if (!directory) {
  throw new Error('Supply the output directory from the C# wire harness.');
}

const wire = JSON.parse(readFileSync(join(directory, 'current-user-200.json'), 'utf8'));
assert.equal(Object.hasOwn(wire, 'currentWorkspace'), true);
assert.equal(wire.currentWorkspace, null);
assert.equal(Object.hasOwn(wire.workspaces[0], 'description'), true);
assert.equal(wire.workspaces[0].description, null);

assert.deepEqual(mapCurrentUserResponse(wire), {
  userId: wire.userId,
  displayName: wire.displayName,
  email: wire.email,
  systemRole: String(wire.systemRole),
  status: String(wire.status),
  capabilities: ['fixture:read'],
  currentWorkspace: null,
  workspaces: [{
    id: wire.workspaces[0].id,
    label: 'Synthetic Workspace',
    description: null
  }]
});

console.log('Angular mapped the current-user fixture generated from the server DTO.');
