import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  workers: 4,
  timeout: 20000,
  forbidOnly: !!process.env.CI,
  use: { baseURL: 'http://localhost:4173/dsp-devtool/', viewport: { width: 1180, height: 820 }, hasTouch: true },
  projects: [
    { name: 'touch', testMatch: ['touch.spec.ts', 'sound.spec.ts'], use: { browserName: 'chromium' } },
    { name: 'webkit', testMatch: ['webkit.spec.ts', 'sound.spec.ts'], use: { browserName: 'webkit' } },
  ],
  webServer: {
    command: 'npx vite preview --base /dsp-devtool/ --port 4173 --strictPort',
    url: 'http://localhost:4173/dsp-devtool/', reuseExistingServer: !process.env.CI,
  },
});
