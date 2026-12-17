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

// 스크립트·위험 태그·CSS 탈출·외부 리소스 시도 모음 (디자인 설명에 덧붙인다)
const ATTACK = `
<script>window.__pwn = 'script'</script>
<img src="http://lwtest.local/none.png" onerror="window.__pwn = 'onerror'">
<a id="js-link" href="javascript:window.__pwn='href'">링크</a>
<iframe src="https://evil.example/frame"></iframe>
<form action="https://evil.example/post"><input name="x"><button>보내기</button></form>
<svg><script>window.__pwn = 'svg'</script><foreignObject><p>x</p></foreignObject>
  <image href="https://evil.example/svg-image.png" width="10" height="10"></image><use href="https://evil.example/use.svg#a"></use></svg>
<div id="inline-url" style="background:url(https://evil.example/inline.png); color: rgb(9, 9, 9)">인라인</div>
<div id="inline-imageset" style="background-image: image-set('https://evil.example/set.png' 1x)">세트</div>
<img id="data-img" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E">
<img id="srcset-img" src="https://images.allowed.test/ok.png" srcset="https://evil.example/srcset.png 2x">
<video poster="https://evil.example/poster.png"><source src="https://evil.example/v.mp4"></video>
<div id="fixed-overlay" style="position: fixed; inset: 0; z-index: 99999; background: rgba(255, 0, 0, 0.5)">고정 덮개</div>
<style>
  body { display: none !important; }
  header, .lw-detail-evil { outline: 5px solid red; }
  .lw-detail, body { visibility: hidden; }
  .lw-detail ~ * { outline: 7px solid red; }
  .lw-detail { & ~ * { display: none; } }
  :host { position: fixed !important; inset: 0; z-index: 99999; }
  @import url(https://evil.example/import.css);
  @font-face { font-family: x; src: url(https://evil.example/font.woff2); }
  .lw-detail .tracked { background: url(https://evil.example/track.png); }
  .lw-detail .tracked2 { background-image: image-set("https://evil.example/track2.png" 1x); }
  .lw-detail .ok-rule { color: rgb(1, 2, 3); }
  .lw-detail .fixed-ad { position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; z-index: 99999; }
  @media (min-width: 1px) { body { background: red; } .lw-detail .ok-media { color: rgb(4, 5, 6); } }
</style>
<div class="lw-detail"><p class="ok-rule ok-media tracked tracked2">범위 안 규칙</p><div class="fixed-ad">광고</div></div>`;

// 페이지에서 실행: 설명 상자(그림자 트리)와 고정 요소가 상자 밖으로 나갔는지
function inspectHost() {
  const host = document.querySelector('.detail-host');
  const root = host && host.shadowRoot;
  const q = (sel) => (root ? root.querySelector(sel) : null);
  const qa = (sel) => (root ? [...root.querySelectorAll(sel)] : []);
  const hr = host ? host.getBoundingClientRect() : null;
  // 고정 요소가 상자 기준으로 놓였는지(왼쪽 위가 상자 안). 상자보다 큰 부분은 contain: paint로 잘린다.
  const anchored = (el) => {
    if (!el || !hr) return null;
    const r = el.getBoundingClientRect();
    return r.top >= hr.top - 1 && r.left >= hr.left - 1 && r.top <= hr.bottom && r.left <= hr.right;
  };
  const inside = (el) => {
    if (!el || !hr) return null;
    const r = el.getBoundingClientRect();
    return r.top >= hr.top - 1 && r.left >= hr.left - 1 && r.bottom <= hr.bottom + 1 && r.right <= hr.right + 1;
  };
  window.scrollTo(0, 0);
  const topHit = document.elementFromPoint(20, 20);
  const header = document.querySelector('header');
  return {
    kind: host && host.dataset.detailKind, shadow: !!root, lightChildren: host ? host.childElementCount : -1,
    hostPosition: host ? getComputedStyle(host).position : null,
    topHitIsHost: topHit === host,
    outsideOutlined: [...document.querySelectorAll('body *')].filter((e) => getComputedStyle(e).outlineWidth === '7px').length,
    headerOutline: header ? getComputedStyle(header).outlineStyle : null,
    hostContain: host ? getComputedStyle(host).contain : null,
    fixedOverlayInside: inside(q('#fixed-overlay')), fixedAdAnchored: anchored(q('.fixed-ad')),
    css: qa('style:not([data-base])').map((st) => st.textContent).join('\n'),
  };
}
const PRODUCT = (description) => ({
  id: 'p-1', name: '세미 마이크로 큐벳 1.5mL (PS) · 100개입', slug: 'test-product', price: 23100, effectivePrice: 23100,
  stockQuantity: 10, minOrderQty: 1, maxOrderQty: null, isActive: true, isDisplayed: true, isOnSale: true,
  unit: 'box', sku: 'SRC-004', specifications: 'PS, 1.5mL', images: [], description,
});

async function run(browser, { width, description, mobile }) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, isMobile: mobile, hasTouch: mobile });
  const external = [];
  const allowed = [];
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
    if (url.startsWith('https://images.allowed.test/')) {
      allowed.push(url);
      return route.fulfill({ path: path.join(imageDir, fs.readdirSync(imageDir).find((f) => f.endsWith('.jpg'))) });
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
    const host = document.querySelector('.detail-host');
    const imgs = [...document.images, ...(host && host.shadowRoot ? host.shadowRoot.querySelectorAll('img') : [])];
    for (const i of imgs) i.loading = 'eager';
    await Promise.all(imgs.map((i) => i.decode().catch(() => {})));
  });
  return { ctx, page, external, allowed, errors };
}

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  const results = [];
  try {
    // 1. 디자인 상세 + 공격 문자열
    for (const [width, mobile] of [[1280, false], [390, true], [360, true]]) {
      const { ctx, page, external, allowed, errors } = await run(browser, { width, mobile, description: designedDescription() + ATTACK });
      const h = await page.evaluate(inspectHost);
      const r = await page.evaluate(() => {
        const root = document.querySelector('.detail-host').shadowRoot;
        const art = root.querySelector('article.lw-detail');
        const ok = root.querySelector('.ok-rule');
        const attr = (sel, a) => { const el = root.querySelector(sel); return el ? el.getAttribute(a) : 'missing'; };
        return {
          artWidth: art ? Math.round(art.getBoundingClientRect().width) : 0,
          pwn: window.__pwn || null,
          dangerous: root.querySelectorAll('script, iframe, form, input, button, foreignObject, video, source, image, use').length,
          onAttrs: [...root.querySelectorAll('*')].filter((e) => [...e.attributes].some((a) => /^on/i.test(a.name))).length,
          jsHref: attr('#js-link', 'href'), inlineStyle: attr('#inline-url', 'style'), inlineSet: attr('#inline-imageset', 'style'),
          dataSrc: attr('#data-img', 'src'), srcset: attr('#srcset-img', 'srcset'), allowedSrc: attr('#srcset-img', 'src'),
          okColor: ok ? getComputedStyle(ok).color : null, okBg: ok ? getComputedStyle(ok).backgroundImage : null,
          bodyVisible: getComputedStyle(document.body).display !== 'none' && getComputedStyle(document.body).visibility !== 'hidden',
          bodyBg: getComputedStyle(document.body).backgroundColor,
          heroTitle: art ? (art.querySelector('h2') || {}).textContent : null,
          specRows: art ? art.querySelectorAll('table.spec tr').length : 0,
          scrollW: document.documentElement.scrollWidth, W: document.documentElement.clientWidth,
          brokenImgs: art ? [...art.querySelectorAll('img')].filter((i) => !i.naturalWidth).length : -1,
        };
      });
      await page.screenshot({ path: path.join(process.env.LW_SHOTS || '.', `detail-${width}.png`), fullPage: true });
      const { css, ...hs } = h;
      results.push({ width, ...hs, ...r, external, allowed, errors });
      assert.ok(h.shadow && h.kind === 'designed' && h.lightChildren === 0, 'designed content in shadow root only');
      assert.ok(r.artWidth <= 860 && r.artWidth > 0, 'article width');
      assert.strictEqual(r.pwn, null, 'no script ran');
      assert.strictEqual(r.dangerous, 0, 'no dangerous / resource elements');
      assert.strictEqual(r.onAttrs, 0, 'no on* attributes');
      assert.strictEqual(r.jsHref, null, 'javascript: href removed');
      assert.strictEqual(r.inlineStyle, null, 'inline url() style removed');
      assert.strictEqual(r.inlineSet, null, 'inline image-set() style removed');
      assert.strictEqual(r.dataSrc, null, 'data: image src removed');
      assert.strictEqual(r.srcset, null, 'srcset removed');
      assert.strictEqual(r.allowedSrc, 'https://images.allowed.test/ok.png', 'allowed http(s) image kept');
      const badCss = css.match(/(^|[\s,}])(body|header)\s*[{,]|evil\.example|@import|@font-face|lw-detail-evil|:host|&|!important/);
      assert.strictEqual(badCss, null, 'only safe scoped css kept: ' + (badCss && css.slice(Math.max(0, badCss.index - 80), badCss.index + 80)));
      assert.strictEqual(r.okColor, 'rgb(4, 5, 6)', 'scoped rules (incl. @media) kept');
      assert.strictEqual(r.okBg, 'none', 'css resource rules removed');
      assert.ok(r.bodyVisible, 'page not hidden');
      assert.notStrictEqual(r.bodyBg, 'rgb(255, 0, 0)', 'body background untouched');
      // .lw-detail ~ * 같은 형제 선택자는 남지만 그림자 트리 밖(헤더 등)에는 닿지 않는다
      assert.notStrictEqual(h.headerOutline, 'solid', 'header untouched');
      assert.ok(h.outsideOutlined === 0, 'sibling selector does not reach page elements');
      assert.notStrictEqual(h.hostPosition, 'fixed', ':host rule removed');
      assert.strictEqual(h.topHitIsHost, false, 'fixed overlay does not cover page top');
      assert.strictEqual(h.fixedOverlayInside, true, 'inline fixed element stays inside box');
      assert.strictEqual(h.fixedAdAnchored, true, 'css fixed element positioned from the box');
      assert.ok(/paint/.test(h.hostContain), 'box clips paint (contain: paint)');
      assert.ok(r.heroTitle && r.heroTitle.includes('세미 마이크로 큐벳'), 'real text rendered');
      assert.strictEqual(r.specRows, 8, 'spec table');
      assert.ok(r.scrollW <= r.W, 'no horizontal overflow');
      assert.strictEqual(r.brokenImgs, 0, 'images load');
      assert.deepStrictEqual(external.filter((u) => u.includes('evil.example')), [], 'no requests to evil');
      assert.ok(allowed.length >= 1, 'allowed image host requested (image policy separate from css)');
      await ctx.close();
    }
    // 2. 기존 편집기 HTML: 정렬·문단·링크·목록 유지 + 고정 요소·스타일 탈출 시도
    for (const [width, mobile] of [[1280, false], [390, true]]) {
      const desc = '<p>일반 <strong>설명</strong></p><img src="http://lwtest.local/images/SRC-004-01-pair-front-side.jpg" data-align="center">'
        + '<p style="text-align: center">가운데</p><ul><li>하나</li><li>둘</li></ul><ol><li>첫째</li></ol>'
        + '<p><a id="plain-link" href="https://example.com/doc" target="_blank">문서 링크</a></p>'
        + '<div id="fixed-overlay" style="position: fixed; inset: 0; z-index: 99999; background: rgba(255,0,0,.5)">덮개</div>'
        + '<style>body { display: none } header { outline: 5px solid red }</style>';
      const { ctx, page, errors } = await run(browser, { width, mobile, description: desc });
      const h = await page.evaluate(inspectHost);
      const r = await page.evaluate(() => {
        const host = document.querySelector('.detail-host');
        const root = host.shadowRoot;
        const box = root.querySelector('.rich-content');
        const img = box && box.querySelector('img');
        const p = box && box.querySelectorAll('p')[1];
        const ul = box && box.querySelector('ul');
        const ol = box && box.querySelector('ol');
        const a = root.getElementById('plain-link');
        const hr = host.getBoundingClientRect();
        return { hasRich: !!box, align: img && img.getAttribute('data-align'),
          centered: img ? Math.abs((img.getBoundingClientRect().left + img.getBoundingClientRect().right) / 2 - (box.getBoundingClientRect().left + box.getBoundingClientRect().right) / 2) < 4 : false,
          textAlign: p && getComputedStyle(p).textAlign, ulStyle: ul && getComputedStyle(ul).listStyleType, olStyle: ol && getComputedStyle(ol).listStyleType,
          liCount: box ? box.querySelectorAll('li').length : 0,
          linkHref: a && a.getAttribute('href'), linkRel: a && a.getAttribute('rel'), linkColor: a && getComputedStyle(a).color,
          hostBorder: getComputedStyle(host).borderTopWidth, hostWidth: Math.round(hr.width),
          bodyVisible: getComputedStyle(document.body).display !== 'none' };
      });
      const hs = { ...h }; delete hs.css;
      results.push({ case: 'editor-html', width, ...hs, ...r, errors });
      assert.ok(h.shadow && h.kind === 'plain' && h.lightChildren === 0, 'plain content in shadow root');
      assert.ok(r.hasRich, 'rich-content styles applied');
      assert.strictEqual(r.align, 'center');
      assert.ok(r.centered, 'image centered');
      assert.strictEqual(r.textAlign, 'center');
      assert.strictEqual(r.ulStyle, 'disc');
      assert.strictEqual(r.olStyle, 'decimal');
      assert.strictEqual(r.liCount, 3);
      assert.strictEqual(r.linkHref, 'https://example.com/doc');
      assert.strictEqual(r.linkRel, 'noopener noreferrer');
      assert.strictEqual(r.linkColor, 'rgb(44, 148, 210)', 'link color kept');
      assert.strictEqual(r.hostBorder, '1px', 'outer box border kept');
      assert.ok(r.bodyVisible, 'page not hidden');
      assert.notStrictEqual(h.headerOutline, 'solid', 'header untouched');
      assert.strictEqual(h.topHitIsHost, false, 'plain fixed overlay does not cover page top');
      assert.strictEqual(h.fixedOverlayInside, true, 'plain fixed element stays inside box');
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
