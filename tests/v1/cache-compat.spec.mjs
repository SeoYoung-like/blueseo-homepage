import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';

// 캐시 호환 게시 구조(C-F06, FR-013·FR-015). 공개 기준(e045c87) 문서와 V1 문서가 같은 게시 트리에서
// 각자 자기 자산을 받아야 한다. 바이트·지문 비교에는 Git이 게시하는 바이트(LF)가 필요하므로, docs/를
// 그 바이트로 바꿔 GitHub Pages와 같은 하위 경로에 따로 띄운다. 공개 기준 바이트는 Git 객체에서 읽는다.

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DOCS = resolve(ROOT, 'docs');
const BASE_PATH = '/blueseo-homepage/';
const PUBLIC_BASELINE = 'e045c87589e8419e69066fbbae8817148c01094f';

const git = (...args) => execFileSync('git', args, { cwd: ROOT });
const baseline = (path) => git('cat-file', 'blob', `${PUBLIC_BASELINE}:${path}`);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const blobId = (bytes) => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
};
const TEXT = new Set(['.html', '.css', '.svg']);

// 텍스트 파일은 CRLF로 체크아웃돼 있어도 커밋 때의 개행(LF)으로 내보낸다. 이미지는 그대로 둔다.
async function published(file) {
  const bytes = await readFile(file);
  return TEXT.has(extname(file)) ? Buffer.from(bytes.toString('latin1').replaceAll('\r\n', '\n'), 'latin1') : bytes;
}

let server;
let siteURL;

test.beforeAll(async () => {
  server = createServer(async (request, response) => {
    try {
      const { pathname } = new URL(request.url, 'http://127.0.0.1');
      if (!pathname.startsWith(BASE_PATH)) throw new Error('outside base path');
      const file = resolve(DOCS, decodeURIComponent(pathname.slice(BASE_PATH.length)) || 'index.html');
      if (!file.startsWith(DOCS + sep)) throw new Error('outside docs');
      const body = await published(file);
      response.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  siteURL = `http://127.0.0.1:${server.address().port}${BASE_PATH}`;
});

test.afterAll(() => new Promise((done) => server.close(done)));

test('(a) 이미 공개한 site.css·brand.png·.nojekyll은 공개 기준 바이트 그대로 준다', async ({ request }) => {
  for (const name of ['site.css', 'brand.png', '.nojekyll']) {
    const response = await request.get(`${siteURL}${name}`);
    expect(response.status(), name).toBe(200);
    expect.soft(sha256(await response.body()), `docs/${name} SHA-256`).toBe(sha256(baseline(`docs/${name}`)));
  }
});

test('(b) V1 문서는 내용 지문 이름의 stylesheet 하나만 쓰고, 그 CSS의 배경이 하위 경로에서 열린다', async ({ page }) => {
  const requested = [];
  page.on('response', (response) => requested.push(`${response.status()} ${response.url().replace(siteURL, '')}`));
  const background = page.waitForResponse(/hero-optics\.svg$/);
  await page.goto(siteURL);
  expect((await background).url(), '배경 주소').toBe(`${siteURL}assets/hero-optics.svg`);
  expect((await background).status(), '배경 응답').toBe(200);

  const stylesheet = page.locator('link[rel="stylesheet"]');
  await expect(stylesheet).toHaveCount(1);
  const href = await stylesheet.getAttribute('href');
  const url = new URL(href, siteURL);
  const css = await (await page.request.get(url.href)).body();
  const file = url.pathname.slice(BASE_PATH.length);
  // 검사 서버가 내보낸 바이트가 Git이 이 파일에 붙일 blob과 같아야 지문 비교가 게시 결과를 말한다.
  expect(blobId(css), `${file} 게시 blob`).toBe(git('hash-object', `docs/${file}`).toString().trim());

  const name = `site.${sha256(css).slice(0, 12)}.css`;
  expect.soft(href, '쿼리 없는 상대 경로의 지문 이름').toBe(`./${name}`);
  expect.soft(requested.filter((line) => line.includes('.css')), '브라우저가 받은 stylesheet').toEqual([`200 ${name}`]);

  const html = (await (await page.request.get(siteURL)).body()).toString('utf8');
  for (const legacy of ['site.css', 'broadcast-controls.webp']) {
    expect.soft(html, `V1 문서의 ${legacy} 참조`).not.toContain(legacy);
    expect.soft(requested.filter((line) => line.includes(legacy)), `V1 화면의 ${legacy} 요청`).toEqual([]);
  }
});

test('(c) 구 문서 이미지 경로는 원본이 아닌 960×960 WebP를 메타데이터 없이 150 KB 이하로 준다', async ({ page }) => {
  await page.goto(siteURL);
  const address = `${siteURL}broadcast-controls.webp`;
  const response = await page.request.get(address);
  expect(response.status()).toBe(200);
  const bytes = await response.body();
  expect(bytes.toString('latin1', 0, 4) + bytes.toString('latin1', 8, 12), 'WebP 시그니처').toBe('RIFFWEBP');

  const size = await page.evaluate(async (source) => {
    const image = new Image();
    image.src = source;
    await image.decode();
    return [image.naturalWidth, image.naturalHeight];
  }, address);
  const chunks = [];
  for (let at = 12; at + 8 <= bytes.length;) {
    const length = bytes.readUInt32LE(at + 4);
    chunks.push(bytes.toString('latin1', at, at + 4));
    at += 8 + length + (length % 2);
  }
  console.log(`(c) ${size.join('×')} ${bytes.length} bytes chunks=${chunks.join(',')} sha256=${sha256(bytes)}`);

  expect.soft(size, '치수').toEqual([960, 960]);
  expect.soft(bytes.length, '바이트 수').toBeLessThanOrEqual(150_000);
  expect.soft(sha256(bytes), '원본과 다른 파일').not.toBe(sha256(baseline('docs/broadcast-controls.webp')));
  expect.soft(chunks.filter((chunk) => !['VP8 ', 'VP8L', 'VP8X', 'ALPH'].includes(chunk)), '이미지 밖 청크').toEqual([]);
});

test('(d) 캐시에 남은 공개 기준 문서는 이 게시 트리에서도 구 stylesheet와 구 화면 배치를 받는다', async ({ page }) => {
  // 문서 응답만 공개 기준 HTML로 바꾼다. 자산은 지금 게시 트리에서 받는다.
  await page.route(siteURL, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: baseline('docs/index.html') }));
  const failed = [];
  const errors = [];
  page.on('response', (response) => response.status() >= 400 && failed.push(`${response.status()} ${response.url().replace(siteURL, '')}`));
  page.on('requestfailed', (request) => failed.push(`${request.failure()?.errorText} ${request.url().replace(siteURL, '')}`));
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  page.on('pageerror', (error) => errors.push(error.message));
  const stylesheet = page.waitForResponse((response) => new URL(response.url()).pathname === `${BASE_PATH}site.css`);
  await page.goto(siteURL);
  const css = await (await stylesheet).body();

  const shown = await page.evaluate(async () => {
    const image = document.querySelector('img.hero-image');
    await image.decode().catch(() => {});
    const { width, height } = image.getBoundingClientRect();
    return {
      natural: image.naturalWidth,
      box: `${Math.round(width)}×${Math.round(height)}`,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  for (const name of ['site.css', 'broadcast-controls.webp', 'brand.png']) {
    expect.soft((await page.request.get(`${siteURL}${name}`)).status(), `구 문서 자산 ${name}`).toBe(200);
  }
  const { width, height } = page.viewportSize();
  console.log(`(d) ${width}x${height} css=${sha256(css).slice(0, 12)} naturalWidth=${shown.natural} 이미지 ${shown.box} 넘침 ${shown.overflow}px | 4xx·실패 ${failed.join(', ') || 0}`);

  expect.soft(sha256(css), '적용된 stylesheet SHA-256').toBe(sha256(baseline('docs/site.css')));
  expect.soft(shown.natural, '구 Hero 이미지 표시').toBeGreaterThan(0);
  expect.soft(shown.overflow, '문서 가로 넘침').toBe(0);
  expect.soft(failed, '4xx·실패 요청').toEqual([]);
  expect.soft(errors, '콘솔 오류').toEqual([]);
});
