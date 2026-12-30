import type { StorybookConfig } from '@storybook/angular';

const config: StorybookConfig = {
  "stories": [
    "../src/**/*.mdx",
    "../src/**/*.stories.@(js|jsx|mjs|ts|tsx)"
  ],
  "addons": [
    "@storybook/addon-a11y",
    "@storybook/addon-docs",
    "@storybook/addon-onboarding"
  ],
  "framework": "@storybook/angular",
  "core": {
    "disableTelemetry": true
  },
  webpackFinal: async (config) => {
    for (const plugin of config.plugins ?? []) {
      if (plugin && typeof plugin === 'object' && plugin.constructor.name === 'HtmlWebpackPlugin') {
        // Temporary mitigation for GHSA-8hjf-fpv2-qp3w: skip vulnerable HTML minification in Storybook.
        const htmlWebpackPlugin = plugin as { options?: { minify?: boolean } };
        if (htmlWebpackPlugin.options) {
          htmlWebpackPlugin.options.minify = false;
        }
      }
    }

    return config;
  },
};
export default config;
