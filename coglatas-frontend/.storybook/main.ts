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
  // Temporary mitigation for GHSA-fqqw-8w82-9whr until html-minifier-terser is patched.
  webpackFinal: async (config) => {
    for (const plugin of config.plugins ?? []) {
      if (plugin && typeof plugin === "object") {
        const candidate = plugin as {
          constructor?: { name?: string };
          options?: { minify?: unknown };
        };
        if (candidate.constructor?.name === "HtmlWebpackPlugin" && candidate.options) {
          candidate.options.minify = false;
        }
      }
    }
    return config;
  },
  "core": {
    "disableTelemetry": true
  }
};
export default config;
