// LW-20261217-016 상품 상세 HTML 표시 검증 (로컬 전용)
// 실행: 빌드 후 `next start -p 3917 -H 127.0.0.1`을 띄우고
//   node tests/detail-html-render.e2e.cjs <상세 HTML 파일> <이미지 폴더>
// Playwright는 이 저장소 의존성이 아니다. LW_PLAYWRIGHT(기본: 다른 체크아웃의 설치본)와 LW_CHROME 경로를 쓴다.
// 백엔드 API(브라우저는 같은 주소의 /api로 부른다)는 실제로 부르지 않고 가짜 응답으로 가로챈다. 외부 요청은 모두 막고 기록한다.
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const { chromium } = require(process.env.LW_PLAYWRIGHT || 'C:/labwise_shop/labwise-frontend/node_modules/playwright');
const CHROME = process.env.LW_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = process.env.LW_BASE || 'http://127.0.0.1:3917';
const [htmlFile, imageDir] = process.argv.slice(2);

function designedDescription() {
  const raw = fs.readFileSync(htmlFile, 'utf8');
  const styles = [...raw.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => `<style>${m[1]}</style>`).join('\n');
  const body = raw.slice(raw.indexOf('<body>') + 6, raw.indexOf('</body>'));
  return (styles + body).replace(/src="images\//g, 'src="http://lwtest.local/images/');
}

const ATTACK = `
<script>window.__pwn = 'script'</script>
<img src="http://lwtest.local/none.png" onerror="window.__pwn = 'onerror'">
<a id="js-link" href="javascript:window.__pwn='href'">링크</a>
<iframe src="https://evil.example/frame"></iframe>
<form action="https://evil.example/post"><input name="x"><button>보내기</button></form>
<svg><script>window.__pwn = 'svg'</script><foreignObject><p>x</p></foreignObject></svg>
<div id="inline-url" style="background:url(https://evil.example/inline.png); color: rgb(9, 9, 9)">인라인</div>
<style>
  body { display: none !important; }
  header, .lw-detail-evil { outline: 5px solid red; }
  .lw-detail, body { visibility: hidden; }
  @import url(https://evil.example/import.css);
  @font-face { font-family: x; src: url(https://evil.example/font.woff2); }
  .lw-detail .tracked { background: url(https://evil.example/track.png); }
  .lw-detail .ok-rule { color: rgb(1, 2, 3); }
  @media (min-width: 1px) { body { background: red; } .lw-detail .ok-media { color: rgb(4, 5, 6); } }
</style>
<div class="lw-detail"><p class="ok-rule ok-media">범위 안 규칙</p></div>`;

const PRODUCT = (description) => ({
  id: 'p-1', name: '세미 마이크로 큐벳 1.5mL (PS) · 100개입', slug: 'test-product', price: 23100, effectivePrice: 23100,
  stockQuantity: 10, minOrderQty: 1, maxOrderQty: null, isActive: true, isDisplayed: true, isOnSale: true,
  unit: 'box', sku: 'SRC-004', specifications: 'PS, 1.5mL', images: [], description,
});

async function run(browser, { width, description, mobile }) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, isMobile: mobile, hasTouch: mobile });
  const external = [];
  await ctx.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith(`${BASE}/api/products/test-product`)) {
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify(PRODUCT(description)) });
    }
    if (url.startsWith(`${BASE}/api/`)) return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
    if (url.startsWith(BASE)) return route.continue();
    if (url.startsWith('http://lwtest.local/images/')) {
      const file = path.join(imageDir, decodeURIComponent(url.split('/images/')[1]));
      if (fs.existsSync(file)) return route.fulfill({ path: file });
      return route.fulfill({ status: 404, body: '' });
    }
    external.push(url);
    return route.abort();
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${BASE}/products/test-product`, { waitUntil: 'networkidle' });
  await page.waitForSelector('text=상품 설명', { timeout: 15000 });
  await page.evaluate(async () => {
    for (const i of document.images) i.loading = 'eager';
    await Promise.all([...document.images].map((i) => i.decode().catch(() => {})));
  });
  return { ctx, page, external, errors };
}

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  const results = [];
  try {
    // 1. 디자인 상세 + 공격 문자열
    for (const [width, mobile] of [[1280, false], [390, true], [360, true]]) {
      const { ctx, page, external, errors } = await run(browser, { width, mobile, description: designedDescription() + ATTACK });
      const r = await page.evaluate(() => {
        const box = document.querySelector('.detail-html');
        const art = box && box.querySelector('article.lw-detail');
        const css = [...(box ? box.querySelectorAll('style') : [])].map((s) => s.textContent).join('\n');
        const ok = document.querySelector('.detail-html .ok-rule');
        return {
          hasBox: !!box, hasArticle: !!art, artWidth: art ? Math.round(art.getBoundingClientRect().width) : 0,
          pwn: window.__pwn || null,
          dangerous: box ? box.querySelectorAll('script, iframe, form, input, button, foreignObject').length : -1,
          onAttrs: box ? [...box.querySelectorAll('*')].filter((e) => [...e.attributes].some((a) => /^on/i.test(a.name))).length : -1,
          jsHref: (document.getElementById('js-link') || {}).getAttribute ? document.getElementById('js-link').getAttribute('href') : 'missing',
          inlineStyle: (document.getElementById('inline-url') || { getAttribute: () => 'missing' }).getAttribute('style'),
          cssHasBody: /(^|[\s,}])body\b/.test(css), cssHasEvil: /evil\.example|@import|@font-face|lw-detail-evil|header/.test(css),
          okColor: ok ? getComputedStyle(ok).color : null,
          bodyVisible: getComputedStyle(document.body).display !== 'none' && getComputedStyle(document.body).visibility !== 'hidden',
          bodyBg: getComputedStyle(document.body).backgroundColor,
          heroTitle: art ? (art.querySelector('h2') || {}).textContent : null,
          specRows: art ? art.querySelectorAll('table.spec tr').length : 0,
          scrollW: document.documentElement.scrollWidth, W: document.documentElement.clientWidth,
          brokenImgs: art ? [...art.querySelectorAll('img')].filter((i) => !i.naturalWidth).length : -1,
        };
      });
      await page.screenshot({ path: path.join(process.env.LW_SHOTS || '.', `detail-${width}.png`), fullPage: true });
      results.push({ width, ...r, external, errors });
      assert.ok(r.hasBox && r.hasArticle, 'designed box/article');
      assert.ok(r.artWidth <= 860 && r.artWidth > 0, 'article width');
      assert.strictEqual(r.pwn, null, 'no script ran');
      assert.strictEqual(r.dangerous, 0, 'no dangerous elements');
      assert.strictEqual(r.onAttrs, 0, 'no on* attributes');
      assert.ok(r.jsHref === null, 'javascript: href removed');
      assert.ok(r.inlineStyle === null, 'unsafe inline style removed');
      assert.ok(!r.cssHasBody && !r.cssHasEvil, 'only scoped css kept');
      assert.strictEqual(r.okColor, 'rgb(4, 5, 6)', 'scoped rules (incl. @media) kept');
      assert.ok(r.bodyVisible, 'page not hidden');
      assert.notStrictEqual(r.bodyBg, 'rgb(255, 0, 0)', 'body background untouched');
      assert.ok(r.heroTitle && r.heroTitle.includes('세미 마이크로 큐벳'), 'real text rendered');
      assert.strictEqual(r.specRows, 8, 'spec table');
      assert.ok(r.scrollW <= r.W, 'no horizontal overflow');
      assert.strictEqual(r.brokenImgs, 0, 'images load');
      assert.deepStrictEqual(external.filter((u) => u.includes('evil.example')), [], 'no requests to evil');
      await ctx.close();
    }
    // 2. 기존 편집기 HTML
    {
      const desc = '<p>일반 <strong>설명</strong></p><img src="http://lwtest.local/images/SRC-004-01-pair-front-side.jpg" data-align="center"><p style="text-align: center">가운데</p>';
      const { ctx, page, errors } = await run(browser, { width: 1280, mobile: false, description: desc });
      const r = await page.evaluate(() => {
        const box = document.querySelector('.rich-content');
        const img = box && box.querySelector('img');
        const p = box && box.querySelectorAll('p')[1];
        return { hasRich: !!box, designedBox: !!document.querySelector('.detail-html'), align: img && img.getAttribute('data-align'),
          centered: img ? Math.abs((img.getBoundingClientRect().left + img.getBoundingClientRect().right) / 2 - (box.getBoundingClientRect().left + box.getBoundingClientRect().right) / 2) < 4 : false,
          textAlign: p && getComputedStyle(p).textAlign };
      });
      results.push({ case: 'editor-html', ...r, errors });
      assert.ok(r.hasRich && !r.designedBox, 'editor html uses rich-content box');
      assert.strictEqual(r.align, 'center');
      assert.ok(r.centered, 'image centered');
      assert.strictEqual(r.textAlign, 'center');
      await ctx.close();
    }
    console.log(JSON.stringify(results, null, 1));
    console.log('PASS');
  } catch (e) {
    console.log(JSON.stringify(results, null, 1));
    console.error('FAIL:', e.message);
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
