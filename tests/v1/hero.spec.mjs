import { test, expect } from '@playwright/test';

const RESUME = 'https://seoyoung-like.github.io/blueseo-resume/';
const GITHUB = 'https://github.com/SeoYoung-like';
const HERO = 'main#main > section#top';

const heroLinks = (page) =>
  page.locator(HERO).getByRole('navigation', { name: '공개 링크' }).getByRole('link');

// Hero에서 화면에 보이는 글자의 줄 단위 사각형과 계산 스타일. .sr-only처럼 1px로 잘린 글자는 뺀다.
const textBoxes = (page) =>
  page.locator(HERO).evaluate((hero) => {
    const boxes = [];
    const walker = document.createTreeWalker(hero, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const element = node.parentElement;
      const own = element.getBoundingClientRect();
      const text = node.textContent.trim();
      if (!text || !element.checkVisibility({ visibilityProperty: true }) || own.width <= 1 || own.height <= 1) continue;
      const style = getComputedStyle(element);
      const size = parseFloat(style.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const { left, top, right, bottom } of range.getClientRects()) {
        boxes.push({ text, color: style.color, large, inLink: !!element.closest('a'), left, top, right, bottom });
      }
    }
    return boxes;
  });

const outsideViewport = (page, boxes) => {
  const { width, height } = page.viewportSize();
  return boxes.filter((b) => b.left < 0 || b.top < 0 || b.right > width || b.bottom > height);
};

async function expectInFirstScreen(page) {
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  const hero = page.locator(HERO);
  const targets = {
    'h1 BlueSEO': hero.getByRole('heading', { level: 1, name: 'BlueSEO', exact: true }),
    '역할': hero.getByText('AI-Native Developer', { exact: true }),
    '소개(전문 분야)': hero.locator('p', { hasText: '크롤링' }),
    '소개(제품 구현)': hero.locator('p', { hasText: '배포' }),
    'Resume 링크': hero.locator(`a[href="${RESUME}"]`),
    'GitHub 링크': hero.locator(`a[href="${GITHUB}"]`),
  };
  for (const [name, target] of Object.entries(targets)) {
    await expect(target, name).toHaveCount(1);
    await expect(target, name).toBeVisible();
    const box = await target.evaluate((element) => element.getBoundingClientRect().toJSON());
    expect(outsideViewport(page, [box]), `${name}: 첫 화면 밖`).toEqual([]);
  }
  for (const url of [RESUME, GITHUB]) {
    const hit = await hero.locator(`a[href="${url}"]`).evaluate((link) => {
      const box = link.getBoundingClientRect();
      return link.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    });
    expect(hit, `${url}: 링크 중심점이 가려짐`).toBe(true);
  }
  expect(outsideViewport(page, await textBoxes(page)), '첫 화면 밖 글자').toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), '가로 스크롤').toBe(true);
}

const channel = (value) => {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
const contrast = (a, b) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
};
// 'rgb(r, g, b)' 또는 'rgba(r, g, b, a)'. 반투명 색은 이 검사가 다루지 않으므로 실패시킨다.
const opaqueRgb = (css) => {
  const [r, g, b, alpha = 1] = css.match(/[\d.]+/g).map(Number);
  expect(alpha, `불투명 색이어야 함: ${css}`).toBe(1);
  return [r, g, b];
};
const minimumRatio = (box) => (box.large ? 3 : 4.5);

// 글자를 투명하게 만든 화면에서 각 글자 상자 뒤의 모든 픽셀 색을 모아, 글자색과 가장 낮은 대비를 잰다.
async function expectReadable(page, state) {
  const boxes = await textBoxes(page);
  const texts = boxes.map((box) => box.text).join(' ');
  for (const word of ['BlueSEO', 'AI-Native Developer', '크롤링', '배포', 'Resume', 'GitHub']) {
    expect(texts, `측정 대상에 "${word}"`).toContain(word);
  }
  expect(outsideViewport(page, boxes), '화면 밖 글자는 캡처로 잴 수 없음').toEqual([]);

  await page.addStyleTag({ content: `${HERO}, ${HERO} * { color: transparent !important; text-shadow: none !important; }` });
  const png = (await page.screenshot({ scale: 'css' })).toString('base64');
  const behind = await page.evaluate(async ({ boxes, png }) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d');
    context.drawImage(image, 0, 0);
    return boxes.map(({ left, top, right, bottom }) => {
      const x = Math.floor(left);
      const y = Math.floor(top);
      const { data } = context.getImageData(x, y, Math.ceil(right) - x, Math.ceil(bottom) - y);
      const colors = new Set();
      for (let i = 0; i < data.length; i += 4) colors.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
      return [...colors];
    });
  }, { boxes, png });

  const measured = boxes.map((box, i) => {
    const text = opaqueRgb(box.color);
    const ratio = Math.min(...behind[i].map((n) => contrast(text, [n >> 16, (n >> 8) & 255, n & 255])));
    return { ...box, ratio };
  });
  const { width, height } = page.viewportSize();
  const summary = measured.map((m) => `${m.text.slice(0, 10)}=${m.ratio.toFixed(2)}/${minimumRatio(m)}`);
  console.log(`최저 대비 ${state} ${width}x${height}: ${summary.join(' | ')}`);
  for (const m of measured) {
    expect.soft(m.ratio, `${state} "${m.text}" 대비`).toBeGreaterThanOrEqual(minimumRatio(m));
  }
}

test('(a) 첫 화면에 정체성 문구와 두 링크가 모두 보이고 링크가 가려지지 않는다', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('AI-Native Developer', { exact: true }), '역할 문구').toBeVisible();
  await expectInFirstScreen(page);
});

test('(b) 소개는 크롤링·Python·AI/AX를 먼저 말하고 제품 구현·배포·운영을 잇는다', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('main'), '소개 문구').toContainText('크롤링');
  const intro = (await page.locator(`${HERO} p`).allInnerTexts()).join(' ');
  const position = (word) => {
    expect(intro, `Hero 소개에 "${word}"`).toContain(word);
    return intro.indexOf(word);
  };
  const first = ['크롤링', 'Python', 'AI/AX'].map(position);
  const then = ['풀스택', '모바일', 'GUI', '배포', '운영'].map(position);
  expect(Math.max(...first), '전문 분야가 먼저').toBeLessThan(Math.min(...then));
});

test('(c) Hero 링크는 정한 주소를 원문에 한 번만 두고 같은 탭에서 연다', async ({ page, context, request }) => {
  const visited = [];
  await page.route((url) => url.hostname !== '127.0.0.1', (route) => {
    if (route.request().isNavigationRequest()) visited.push(route.request().url());
    return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>stub</title>' });
  });
  await page.goto('/');
  const links = heroLinks(page);
  await expect(links, 'Hero 공개 링크 2개').toHaveCount(2);
  const source = await (await request.get('/')).text();
  for (const [i, url] of [RESUME, GITHUB].entries()) {
    await expect(links.nth(i)).toHaveAttribute('href', url);
    await expect(links.nth(i)).not.toHaveAttribute('target', '_blank');
    expect(source.split(url).length - 1, `${url} 원문 정의 횟수`).toBe(1);
  }
  await expect(page.getByRole('link', { name: /blog|tools|블로그|도구/i })).toHaveCount(0);

  for (const [i, url] of [RESUME, GITHUB].entries()) {
    await page.goto('/');
    await links.nth(i).click();
    await expect(page).toHaveURL(url);
  }
  expect(visited).toEqual([RESUME, GITHUB]);
  expect(context.pages()).toHaveLength(1);
});

test('(d) 링크 이름에 목적지와 외부 이동 표시가 있다', async ({ page }) => {
  await page.goto('/');
  for (const [url, destination] of [[RESUME, /Resume|이력서/], [GITHUB, /GitHub/]]) {
    const link = page.locator(`a[href="${url}"]`);
    await expect(link).toHaveCount(1);
    await expect(link).toHaveAccessibleName(destination);
    await expect(link).toHaveAccessibleName(/외부 사이트/);
  }
});

test('(e) 정상 로딩: 광학 배경이 적용되고 글자 대비가 충분하며 콘솔 오류가 없다', async ({ page }) => {
  const errors = [];
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  page.on('pageerror', (error) => errors.push(error.message));
  const backgrounds = [];
  page.on('response', (response) => response.url().endsWith('/assets/hero-optics.svg') && backgrounds.push(response));

  await page.goto('/');
  await expect.poll(() => backgrounds.map((r) => r.status()), { message: 'hero-optics.svg 200 응답' }).toContain(200);
  expect(await backgrounds[0].finished()).toBeNull();
  await expect(page.locator(HERO)).toHaveCSS('background-image', /assets\/hero-optics\.svg/);
  await expectReadable(page, '정상');
  expect(errors).toEqual([]);
});

test('(f) 배경 요청이 실패해도 대체 배경색 위에서 읽히고 첫 화면 배치가 유지된다', async ({ page }) => {
  let aborted = 0;
  await page.route('**/hero-optics.svg', (route) => {
    aborted += 1;
    return route.abort();
  });
  await page.goto('/');
  await expect.poll(() => aborted, { message: '배경 차단 호출' }).toBeGreaterThanOrEqual(1);
  expect(await page.evaluate(() => [...document.images].filter((i) => i.complete && !i.naturalWidth).length)).toBe(0);
  await expectInFirstScreen(page);

  // 선언한 대체색 자체와의 대비. 링크 글자는 버튼 면 위에 있어 아래 픽셀 측정이 담당한다.
  const fallback = opaqueRgb(await page.locator(HERO).evaluate((hero) => getComputedStyle(hero).backgroundColor));
  for (const box of (await textBoxes(page)).filter((b) => !b.inLink)) {
    expect(contrast(opaqueRgb(box.color), fallback), `대체색 위 "${box.text}"`).toBeGreaterThanOrEqual(minimumRatio(box));
  }
  await expectReadable(page, '배경 실패');
});
