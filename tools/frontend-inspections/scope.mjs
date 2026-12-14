// Shared repository-relative exclusions for generated output and inactive source.
export const nonSourceGlobs = Object.freeze([
  '**/node_modules/**',
  '**/bin/**',
  '**/obj/**',
  '**/dist/**',
  '**/.angular/**',
  '**/coverage/**',
  '**/TestResults/**',
  '**/test-results/**',
  '**/playwright-report/**',
  '**/.playwright/**',
  '**/.qodana/**',
  '**/storybook-static/**',
  'src/Coglatas.Web/wwwroot/**',
  'coglatas-frontend/**',
  'artifacts/**',
  '.tmp/**'
]);
