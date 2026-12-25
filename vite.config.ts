import { defineConfig } from 'vitest/config';

export default defineConfig({
  base: './', // relative, so the site works from any subfolder
  define: { __BUILD__: JSON.stringify((process.env.GITHUB_SHA ?? 'local').slice(0, 7)) },
  build: { target: 'safari16' },
  test: { include: ['tests/unit/**/*.test.ts'] },
});
