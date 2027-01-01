import { readFileSync } from 'node:fs';
import type { StorybookConfig } from '@storybook/angular-vite';

const { assets } = JSON.parse(readFileSync(new URL('../angular.json', import.meta.url), 'utf8'))
  .projects.frontend.architect.build.options as {
  assets: Array<{ input: string; glob: string; output?: string }>;
};

const config: StorybookConfig = {
  stories: ['../src/**/*.mdx', '../src/**/*.stories.@(js|jsx|mjs|ts|tsx)'],
  addons: [],
  staticDirs: assets.flatMap(({ input, glob, output }) =>
    output?.startsWith('assets/vendor/syncfusion/')
      ? [{ from: `../${input}/${glob}`, to: `/${output}/${glob}` }]
      : []
  ),
  framework: {
    name: '@storybook/angular-vite',
    options: {}
  }
};

export default config;
