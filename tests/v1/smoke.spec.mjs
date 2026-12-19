import { test, expect } from '@playwright/test';

test('현재 docs/index.html이 열린다', async ({ page, browser }) => {
  const response = await page.goto('/');

  const [width, height] = await page.evaluate(() => [window.innerWidth, window.innerHeight]);
  console.log(`chromium ${browser.version()} viewport ${width}x${height}`);

  expect(response.status()).toBe(200);
  await expect(page.locator('html')).toHaveAttribute('lang', 'ko');
  const title = page.getByRole('heading', { level: 1 });
  await expect(title).toBeVisible();
  await expect(title).toContainText('BlueSEO');
});
