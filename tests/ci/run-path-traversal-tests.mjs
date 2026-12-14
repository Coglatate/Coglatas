#!/usr/bin/env node
import { spawnSync } from 'node:child_process';

const result = spawnSync(process.execPath, [
  '--test',
  'tests/ci/os-portability-contract.node-test.mjs',
  'tests/ui/playwright-full-source-list.node-test.mjs',
  'tests/ci/readUtf8-path-traversal.node-test.mjs'
], {
  cwd: process.cwd(),
  stdio: 'inherit',
  encoding: 'utf8'
});

process.exit(result.status ?? 1);
