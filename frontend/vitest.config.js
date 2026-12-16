import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config.js';

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      environment: 'jsdom',
      globals: false,
      setupFiles: ['./tests/setupTests.js'],
      include: ['tests/**/*.dom.test.{js,jsx}'],
      css: false,
    },
  }),
);
