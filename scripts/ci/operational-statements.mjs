import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createInstrumenter } from '../../frontend/node_modules/@vitest/istanbul-lib-instrument/dist/index.mjs';

const output = process.env.WAVE0_STATEMENT_DIR;
const paths = JSON.parse(process.env.WAVE0_STATEMENT_SCOPE);
const scope = new Map(paths.map(path => [pathToFileURL(resolve(path)).href, path]));
const instrument = createInstrumenter({ coverageVariable: '__wave0OperationalCoverage' });

registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    const path = scope.get(url);
    if (!path) return loaded;
    const source = typeof loaded.source === 'string' ? loaded.source : Buffer.from(loaded.source).toString('utf8');
    return { ...loaded, source: instrument.instrumentSync(source, path) };
  },
});

process.once('exit', () => {
  const coverage = globalThis.__wave0OperationalCoverage;
  if (coverage && Object.keys(coverage).length) {
    writeFileSync(join(output, `statements-${process.pid}-${randomUUID()}.json`), JSON.stringify(coverage), { flag: 'wx' });
  }
});
