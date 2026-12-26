# Scoped theme and density

The application continues to select theme and density on the document root. The same palette, focus and sizing tokens can also be resolved for a local presentation scope. On a `.coglatas-theme-scope` wrapper, set `data-coglatas-theme` to `light` or `dark` and `data-coglatas-density` to `compact` or `comfortable`. The wrapper does not change stored preferences or the surrounding document. Shared focus and button-height aliases resolve within the wrapper using its own palette and density.

The Storybook **Shared / Design Tokens** examples exercise all four theme and density combinations with English and Japanese content. They use the product's native field and shared button styles. The product keeps its existing theme storage key, first-paint bootstrap, density rules and asset sources. A local scope is for presentation and carries no authorization or feature state.

Build and check the fixture from the repository root with the pinned Node and npm toolchain and the Playwright browsers installed:

```powershell
npm ci
npm --prefix frontend ci
npm --prefix frontend run build
npm --prefix frontend run build-storybook
node tests/ui/check-design-token-storybook.mjs
```

The browser check uses an isolated loopback server. It verifies scoped palette and density, preserved document state, native button focus, forced colors, reduced motion, and narrow layout. Chromium also checks the story for axe violations. This fixture establishes the local token contract. Broader product interaction, screen reader and zoom coverage remain with [#3729](https://github.com/Coglatate/Coglatas/issues/3729) and [#3730](https://github.com/Coglatate/Coglatas/issues/3730).
