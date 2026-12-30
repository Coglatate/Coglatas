import type { StorybookConfig } from '@storybook/angular';

const config: StorybookConfig = {
  stories: ['../src/**/*.mdx', '../src/**/*.stories.@(js|jsx|mjs|ts|tsx)'],
  addons: [],
  framework: {
    name: '@storybook/angular',
    options: {}
  },
  webpackFinal: async (config) => {
    // GHSA-fqqw-8w82-9whr: disable the vulnerable HTML minifier until it is patched.
    for (const plugin of config.plugins ?? []) {
      if (plugin && typeof plugin === 'object' && plugin.constructor.name === 'HtmlWebpackPlugin') {
        (plugin as { options: { minify?: boolean } }).options.minify = false;
      }
    }

    return config;
  }
};

export default config;
