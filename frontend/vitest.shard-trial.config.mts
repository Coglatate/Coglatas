import { defineConfig } from 'vitest/config';
import base from './vitest.config.ts';

const shard = process.env['COGLATAS_TRIAL_VITEST_SHARD'];
if (shard !== undefined && shard !== '1/2' && shard !== '2/2') {
  throw new Error('Unknown Vitest qualification shard.');
}

export default defineConfig({ ...base, test: { ...base.test, shard } });
