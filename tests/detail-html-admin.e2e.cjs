// LW-20261217-016 관리자 상품 상세 "HTML 직접 입력" 검증 (로컬 전용)
// 실행: `next start -p 3917 -H 127.0.0.1` 뒤 node tests/detail-html-admin.e2e.cjs <상세 HTML 파일> <이미지 폴더>
// 가짜 관리자 로그인 상태(localStorage)와 가짜 API 응답만 쓴다. 실제 서버·계정에 접속하지 않는다.
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const { chromium } = require(process.env.LW_PLAYWRIGHT || 'C:/labwise_shop/labwise-frontend/node_modules/playwright');
const CHROME = process.env.LW_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = process.env.LW_BASE || 'http://127.0.0.1:3917';
const [htmlFile, imageDir] = process.argv.slice(2);

const CATEGORIES = [{ id: 'c1', name: '큐벳', parentId: null, children: [] }];

async function setup(browser, product) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  await ctx.addInitScript(() => {
    localStorage.setItem('admin-token', 'test-token');
    localStorage.setItem('admin-auth', JSON.stringify({ state: { admin: { id: 'a1', name: '테스트', email: 't@example.test', role: 'SUPER_ADMIN' }, token: 'test-token' }, version: 0 }));
  });
  const uploads = [];
  let saved = null;
  await ctx.route('**/*', async (route) => {
    const req = route.request();
    const url = req.url();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.startsWith(`${BASE}/api/admin/uploads/image`)) {
      const n = uploads.length + 1;
      uploads.push(n);
      return json({ url: `https://cdn.lwtest.local/uploads/${n}.jpg` });
    }
    if (url.startsWith(`${BASE}/api/admin/categories`)) return json(CATEGORIES);
    if (url.startsWith(`${BASE}/api/admin/groups`)) return json([]);
    if (product && url.startsWith(`${BASE}/api/admin/products/${product.id}`) && req.method() === 'GET') return json(product);
    if (url.startsWith(`${BASE}/api/admin/products`) && ['PUT', 'PATCH', 'POST'].includes(req.method())) {
      saved = req.postDataJSON();
      return json({ id: 'p-new', ...saved });
    }
    if (url.startsWith(`${BASE}/api/`)) return json({}, 200);
    if (url.startsWith(BASE)) return route.continue();
    return route.abort();
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return { ctx, page, uploads, errors, getSaved: () => saved };
}

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  const out = {};
  try {
    // 1. 새 상품: HTML 파일 불러오기 → 상대 이미지 업로드 → 미리보기
    {
      const { ctx, page, uploads, errors } = await setup(browser, null);
      await page.goto(`${BASE}/admin/products/new`, { waitUntil: 'networkidle' });
      await page.getByRole('button', { name: 'HTML 직접 입력' }).click();
      await page.locator('input[type=file][accept*="text/html"]').setInputFiles(htmlFile);
      const ta = page.getByLabel('상세 설명 HTML');
      await page.waitForFunction(() => document.querySelector('textarea[aria-label="상세 설명 HTML"]').value.includes('lw-detail'));
      const v0 = await ta.inputValue();
      out.normalized = { startsWithStyle: v0.startsWith('<style>'), hasDoctype: /<!doctype/i.test(v0), hasHead: /<head/i.test(v0) };
      const rel = await page.locator('code').allTextContents();
      out.relativeBefore = rel;
      for (const src of rel) {
        const name = src.replace(/^images\//, '');
        await page.locator('li', { hasText: src }).getByRole('button', { name: '업로드' }).click();
        await page.locator('input[type=file][accept="image/*"]').last().setInputFiles(path.join(imageDir, name));
        await page.waitForFunction((s) => !document.querySelector('textarea[aria-label="상세 설명 HTML"]').value.includes(`src="${s}"`), src);
      }
      const v1 = await ta.inputValue();
      out.relativeAfter = (v1.match(/src="images\//g) || []).length;
      out.uploads = uploads.length;
      await page.getByRole('button', { name: '미리보기' }).click();
      out.previewHasArticle = await page.locator('.detail-html article.lw-detail').count();
      out.recognized = await page.getByText('디자인 상세페이지(lw-detail) 인식됨').count();
      out.newErrors = errors;
      assert.ok(out.normalized.startsWithStyle && !out.normalized.hasDoctype && !out.normalized.hasHead, 'document normalized to style + body');
      assert.strictEqual(rel.length, 5, '5 relative images listed');
      assert.strictEqual(out.relativeAfter, 0, 'all relative images replaced');
      assert.strictEqual(uploads.length, 5, 'five uploads');
      assert.strictEqual(out.previewHasArticle, 1, 'preview renders designed block');
      assert.strictEqual(out.recognized, 1);
      // 편집기로 바꾸려 하면 확인 창이 뜨고, 취소하면 HTML 입력이 유지된다
      page.once('dialog', (d) => { out.dialog = d.message(); d.dismiss(); });
      await page.getByRole('button', { name: '편집기', exact: true }).click();
      out.stillHtml = await ta.count();
      assert.ok(out.dialog && out.stillHtml === 1, 'confirm before switching to editor');
      await ctx.close();
    }
    // 2. 기존 상품 수정: lw-detail 설명은 HTML 입력으로 열림
    {
      const product = { id: 'p-1', name: '세미 마이크로 큐벳', slug: 's', categoryId: 'c1', price: 23100, stockQuantity: 0, minOrderQty: 1,
        description: '<style>.lw-detail .x{color:red}</style><article class="lw-detail"><h2>제목</h2></article>', images: [], isActive: false, isDisplayed: false, isOnSale: false };
      const { ctx, page, errors } = await setup(browser, product);
      await page.goto(`${BASE}/admin/products/p-1/edit`, { waitUntil: 'networkidle' });
      await page.waitForSelector('textarea[aria-label="상세 설명 HTML"]', { timeout: 15000 });
      out.editOpensHtml = await page.getByRole('button', { name: 'HTML 직접 입력' }).getAttribute('aria-pressed');
      out.editValueKept = (await page.getByLabel('상세 설명 HTML').inputValue()) === product.description;
      out.editErrors = errors;
      assert.strictEqual(out.editOpensHtml, 'true');
      assert.ok(out.editValueKept, 'designed html untouched');
      await ctx.close();
    }
    // 3. 기존 상품 수정: 일반 편집기 설명은 편집기로 열림
    {
      const product = { id: 'p-2', name: '일반', slug: 'g', categoryId: 'c1', price: 1000, stockQuantity: 0, minOrderQty: 1,
        description: '<p>일반 설명</p>', images: [], isActive: false, isDisplayed: false, isOnSale: false };
      const { ctx, page } = await setup(browser, product);
      await page.goto(`${BASE}/admin/products/p-2/edit`, { waitUntil: 'networkidle' });
      await page.waitForSelector('.ProseMirror', { timeout: 15000 });
      out.plainOpensEditor = await page.getByRole('button', { name: '편집기', exact: true }).getAttribute('aria-pressed');
      assert.strictEqual(out.plainOpensEditor, 'true');
      await ctx.close();
    }
    console.log(JSON.stringify(out, null, 1));
    console.log('PASS');
  } catch (e) {
    console.log(JSON.stringify(out, null, 1));
    console.error('FAIL:', e.message);
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
