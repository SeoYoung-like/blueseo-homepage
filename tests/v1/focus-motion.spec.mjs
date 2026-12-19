import { createHash } from 'node:crypto';
import { test, expect } from '@playwright/test';

// CSS 파일 이름의 지문: 커밋(LF) 내용의 SHA-256 앞 12자리. CRLF로 체크아웃한 작업본도 같은 값이 나와야 한다.
const cssVersion = (css) => createHash('sha256').update(css.replace(/\r\n/g, '\n')).digest('hex').slice(0, 12);
const fingerprinted = (css) => `site.${cssVersion(css)}.css`;
// V1 HTML이 실제로 가리키는 stylesheet. 파일 이름을 검사에 적어 두지 않는다.
const stylesheetHref = (html) => html.match(/<link rel="stylesheet" href="([^"]*)">/)?.[1];

// 건너뛰기 → Resume → GitHub → Footer 탐색 3개
const TAB_ORDER = [
  '#main',
  'https://seoyoung-like.github.io/blueseo-resume/',
  'https://github.com/SeoYoung-like',
  '#top',
  '#about',
  '#areas',
];

const channel = (value) => {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
const contrast = (a, b) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
};
// 'rgb(r, g, b)' 또는 'rgba(r, g, b, a)'
const rgba = (css) => {
  const [r, g, b, alpha = 1] = css.match(/[\d.]+/g).map(Number);
  return { rgb: [r, g, b], alpha };
};

const focused = (page) =>
  page.evaluate(() => {
    const element = document.activeElement;
    const style = getComputedStyle(element);
    const { left, top, right, bottom } = element.getBoundingClientRect();
    return {
      href: element.getAttribute('href'),
      name: element.textContent.replace(/\(.*$/s, '').trim(),
      focusVisible: element.matches(':focus-visible'),
      style: style.outlineStyle,
      width: parseFloat(style.outlineWidth),
      color: style.outlineColor,
      box: { left, top, right, bottom },
    };
  });

// 링크 주변의 선언 배경: Hero 대체색과, 본문 배경에 겹친 반투명 패널색.
const surfaces = async (page) => {
  const css = await page.evaluate(() => ({
    fallback: getComputedStyle(document.querySelector('#top')).backgroundColor,
    panel: getComputedStyle(document.querySelector('#about')).backgroundColor,
    body: getComputedStyle(document.body).backgroundColor,
  }));
  const body = rgba(css.body).rgb;
  const panel = rgba(css.panel);
  return {
    '대체색': rgba(css.fallback).rgb,
    '패널색': panel.rgb.map((value, i) => panel.alpha * value + (1 - panel.alpha) * body[i]),
  };
};

// outline 색만 투명·검정·흰색으로 바꿔 세 번 찍는다. 검정과 흰색이 갈리는 곳이 outline이 실제로 칠해지는
// 자리이고, 투명 화면의 같은 자리가 그 뒤 배경이다. 배경이 outline 색과 비슷한 곳도 빠지지 않는다.
// 계산 스타일이 맞아도 다른 요소에 덮이거나 잘리면 사용자에게는 보이지 않으므로 여기서 0이 된다.
async function paintedRing(page) {
  const shotWith = async (color) => {
    const tag = await page.addStyleTag({ content: `:focus-visible { outline-color: ${color} !important; }` });
    const png = (await page.screenshot({ scale: 'css', animations: 'disabled' })).toString('base64');
    await tag.evaluate((node) => node.remove());
    return png;
  };
  const sources = [await shotWith('transparent'), await shotWith('#000'), await shotWith('#fff')];
  return page.evaluate(async (pngs) => {
    const [bare, black, white] = await Promise.all(pngs.map(async (png) => {
      const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
      const context = new OffscreenCanvas(image.width, image.height).getContext('2d');
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, image.width, image.height);
    }));
    const ring = { count: 0, left: Infinity, top: Infinity, right: -1, bottom: -1 };
    const behind = new Set();
    for (let i = 0; i < bare.data.length; i += 4) {
      // 스타일을 바꿔 다시 그리면 배경 이미지의 먼 픽셀이 1~2단계 달라진다. 그런 잡음은 outline으로 세지 않는다.
      const delta = Math.max(...[0, 1, 2].map((c) => Math.abs(black.data[i + c] - white.data[i + c])));
      if (delta <= 16) continue;
      const x = (i / 4) % bare.width;
      const y = Math.floor(i / 4 / bare.width);
      ring.count += 1;
      ring.left = Math.min(ring.left, x);
      ring.top = Math.min(ring.top, y);
      ring.right = Math.max(ring.right, x);
      ring.bottom = Math.max(ring.bottom, y);
      behind.add((bare.data[i] << 16) | (bare.data[i + 1] << 8) | bare.data[i + 2]);
    }
    return { ...ring, behind: [...behind] };
  }, sources);
}

test('(a) 키보드 순서의 모든 링크에 2px 이상의 실선 포커스가 배경 대비 3:1 이상으로 보인다', async ({ page }) => {
  await page.goto('/');
  const backgrounds = await surfaces(page);
  const { width, height } = page.viewportSize();

  for (const expected of TAB_ORDER) {
    await page.keyboard.press('Tab');
    const link = await focused(page);
    expect(link.href, 'Tab 순서').toBe(expected);
    expect.soft(link.focusVisible, `${link.name} :focus-visible`).toBe(true);
    expect.soft(link.style, `${link.name} outline-style`).toBe('solid');
    expect.soft(link.width, `${link.name} outline-width`).toBeGreaterThanOrEqual(2);

    const { rgb: color, alpha } = rgba(link.color);
    // 대비는 색값으로 계산하므로 반투명 outline이면 실제보다 높게 나온다.
    expect.soft(alpha, `${link.name} outline 불투명`).toBe(1);
    const report = [`${link.style} ${link.width}px ${link.color}`];
    for (const [surface, background] of Object.entries(backgrounds)) {
      const ratio = contrast(color, background);
      report.push(`${surface} ${ratio.toFixed(2)}`);
      expect.soft(ratio, `${link.name} outline / ${surface} 대비`).toBeGreaterThanOrEqual(3);
    }

    // 브라우저 기본 표시(auto)는 색이 계산값과 다르므로, 명시 실선일 때만 실제 픽셀을 잰다.
    if (link.style === 'solid') {
      const ring = await paintedRing(page);
      expect.soft(ring.count, `${link.name} 칠해진 outline 픽셀`).toBeGreaterThan(0);
      expect.soft(
        ring.left <= link.box.left + 8 && ring.top <= link.box.top + 8 &&
          ring.right >= link.box.right - 8 && ring.bottom >= link.box.bottom - 8,
        `${link.name} outline이 링크 둘레를 감쌈`,
      ).toBe(true);
      const lowest = Math.min(...ring.behind.map((n) => contrast(color, [n >> 16, (n >> 8) & 255, n & 255])));
      report.push(`칠해진 ${ring.count}px 뒤 최저 ${lowest.toFixed(2)}`);
      expect.soft(lowest, `${link.name} outline / 실제 인접 배경 대비`).toBeGreaterThanOrEqual(3);
    }
    console.log(`(a) ${width}x${height} ${link.name}: ${report.join(' | ')}`);
  }
});

test('(b) 모션 감소 설정에서는 애니메이션·전환·영상이 없다', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);

  const { checked, moving } = await page.evaluate(() => {
    const found = [];
    let count = 0;
    for (const element of document.querySelectorAll('*')) {
      for (const pseudo of [null, '::before', '::after']) {
        const style = getComputedStyle(element, pseudo);
        count += 1;
        const animated = style.animationName.split(',').some((name) => name.trim() !== 'none');
        const seconds = style.transitionDuration.split(',').reduce((sum, value) => sum + parseFloat(value), 0);
        if (animated || seconds !== 0) {
          const name = `${element.tagName.toLowerCase()}.${element.getAttribute('class') ?? ''}${pseudo ?? ''}`;
          found.push(`${name} animation=${style.animationName} transition=${style.transitionDuration}`);
        }
      }
    }
    return { checked: count, moving: found };
  });
  const media = await page.locator('video, canvas').count();
  console.log(`(b) 계산 스타일 ${checked}개 중 움직임 ${moving.length}, video·canvas ${media}`);
  expect(moving).toEqual([]);
  expect(media).toBe(0);
});

test('(c) 360×740과 1280×720 루트 글자 200%에서 가로 스크롤이 없다', async ({ page }) => {
  for (const { width, height, root, font } of [
    { width: 360, height: 740, root: '', font: '16px' },
    { width: 1280, height: 720, root: '200%', font: '32px' },
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    if (root) await page.evaluate((size) => { document.documentElement.style.fontSize = size; }, root);
    expect(await page.evaluate(() => getComputedStyle(document.body).fontSize), '본문 글자 크기').toBe(font);
    const { scroll, client } = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    }));
    console.log(`(c) ${width}x${height} 본문 ${font}: scrollWidth ${scroll} / clientWidth ${client}`);
    expect.soft(scroll - client, `${width}x${height} 본문 ${font} 가로 넘침`).toBe(0);
  }
});

test('(d) 정상 로딩은 콘솔 오류·4xx·외부 요청이 없고 자산 경로가 상대 경로다', async ({ page, baseURL }) => {
  const errors = [];
  const requests = [];
  const failed = [];
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => requests.push(request.url()));
  page.on('requestfailed', (request) => failed.push(`${request.failure()?.errorText} ${request.url()}`));
  page.on('response', (response) => response.status() >= 400 && failed.push(`${response.status()} ${response.url()}`));
  const background = page.waitForResponse(/hero-optics\.svg$/);
  await page.goto('/');
  await (await background).finished();

  const html = await (await page.request.get('/')).text();
  const css = await (await page.request.get(new URL(stylesheetHref(html), `${baseURL}/`).href)).text();
  const assets = [
    ...[...html.matchAll(/<(?:link|img|script|source|video|audio|iframe)\b[^>]*?\b(?:href|src)="([^"]*)"/g)].map((m) => m[1]),
    ...[...css.matchAll(/url\(\s*["']?([^"')]+)/g)].map((m) => m[1]),
  ];
  expect(assets, '원문의 내부 자산').toEqual(expect.arrayContaining(['./brand.png', './assets/hero-optics.svg']));
  expect.soft(assets, '지문 이름 stylesheet').toContain(`./${fingerprinted(css)}`);

  const { origin } = new URL(baseURL);
  for (const asset of new Set(assets)) {
    expect.soft(asset, '상대 경로').toMatch(/^(?![a-z][a-z0-9+.-]*:|\/)/i);
    const url = new URL(asset, `${baseURL}/`);
    if (url.origin === origin) expect.soft((await page.request.get(url.href)).status(), asset).toBeLessThan(400);
  }

  const paths = requests.map((url) => url.replace(origin, '')).join(' ');
  console.log(`(d) 요청 ${requests.length}: ${paths} | 콘솔 오류 ${errors.length} | 4xx·실패 ${failed.length}`);
  expect.soft(requests.filter((url) => new URL(url).origin !== origin), '페이지 출처 밖 요청').toEqual([]);
  expect.soft(failed, '4xx·실패 요청').toEqual([]);
  expect(errors, '콘솔 오류').toEqual([]);
});

test('(e) 캐시 없는 첫 탐색의 본문 합은 500 KB 이하, Hero 배경은 150 KB 이하다', async ({ browser, baseURL }, testInfo) => {
  const context = await browser.newContext({ baseURL, viewport: testInfo.project.use.viewport });
  const page = await context.newPage();
  const bodies = [];
  page.on('response', (response) =>
    bodies.push(response.body().then((body) => [new URL(response.url()).pathname, body.length])));
  const background = page.waitForResponse(/hero-optics\.svg$/);
  await page.goto('/');
  await (await background).finished();

  const sizes = new Map(await Promise.all(bodies));
  const href = stylesheetHref(await (await context.request.get('/')).text());
  const stylesheet = new URL(href, `${baseURL}/`).pathname;
  expect([...sizes.keys()]).toEqual(expect.arrayContaining(['/', stylesheet, '/assets/hero-optics.svg']));
  const css = await (await context.request.get(stylesheet)).text();
  expect.soft(stylesheet, '첫 탐색에서 받은 stylesheet 이름').toBe(`/${fingerprinted(css)}`);
  // 헤드리스는 favicon을 요청하지 않으므로 실제 브라우저 몫을 더해 넉넉하게 센다.
  if (!sizes.has('/brand.png')) sizes.set('/brand.png', (await (await context.request.get('/brand.png')).body()).length);
  const total = [...sizes.values()].reduce((sum, bytes) => sum + bytes, 0);
  console.log(`(e) ${[...sizes].map(([path, bytes]) => `${path}=${bytes}`).join(' | ')} | 합 ${total} bytes`);
  expect.soft(sizes.get('/assets/hero-optics.svg'), 'Hero 배경 bytes').toBeLessThanOrEqual(150_000);
  expect.soft(total, '첫 탐색 본문 합 bytes').toBeLessThanOrEqual(500_000);
  await context.close();
});

test('(f) 건너뛰기로 옮겨 간 본문 시작(#main)에 2px 이상의 실선 포커스가 가려지지 않고 배경 대비 3:1 이상으로 보인다', async ({ page }) => {
  await page.goto('/');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#main$/);
  await expect(page.locator('#main')).toBeFocused();
  expect(await page.evaluate(() => scrollY)).toBe(0);

  const target = await focused(page);
  expect(target.focusVisible).toBe(true);
  expect(target.style).toBe('solid');
  expect(target.width).toBeGreaterThanOrEqual(2);
  const { rgb: color, alpha } = rgba(target.color);
  expect(alpha, 'outline 불투명').toBe(1);

  // 계산 스타일이 맞아도 main 안의 요소가 outline을 덮으면 보이지 않는다. main은 화면 아래로 이어지므로
  // 위·왼쪽·오른쪽 세 변의 면적을 기대한다. 한 변만 덮여도 90%에 못 미친다.
  const { width, height } = page.viewportSize();
  const expected = target.width * (width + 2 * height);
  const ring = await paintedRing(page);
  const lowest = Math.min(...ring.behind.map((n) => contrast(color, [n >> 16, (n >> 8) & 255, n & 255])));
  console.log(`(f) ${width}x${height} #main: ${target.style} ${target.width}px ${target.color} | 칠해진 ${ring.count}/${expected}px | 뒤 최저 ${ring.count ? lowest.toFixed(2) : '-'}`);
  expect(ring.count, '#main에 실제로 칠해진 outline 픽셀').toBeGreaterThanOrEqual(0.9 * expected);
  expect(lowest, '#main outline / 실제 인접 배경 대비').toBeGreaterThanOrEqual(3);
});

// GitHub Pages는 max-age=600을 준다. CSS 이름이 그대로면 새 HTML에 캐시의 옛 CSS가 붙고, 공개 기준 문서와
// 같은 경로를 쓰면 구 문서가 V1 CSS를 받는다(C-F06). CSS를 바꾸고 파일 이름을 고치지 않으면 여기서 실패한다.
test('(g) 스타일시트 파일 이름이 CSS 내용의 지문을 담아, 내용이 바뀌면 주소도 바뀐다', async ({ page, baseURL }) => {
  const received = [];
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (url.pathname.endsWith('.css')) received.push(`${response.status()} ${url.pathname}${url.search}`);
  });
  await page.goto('/');

  const stylesheet = page.locator('link[rel="stylesheet"]');
  await expect(stylesheet).toHaveCount(1);
  const href = await stylesheet.getAttribute('href');
  const name = fingerprinted(await (await page.request.get(new URL(href, `${baseURL}/`).href)).text());
  expect.soft(href, '쿼리 없는 지문 이름').toBe(`./${name}`);

  const html = await (await page.request.get('/')).text();
  expect.soft([...html.matchAll(/site\.[^"'\s>]*/g)].map((m) => m[0]), '원문의 CSS 참조').toEqual([name]);
  expect.soft(received, '브라우저가 받은 스타일시트').toEqual([`200 /${name}`]);
});
