import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  test: {
    server: {
      deps: {
        // Syncfusion's Angular wrappers publish CommonJS interop through
        // @syncfusion/ej2-angular-base. Keep the scope vendor-specific so Vitest
        // runs these packages through Vite instead of native Node ESM loading.
        inline: [/@syncfusion\/ej2-angular-/u],
      },
    },
    // Print individual test results in CI and locally.
    reporters: ['verbose'],
    coverage: {
      // The scanner's project root is the repository, one level above Angular.
      // Emit resolvable frontend/src paths without changing any coverage counts.
      reporter: [
        ['lcovonly', { projectRoot: fileURLToPath(new URL('../', import.meta.url)) }],
        'text-summary',
      ],
    },
    // Angular's test builder otherwise reuses a non-isolated fork across test
    // files. Each file owns TestBed and jsdom state, so isolate it to release
    // accumulated state before the next file is scheduled.
    isolate: true,
    setupFiles: ['./vitest.setup.ts'],
  },
});
