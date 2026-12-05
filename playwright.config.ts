import { defineConfig, devices } from '@playwright/test';

const port = process.env.PLAYWRIGHT_PORT ?? '3101';
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 30_000,
  fullyParallel: false,
  reporter: [['list']],
  use: {
    baseURL,
    browserName: 'chromium',
    headless: true,
    ...devices['Desktop Chrome'],
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'npm run start:e2e',
    env: {
      PORT: port,
      STATESYNC_MEMORY: '1',
      SESSION_SECRET: 'e2e-test-secret-must-be-at-least-thirty-two-characters',
    },
    url: baseURL,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
