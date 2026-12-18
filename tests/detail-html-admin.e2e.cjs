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
  const saves = [];
  let hold = null; // 업로드 응답을 붙잡아 두는 문(지연 시험용)
  await ctx.route('**/*', async (route) => {
    const req = route.request();
    const url = req.url();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.startsWith(`${BASE}/api/admin/uploads/image`)) {
      const n = uploads.length + 1;
      uploads.push(n);
      if (hold) await hold.promise;
      return json({ url: `https://cdn.lwtest.local/uploads/${n}.jpg` });
    }
    if (url.startsWith(`${BASE}/api/admin/categories`)) return json(CATEGORIES);
    if (url.startsWith(`${BASE}/api/admin/groups`)) return json([]);
    if (product && url.startsWith(`${BASE}/api/admin/products/${product.id}`) && req.method() === 'GET') return json(product);
    if (url.startsWith(`${BASE}/api/admin/products`) && ['PUT', 'PATCH', 'POST'].includes(req.method())) {
      saved = req.postDataJSON();
      if (!/\/images$/.test(url)) saves.push({ method: req.method(), url, body: saved });
      return json({ id: 'p-new', ...saved });
    }
    if (url.startsWith(`${BASE}/api/`)) return json({}, 200);
    if (url.startsWith(BASE)) return route.continue();
    return route.abort();
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const holdUploads = () => {
    let release;
    hold = { promise: new Promise((r) => { release = r; }) };
    return () => { hold = null; release(); };
  };
  return { ctx, page, uploads, errors, saves, holdUploads, getSaved: () => saved };
}

const TA = 'textarea[aria-label="상세 설명 HTML"]';
const taValue = (page) => page.locator(TA).inputValue();
// 상대 이미지 하나의 업로드를 시작한다(응답은 hold로 붙잡혀 있을 수 있음)
async function startUpload(page, src, file) {
  // 목록 항목은 주소가 정확히(대소문자 포함) 같은 것만 고른다(images/1.jpg 와 images/1.JPG 구분)
  const exact = new RegExp(`^${src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
  await page.locator('li').filter({ has: page.locator('code', { hasText: exact }) }).getByRole('button', { name: '업로드' }).click();
  await page.locator('input[type=file][accept="image/*"]').last().setInputFiles(file || path.join(imageDir, src.replace(/^images\//, '')));
}
async function waitUploads(uploads, n) {
  for (let i = 0; i < 100 && uploads.length < n; i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(uploads.length >= n, `upload request ${n} arrived`);
}
// 신규 등록 화면의 필수 칸 채우기
async function fillRequired(page) {
  for (const input of await page.locator('form input[required]').all()) {
    const type = await input.getAttribute('type');
    if (!(await input.inputValue())) await input.fill(type === 'number' ? '1000' : `t-${Date.now()}`);
  }
  await page.locator('select:has(option[value="c1"])').first().selectOption('c1');
}
const ALT_DOC = '<style>.lw-detail .alt{color:rgb(7,8,9)}</style>\n<article class="lw-detail"><p class="alt">교체된 문서</p><img src="images/alt.jpg"></article>';
const FIXED = '<div id="fixed-overlay" style="position: fixed; inset: 0; z-index: 99999; background: rgba(255,0,0,.5)">고정 덮개</div>';

(async () => {
  const altFile = path.join(require('os').tmpdir(), `lw016-alt-${process.pid}.html`);
  fs.writeFileSync(altFile, ALT_DOC);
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
    // 4. 업로드 지연 중 편집 → 최신 편집 보존 + 주소 교체 / 문서 교체 → 늦은 응답 무시 / 저장 요청 description 확인 / 미리보기 고정 요소
    {
      const { ctx, page, uploads, errors, saves, holdUploads } = await setup(browser, null);
      await page.goto(`${BASE}/admin/products/new`, { waitUntil: 'networkidle' });
      await page.getByRole('button', { name: 'HTML 직접 입력' }).click();
      await page.locator('input[type=file][accept*="text/html"]').setInputFiles(htmlFile);
      await page.waitForFunction((s) => document.querySelector(s).value.includes('lw-detail'), TA);
      const rel = await page.locator('code').allTextContents();

      // 4-1. 지연 중 입력
      let release = holdUploads();
      await startUpload(page, rel[0]);
      await waitUploads(uploads, 1);
      await page.locator(TA).focus();
      await page.keyboard.press('Control+End');
      await page.keyboard.type('<p>업로드 중 추가한 문단</p>');
      release();
      await page.waitForFunction(([s, src]) => !document.querySelector(s).value.includes(`src="${src}"`), [TA, rel[0]]);
      const v1 = await taValue(page);
      out.editDuringUpload = { keptTyped: v1.includes('<p>업로드 중 추가한 문단</p>'), replaced: v1.includes('https://cdn.lwtest.local/uploads/1.jpg') };
      assert.ok(out.editDuringUpload.keptTyped && out.editDuringUpload.replaced, 'latest edit kept and src replaced');

      // 4-2. 나머지 업로드(정상)
      for (const src of rel.slice(1)) {
        await startUpload(page, src);
        await page.waitForFunction(([s, x]) => !document.querySelector(s).value.includes(`src="${x}"`), [TA, src]);
      }
      // 4-3. 미리보기: 고정 요소가 미리보기 상자 밖(관리자 화면)을 덮지 않는다
      await page.locator(TA).focus();
      await page.keyboard.press('Control+End');
      await page.keyboard.type(FIXED);
      await page.getByRole('button', { name: '미리보기' }).click();
      await page.waitForFunction(() => { const h = document.querySelector('.detail-host'); return h && h.shadowRoot && h.shadowRoot.querySelector('#fixed-overlay'); });
      out.preview = await page.evaluate(() => {
        const host = document.querySelector('.detail-host');
        host.scrollIntoView();
        window.scrollTo(0, 0);
        const hr = host.getBoundingClientRect();
        const o = host.shadowRoot.querySelector('#fixed-overlay').getBoundingClientRect();
        const hit = document.elementFromPoint(20, 20);
        return { kind: host.dataset.detailKind, lightChildren: host.childElementCount, topHitIsHost: hit === host,
          inside: o.top >= hr.top - 1 && o.left >= hr.left - 1 && o.bottom <= hr.bottom + 1 && o.right <= hr.right + 1,
          article: !!host.shadowRoot.querySelector('article.lw-detail') };
      });
      assert.ok(out.preview.kind === 'designed' && out.preview.lightChildren === 0 && out.preview.article, 'preview isolated');
      assert.ok(!out.preview.topHitIsHost && out.preview.inside, 'preview fixed element contained');

      // 4-4. 신규 등록 저장 요청의 description
      const expected = await taValue(page);
      out.raceErrors = [...errors];
      await fillRequired(page);
      await page.getByRole('button', { name: '상품 등록' }).click();
      for (let i = 0; i < 100 && !saves.length; i++) await page.waitForTimeout(50);
      const post = saves.find((x) => x.method === 'POST');
      out.newSave = { method: post && post.method, equal: !!post && post.body.description === expected,
        hasStyle: !!post && post.body.description.startsWith('<style>'), cdn: post ? (post.body.description.match(/cdn\.lwtest\.local\/uploads\//g) || []).length : 0,
        relative: post ? (post.body.description.match(/src="images\//g) || []).length : -1, typed: !!post && post.body.description.includes('업로드 중 추가한 문단') };
      assert.ok(out.newSave.equal && out.newSave.hasStyle && out.newSave.cdn === 5 && out.newSave.relative === 0 && out.newSave.typed, 'POST description is the edited html');
      assert.deepStrictEqual(out.raceErrors, [], 'no page errors before save');
      await ctx.close();
    }
    // 5. 업로드 지연 중 문서 교체 → 늦은 응답이 새 문서를 바꾸지 않는다
    {
      const { ctx, page, uploads, holdUploads } = await setup(browser, null);
      await page.goto(`${BASE}/admin/products/new`, { waitUntil: 'networkidle' });
      await page.getByRole('button', { name: 'HTML 직접 입력' }).click();
      await page.locator('input[type=file][accept*="text/html"]').setInputFiles(htmlFile);
      await page.waitForFunction((s) => document.querySelector(s).value.includes('lw-detail'), TA);
      const rel = await page.locator('code').allTextContents();
      const release = holdUploads();
      await startUpload(page, rel[0]);
      await waitUploads(uploads, 1);
      await page.locator('input[type=file][accept*="text/html"]').setInputFiles(altFile);
      await page.waitForFunction((s) => document.querySelector(s).value.includes('교체된 문서'), TA);
      release();
      await page.getByText('업로드 중 문서가 바뀌어').waitFor({ timeout: 5000 });
      await page.waitForTimeout(300);
      const v = await taValue(page);
      out.replaceDuringUpload = { unchanged: v === ALT_DOC, noCdn: !v.includes('cdn.lwtest.local'), busyCleared: await page.getByRole('button', { name: '업로드' }).first().isEnabled() };
      assert.ok(out.replaceDuringUpload.unchanged && out.replaceDuringUpload.noCdn, 'late response ignored after document replace');
      assert.ok(out.replaceDuringUpload.busyCleared, 'upload button usable again');
      await ctx.close();
    }
    // 6. 업로드 지연 중 입력 방식 전환(편집기) → 늦은 응답이 내용을 바꾸지 않는다
    {
      const { ctx, page, uploads, errors, saves, holdUploads } = await setup(browser, null);
      await page.goto(`${BASE}/admin/products/new`, { waitUntil: 'networkidle' });
      await page.getByRole('button', { name: 'HTML 직접 입력' }).click();
      await page.locator(TA).fill(ALT_DOC);
      const release = holdUploads();
      await startUpload(page, 'images/alt.jpg', path.join(imageDir, fs.readdirSync(imageDir).find((f) => f.endsWith('.jpg'))));
      await waitUploads(uploads, 1);
      page.once('dialog', (d) => d.accept());
      await page.getByRole('button', { name: '편집기', exact: true }).click();
      await page.waitForSelector('.ProseMirror');
      release();
      await page.waitForTimeout(800);
      const errsBeforeSave = [...errors];
      await fillRequired(page);
      await page.getByRole('button', { name: '상품 등록' }).click();
      for (let i = 0; i < 100 && !saves.length; i++) await page.waitForTimeout(50);
      const post = saves.find((x) => x.method === 'POST');
      out.switchDuringUpload = { saved: !!post, noLateUrl: !!post && !post.body.description.includes('cdn.lwtest.local'), errors: errsBeforeSave };
      assert.ok(out.switchDuringUpload.saved && out.switchDuringUpload.noLateUrl, 'late response ignored after mode switch');
      assert.deepStrictEqual(errsBeforeSave, [], 'no page errors after unmount');
      await ctx.close();
    }
    // 6-1. 일반(편집기형) HTML 미리보기도 격리된다: 고정 요소가 관리자 화면을 덮지 않고, 정렬은 유지
    {
      const { ctx, page } = await setup(browser, null);
      await page.goto(`${BASE}/admin/products/new`, { waitUntil: 'networkidle' });
      await page.getByRole('button', { name: 'HTML 직접 입력' }).click();
      await page.locator(TA).fill('<p style="text-align: center">가운데</p><style>body{display:none}</style>' + FIXED);
      await page.getByRole('button', { name: '미리보기' }).click();
      await page.waitForFunction(() => { const h = document.querySelector('.detail-host'); return h && h.shadowRoot && h.shadowRoot.querySelector('#fixed-overlay'); });
      out.plainPreview = await page.evaluate(() => {
        const host = document.querySelector('.detail-host');
        window.scrollTo(0, 0);
        const hr = host.getBoundingClientRect();
        const o = host.shadowRoot.querySelector('#fixed-overlay').getBoundingClientRect();
        const p = host.shadowRoot.querySelector('p');
        return { kind: host.dataset.detailKind, lightChildren: host.childElementCount, topHitIsHost: document.elementFromPoint(20, 20) === host,
          inside: o.top >= hr.top - 1 && o.left >= hr.left - 1 && o.bottom <= hr.bottom + 1 && o.right <= hr.right + 1,
          textAlign: p && getComputedStyle(p).textAlign, bodyVisible: getComputedStyle(document.body).display !== 'none' };
      });
      assert.ok(out.plainPreview.kind === 'plain' && out.plainPreview.lightChildren === 0, 'plain preview isolated');
      assert.ok(!out.plainPreview.topHitIsHost && out.plainPreview.inside && out.plainPreview.bodyVisible, 'plain preview fixed element contained');
      assert.strictEqual(out.plainPreview.textAlign, 'center', 'plain preview alignment kept');
      await ctx.close();
    }
    // 7. 수정 화면 저장 요청의 description
    {
      const product = { id: 'p-3', name: '세미 마이크로 큐벳', slug: 's3', categoryId: 'c1', price: 23100, stockQuantity: 0, minOrderQty: 1,
        description: '<style>.lw-detail .x{color:red}</style><article class="lw-detail"><h2>제목</h2></article>', images: [], isActive: false, isDisplayed: false, isOnSale: false };
      const { ctx, page, saves } = await setup(browser, product);
      await page.goto(`${BASE}/admin/products/p-3/edit`, { waitUntil: 'networkidle' });
      await page.waitForSelector(TA, { timeout: 15000 });
      await page.locator(TA).focus();
      await page.keyboard.press('Control+End');
      await page.keyboard.type('<p>수정 문단</p>');
      const expected = await taValue(page);
      await page.getByRole('button', { name: '저장', exact: true }).click();
      for (let i = 0; i < 100 && !saves.length; i++) await page.waitForTimeout(50);
      const put = saves.find((x) => x.method === 'PUT');
      out.editSave = { method: put && put.method, url: put && put.url.replace(BASE, ''), equal: !!put && put.body.description === expected,
        kept: !!put && put.body.description.startsWith(product.description) && put.body.description.endsWith('<p>수정 문단</p>') };
      assert.ok(out.editSave.equal && out.editSave.kept, 'PUT description is the edited html');
      await ctx.close();
    }
    // 8. 같은 경로(images/1.jpg)를 쓰는 문서 A→B: 업로드 지연 중 변경 종류별로 늦은 응답 처리와 저장 본문 확인
    //    문서 교체(전체 선택 붙여넣기·전체 삭제 후 붙여넣기, 완전한 HTML·본문 조각, 파일 불러오기) → 버림
    //    부분 편집(부분 붙여넣기) → 주소 교체 + 편집 보존
    {
      const sampleImg = path.join(imageDir, fs.readdirSync(imageDir).find((f) => /\.(jpe?g|png)$/i.test(f)));
      const DOC_A = '<style>.lw-detail .a{color:rgb(1,1,1)}</style>\n<article class="lw-detail"><p class="a">문서 A</p><img src="images/1.jpg"></article>';
      const FRAG_B = '<article class="lw-detail"><p>문서 B</p><img src="images/1.jpg"></article>';
      const FULL_B = '<!doctype html><html><head><style>.lw-detail .b{color:rgb(2,2,2)}</style></head><body>' + FRAG_B + '</body></html>';
      const fileB = path.join(require('os').tmpdir(), `lw016-b-${process.pid}.html`);
      fs.writeFileSync(fileB, FULL_B);
      const paste = async (page, text) => {
        await page.evaluate((t) => navigator.clipboard.writeText(t), text);
        await page.keyboard.press('Control+V');
      };
      const actions = {
        selectAllPasteFull: async (page) => { await page.keyboard.press('Control+A'); await paste(page, FULL_B); },
        selectAllPasteFragment: async (page) => { await page.keyboard.press('Control+A'); await paste(page, FRAG_B); },
        clearThenPasteFull: async (page) => { await page.keyboard.press('Control+A'); await page.keyboard.press('Delete'); await paste(page, FULL_B); },
        clearThenPasteFragment: async (page) => { await page.keyboard.press('Control+A'); await page.keyboard.press('Delete'); await paste(page, FRAG_B); },
        fileReplace: async (page) => { await page.locator('input[type=file][accept*="text/html"]').setInputFiles(fileB); },
        partialPaste: async (page) => { await page.keyboard.press('Control+End'); await paste(page, '<p>부분 추가</p>'); },
      };
      out.samePath = {};
      try {
        let k = 0;
        for (const [name, act] of Object.entries(actions)) {
          for (const mode of ['new', 'edit']) {
            k += 1;
            const product = mode === 'edit' ? { id: `p-8-${k}`, name: '같은 경로', slug: `s8-${k}`, categoryId: 'c1', price: 1000, stockQuantity: 0, minOrderQty: 1,
              description: DOC_A, images: [], isActive: false, isDisplayed: false, isOnSale: false } : null;
            const { ctx, page, uploads, saves, holdUploads, errors } = await setup(browser, product);
            await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
            if (mode === 'new') {
              await page.goto(`${BASE}/admin/products/new`, { waitUntil: 'networkidle' });
              await page.getByRole('button', { name: 'HTML 직접 입력' }).click();
              await page.locator(TA).fill(DOC_A);
            } else {
              await page.goto(`${BASE}/admin/products/${product.id}/edit`, { waitUntil: 'networkidle' });
              await page.waitForSelector(TA, { timeout: 15000 });
            }
            const release = holdUploads();
            await startUpload(page, 'images/1.jpg', sampleImg);
            await waitUploads(uploads, 1);
            await page.locator(TA).focus();
            await act(page);
            if (name !== 'partialPaste') await page.waitForFunction((s) => document.querySelector(s).value.includes('문서 B'), TA);
            const before = await taValue(page);
            release();
            // 늦은 응답이 도착해 처리될 시간(업로드 단추는 주소가 바뀌면 사라질 수 있어 고정 대기)
            await page.waitForTimeout(700);
            const v = await taValue(page);
            const errorsBeforeSave = [...errors]; // 저장 뒤 목록 화면 이동은 가짜 API 밖이라 제외
            if (mode === 'new') { await fillRequired(page); await page.getByRole('button', { name: '상품 등록' }).click(); }
            else await page.getByRole('button', { name: '저장', exact: true }).click();
            for (let i = 0; i < 100 && !saves.length; i++) await page.waitForTimeout(50);
            const save = saves.find((x) => x.method === (mode === 'new' ? 'POST' : 'PUT'));
            const r = { method: save && save.method, savedEqual: !!save && save.body.description === v, hasCdn: v.includes('cdn.lwtest.local'),
              hasB: v.includes('문서 B'), relKept: v.includes('src="images/1.jpg"'), unchangedAfterLate: v === before, errors: errorsBeforeSave };
            if (name === 'partialPaste') {
              r.ok = r.hasCdn && !r.relKept && v.includes('<p>부분 추가</p>') && v.includes('문서 A');
            } else {
              r.ok = r.hasB && !r.hasCdn && r.relKept && r.unchangedAfterLate && !v.includes('문서 A');
            }
            out.samePath[`${name}:${mode}`] = r;
            assert.ok(r.savedEqual, `${name}:${mode} saved description equals editor value`);
            assert.ok(r.ok, `${name}:${mode} late upload handling`);
            assert.deepStrictEqual(r.errors, [], `${name}:${mode} no page errors`);
            await ctx.close();
          }
        }
      } finally {
        fs.rmSync(fileB, { force: true });
      }
    }
    // 9. 이미지 주소 비교: 대소문자 구분, 양끝 공백, 중복, 대문자 IMG/SRC (신규 POST·수정 PUT 모두 예상 본문과 비교)
    {
      const sampleImg = path.join(imageDir, fs.readdirSync(imageDir).find((f) => /\.(jpe?g|png)$/i.test(f)));
      const STYLE = '<style>.lw-detail .k{color:rgb(3,3,3)}</style>\n';
      // 9-1. images/1.jpg 업로드 지연 중 확장자만 JPG로 고침 → 고친 경로 유지, 늦은 주소 안 들어감
      const DOC_EXT = STYLE + '<article class="lw-detail"><p class="k">확장자</p><img src="images/1.jpg"></article>';
      const EXPECT_EXT = DOC_EXT.replace('images/1.jpg', 'images/1.JPG');
      // 9-2. 혼재·중복·공백·대문자: images/1.jpg 하나를 올리면 정확히 같은 주소만 모두 바뀐다
      const DOC_MIX = STYLE + '<article class="lw-detail"><IMG SRC=" images/1.jpg " alt="a"><img src="images/1.jpg">'
        + '<img src="images/1.JPG"><Img Src = \'images/1.jpg\'><img src="images/2.jpg"><p>images/1.jpg 글자</p></article>';
      const mixExpect = (u) => STYLE + `<article class="lw-detail"><IMG SRC="${u}" alt="a"><img src="${u}">`
        + `<img src="images/1.JPG"><Img Src = '${u}'><img src="images/2.jpg"><p>images/1.jpg 글자</p></article>`;
      out.srcMatch = {};
      let k = 0;
      for (const mode of ['new', 'edit']) {
        for (const kind of ['ext', 'mix']) {
          k += 1;
          const doc = kind === 'ext' ? DOC_EXT : DOC_MIX;
          const product = mode === 'edit' ? { id: `p-9-${k}`, name: '주소 비교', slug: `s9-${k}`, categoryId: 'c1', price: 1000, stockQuantity: 0, minOrderQty: 1,
            description: doc, images: [], isActive: false, isDisplayed: false, isOnSale: false } : null;
          const { ctx, page, uploads, saves, holdUploads, errors } = await setup(browser, product);
          if (mode === 'new') {
            await page.goto(`${BASE}/admin/products/new`, { waitUntil: 'networkidle' });
            await page.getByRole('button', { name: 'HTML 직접 입력' }).click();
            await page.locator(TA).fill(doc);
          } else {
            await page.goto(`${BASE}/admin/products/${product.id}/edit`, { waitUntil: 'networkidle' });
            await page.waitForSelector(TA, { timeout: 15000 });
          }
          const listed = await page.locator('code').allTextContents();
          let expected;
          if (kind === 'ext') {
            const release = holdUploads();
            await startUpload(page, 'images/1.jpg', sampleImg);
            await waitUploads(uploads, 1);
            // "images/1.jpg" 의 jpg 세 글자만 선택해 JPG로 친다(부분 편집)
            await page.locator(TA).focus();
            await page.evaluate((sel) => { const t = document.querySelector(sel); const i = t.value.indexOf('images/1.jpg') + 'images/1.'.length; t.setSelectionRange(i, i + 3); }, TA);
            await page.keyboard.type('JPG');
            release();
            for (let i = 0; i < 60 && !(await page.getByRole('button', { name: '업로드' }).first().isEnabled()); i++) await page.waitForTimeout(50);
            await page.waitForTimeout(300);
            expected = EXPECT_EXT;
          } else {
            await startUpload(page, 'images/1.jpg', sampleImg);
            await waitUploads(uploads, 1);
            await page.waitForFunction((sel) => document.querySelector(sel).value.includes('cdn.lwtest.local'), TA);
            expected = mixExpect(`https://cdn.lwtest.local/uploads/${uploads.length}.jpg`);
          }
          const v = await taValue(page);
          const errsBeforeSave = [...errors]; // 저장 뒤 목록 화면은 모의 응답이라 그 오류는 보지 않는다
          if (mode === 'new') { await fillRequired(page); await page.getByRole('button', { name: '상품 등록' }).click(); }
          else await page.getByRole('button', { name: '저장', exact: true }).click();
          for (let i = 0; i < 100 && !saves.length; i++) await page.waitForTimeout(50);
          const save = saves.find((x) => x.method === (mode === 'new' ? 'POST' : 'PUT'));
          const r = { listed, method: save && save.method, editorEqualsExpected: v === expected, savedEqualsExpected: !!save && save.body.description === expected,
            noLateUrl: kind === 'ext' ? !v.includes('cdn.lwtest.local') : true, errors: errsBeforeSave };
          out.srcMatch[`${kind}:${mode}`] = r;
          if (kind === 'mix') assert.deepStrictEqual(listed, ['images/1.jpg', 'images/1.JPG', 'images/2.jpg'], `${kind}:${mode} listed (trimmed, case-sensitive, unique)`);
          assert.ok(r.editorEqualsExpected, `${kind}:${mode} editor value equals expected:\n${v}\n---\n${expected}`);
          assert.ok(r.savedEqualsExpected && r.noLateUrl, `${kind}:${mode} saved description equals expected`);
          assert.deepStrictEqual(r.errors, [], `${kind}:${mode} no page errors`);
          await ctx.close();
        }
      }
    }
    // 10. 실제 <img>의 src 속성만 식별: 다른 속성값 안의 src 글자(따옴표 반대 구성 포함)·속성 순서·src 없는 img (신규 POST·수정 PUT)
    {
      const sampleImg = path.join(imageDir, fs.readdirSync(imageDir).find((f) => /\.(jpe?g|png)$/i.test(f)));
      const STYLE = '<style>.lw-detail .q{color:rgb(4,4,4)}</style>\n';
      const parts = (u1, u2, u4) => [
        `<img alt='example src="images/1.jpg"' src="${u2}">`,
        `<img src="${u1}">`,
        `<img title="src=images/1.jpg" data-src="images/1.jpg" alt="example src='images/4.jpg'" src='${u4}' data-x='src="images/4.jpg"'>`,
        `<img alt='src="images/5.jpg"' data-src="images/5.jpg">`,
        '<p class="q">src="images/1.jpg" 글자</p>',
      ];
      const make = (u1, u2, u4) => STYLE + '<article class="lw-detail">' + parts(u1, u2, u4).join('') + '</article>';
      const DOC = make('images/1.jpg', 'images/2.jpg', 'images/4.jpg');
      const cdn = (n) => `https://cdn.lwtest.local/uploads/${n}.jpg`;
      out.attrBoundary = {};
      let k = 0;
      for (const mode of ['new', 'edit']) {
        k += 1;
        const product = mode === 'edit' ? { id: `p-10-${k}`, name: '속성 경계', slug: `s10-${k}`, categoryId: 'c1', price: 1000, stockQuantity: 0, minOrderQty: 1,
          description: DOC, images: [], isActive: false, isDisplayed: false, isOnSale: false } : null;
        const { ctx, page, uploads, saves, errors } = await setup(browser, product);
        if (mode === 'new') {
          await page.goto(`${BASE}/admin/products/new`, { waitUntil: 'networkidle' });
          await page.getByRole('button', { name: 'HTML 직접 입력' }).click();
          await page.locator(TA).fill(DOC);
        } else {
          await page.goto(`${BASE}/admin/products/${product.id}/edit`, { waitUntil: 'networkidle' });
          await page.waitForSelector(TA, { timeout: 15000 });
        }
        const listed = await page.locator('code').allTextContents();
        // 1.jpg 먼저: alt 안 글자는 그대로, 별도 img만 바뀐다
        await startUpload(page, 'images/1.jpg', sampleImg);
        await page.waitForFunction(([s, u]) => document.querySelector(s).value.includes(u), [TA, cdn(1)]);
        const afterOne = await taValue(page);
        await startUpload(page, 'images/2.jpg', sampleImg);
        await page.waitForFunction(([s, u]) => document.querySelector(s).value.includes(u), [TA, cdn(2)]);
        await startUpload(page, 'images/4.jpg', sampleImg);
        await page.waitForFunction(([s, u]) => document.querySelector(s).value.includes(u), [TA, cdn(3)]);
        const v = await taValue(page);
        const listedAfter = await page.locator('code').allTextContents();
        const expected = make(cdn(1), cdn(2), cdn(3));
        const errsBeforeSave = [...errors];
        if (mode === 'new') { await fillRequired(page); await page.getByRole('button', { name: '상품 등록' }).click(); }
        else await page.getByRole('button', { name: '저장', exact: true }).click();
        for (let i = 0; i < 100 && !saves.length; i++) await page.waitForTimeout(50);
        const save = saves.find((x) => x.method === (mode === 'new' ? 'POST' : 'PUT'));
        const r = { listed, listedAfter, uploads: uploads.length, afterOneOk: afterOne === make(cdn(1), 'images/2.jpg', 'images/4.jpg'),
          editorEqualsExpected: v === expected, method: save && save.method, savedEqualsExpected: !!save && save.body.description === expected, errors: errsBeforeSave };
        out.attrBoundary[mode] = r;
        assert.deepStrictEqual(listed, ['images/2.jpg', 'images/1.jpg', 'images/4.jpg'], `${mode}: only real img src listed (no alt/title/data-*, no 5.jpg)`);
        assert.ok(r.afterOneOk, `${mode}: 1.jpg upload kept alt text and changed only the real img\n${afterOne}`);
        assert.ok(r.editorEqualsExpected, `${mode}: editor value equals expected\n${v}\n---\n${expected}`);
        assert.deepStrictEqual(listedAfter, [], `${mode}: nothing left to upload`);
        assert.strictEqual(r.uploads, 3);
        assert.ok(r.savedEqualsExpected, `${mode}: saved description equals expected`);
        assert.deepStrictEqual(r.errors, [], `${mode}: no page errors`);
        await ctx.close();
      }
    }
    console.log(JSON.stringify(out, null, 1));
    console.log('PASS');
  } catch (e) {
    console.log(JSON.stringify(out, null, 1));
    console.error('FAIL:', e.message);
    process.exitCode = 1;
  } finally {
    fs.rmSync(altFile, { force: true });
    await browser.close();
  }
})();
