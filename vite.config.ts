import { defineConfig } from 'vite';

// `--mode single` produces a self-contained build (no service worker, no
// manifest) that scripts/inline.mjs folds into one HTML file for hosting
// inside sandboxed viewers.
export default defineConfig(({ mode }) => ({
  base: './',
  publicDir: mode === 'single' ? false : 'public',
  build: {
    target: 'es2020',
    outDir: mode === 'single' ? 'dist-single' : 'dist',
    assetsInlineLimit: mode === 'single' ? 100_000_000 : 4096,
    sourcemap: false,
  },
  define: {
    __SINGLE__: JSON.stringify(mode === 'single'),
  },
  test: {
    include: ['tests/unit/**/*.test.ts'],
  },
}));
