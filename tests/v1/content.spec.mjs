import { test, expect } from '@playwright/test';

// 정적 문서라 로드 직후 상태를 바로 판정한다. 없는 요소를 기다리다 시간 초과로 실패하지 않게 한다.

const FOOTER_LINKS = ['#top', '#about', '#areas'];

async function tabTo(page, link) {
  for (let presses = 0; presses < 10; presses += 1) {
    await page.keyboard.press('Tab');
    if (await link.evaluate((element) => element === document.activeElement)) return;
  }
  throw new Error('Tab 10번 안에 링크에 닿지 못함');
}

// 영역 윗변이 화면 윗변에 닿거나, 문서 끝이라 더 못 내려가면 화면 안에 보여야 도착이다.
const arrival = (page, selector) =>
  page.evaluate((target) => {
    const { top } = document.querySelector(target).getBoundingClientRect();
    const max = document.documentElement.scrollHeight - innerHeight;
    const atEnd = Math.abs(scrollY - max) <= 1 && top >= 0 && top < innerHeight;
    return scrollY > 0 && (Math.abs(top) <= 1 || atEnd) ? 'arrived' : JSON.stringify({ scrollY, top, max });
  }, selector);

test('(a) main은 Hero → About → Development Areas 순서이고 Footer가 뒤따르며 제목 계층이 이어진다', async ({ page }) => {
  await page.goto('/');
  const sections = await page.locator('main#main section[id]').evaluateAll((list) => list.map((s) => s.id));
  expect(sections, 'main 안의 영역과 순서').toEqual(['top', 'about', 'areas']);

  const footer = page.getByRole('contentinfo');
  expect(await footer.count(), 'main 밖의 footer').toBe(1);
  const followsMain = await footer.evaluate(
    (element) => !!(document.querySelector('main').compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING),
  );
  expect(followsMain, 'footer가 main 뒤').toBe(true);

  expect(await page.getByRole('heading', { level: 1 }).count()).toBe(1);
  expect(await page.getByRole('heading', { level: 2 }).allTextContents()).toEqual(['About', 'Development Areas']);
  expect(await page.locator('#about h2').allTextContents()).toEqual(['About']);
  expect(await page.locator('#areas h2').allTextContents()).toEqual(['Development Areas']);
});

test('(b) About은 3~5단계 AI 활용 흐름을, Areas는 핵심 분야를 제품 구현 역량보다 먼저 보여준다', async ({ page }) => {
  await page.goto('/');
  expect(await page.locator('#about ol').count(), 'About의 순서 목록').toBe(1);
  const steps = await page.locator('#about ol > li').allInnerTexts();
  expect(steps.length, 'AI 활용 흐름 단계 수').toBeGreaterThanOrEqual(3);
  expect(steps.length, 'AI 활용 흐름 단계 수').toBeLessThanOrEqual(5);

  const flow = steps.join('\n');
  const order = ['기획', '디자인', '구현', '리뷰', '배포'].map((word) => {
    expect(flow, `흐름에 "${word}"`).toContain(word);
    return flow.indexOf(word);
  });
  expect(order, '기획 → 디자인 → 구현 → 리뷰 → 배포 순서').toEqual([...order].sort((a, b) => a - b));
  expect(flow).toContain('운영');

  const about = await page.locator('#about').innerText();
  for (const word of ['크롤링', 'Python', 'AI/AX', '배포', '운영', 'AI 에이전트', '사람']) {
    expect(about, `About에 "${word}"`).toContain(word);
  }

  const areas = await page.locator('#areas').innerText();
  const position = (word) => {
    expect(areas, `Areas에 "${word}"`).toContain(word);
    return areas.indexOf(word);
  };
  const core = ['Web Crawling', 'Python', 'AI/AX'].map(position);
  const product = ['풀스택', '모바일', 'GUI', '배포'].map(position);
  expect(Math.max(...core), '핵심 분야가 제품 구현 역량보다 먼저').toBeLessThan(Math.min(...product));
});

test('(c) Footer에 브랜드와 탐색 링크가 있고 키보드로 누르면 해당 영역으로 간다', async ({ page }) => {
  await page.goto('/');
  const footer = page.getByRole('contentinfo');
  expect(await footer.count(), 'footer').toBe(1);
  await expect(footer).toContainText('BlueSEO');
  const hrefs = await footer.getByRole('link').evaluateAll((links) => links.map((a) => a.getAttribute('href')));
  expect(hrefs).toEqual(FOOTER_LINKS);

  for (const hash of FOOTER_LINKS) {
    await page.goto('/');
    await tabTo(page, footer.locator(`a[href="${hash}"]`));
    if (hash === '#top') {
      // Footer에 포커스가 간 아래쪽에서 맨 위로 돌아와야 한다.
      expect(await page.evaluate(() => scrollY)).toBeGreaterThan(0);
    } else {
      // Tab이 이미 문서 끝까지 내렸을 수 있으므로, 되돌린 뒤 Enter가 움직였는지 본다.
      await page.evaluate(() => window.scrollTo(0, 0));
    }
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`${hash}$`));
    if (hash === '#top') {
      await expect.poll(() => page.evaluate(() => scrollY), { message: hash }).toBe(0);
    } else {
      await expect.poll(() => arrival(page, hash), { message: hash }).toBe('arrived');
    }
  }
});

test('(d) 첫 Tab은 건너뛰기 링크이고 Enter는 본문 시작으로 옮긴다', async ({ page }) => {
  await page.goto('/');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: '본문으로 건너뛰기' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => document.activeElement.id)).toBe('main');
});
