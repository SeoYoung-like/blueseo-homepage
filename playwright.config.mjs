import { defineConfig } from '@playwright/test';

const port = 4173;
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: './tests/v1',
  forbidOnly: true,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop-1280x720', use: { viewport: { width: 1280, height: 720 } } },
    { name: 'desktop-1440x900', use: { viewport: { width: 1440, height: 900 } } },
    { name: 'mobile-360x740', use: { viewport: { width: 360, height: 740 } } },
    { name: 'mobile-390x844', use: { viewport: { width: 390, height: 844 } } },
  ],
  webServer: {
    command: `python -m http.server ${port} --bind 127.0.0.1 --directory docs`,
    url: baseURL,
    // 여러 worktree가 같은 포트를 쓴다. 떠 있는 서버를 재사용하면 다른 worktree의 docs/를 검사하게 된다.
    reuseExistingServer: false,
  },
});
