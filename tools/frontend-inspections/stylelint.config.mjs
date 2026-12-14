import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nonSourceGlobs } from './scope.mjs';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

export default {
  extends: ['stylelint-config-standard-scss'],
  customSyntax: 'postcss-scss',
  defaultSeverity: 'warning',
  reportDescriptionlessDisables: true,
  reportInvalidScopeDisables: true,
  reportNeedlessDisables: true,
  reportUnscopedDisables: true,
  // Stylelint resolves ignoreFiles relative to the config, not the lint cwd.
  ignoreFiles: nonSourceGlobs.map((pattern) => resolve(repoRoot, pattern))
};
