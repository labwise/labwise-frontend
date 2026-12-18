// 상품 상세 설명 HTML 정리 (LW-20261217-016)
//
// 상세 설명에는 두 종류가 있다.
// 1. 관리자 편집기(Tiptap)가 만든 HTML: 문단·목록·이미지·링크뿐이다.
// 2. 디자인 상세페이지 HTML: <article class="lw-detail"> 블록과 그 블록 전용 <style>을 가진다.
//
// 보장 범위(실제 동작과 같게 유지한다)
// - 표시 영역: 두 종류 모두 IsolatedHtml(Shadow DOM) 안에 그린다. 설명의 CSS는 그림자 트리 밖 요소를
//   고를 수 없고, 바깥 상자에 contain: layout paint 가 있어 position: fixed 도 상자 안에 머물고 잘린다.
//   CSS 선택자 검사는 이 격리 위에 더하는 이중 방어일 뿐, 범위를 보장하는 수단이 아니다.
// - 스크립트: DOMPurify가 script·이벤트 속성(on*)·javascript: 주소·iframe·form 등을 지운다.
// - CSS의 외부 리소스: <style>과 style 속성 모두 url()·@import·image-set() 등을 허용하지 않는다.
//   @font-face·@keyframes 등 그룹 규칙이 아닌 @규칙과 :host·중첩 규칙도 버린다. → CSS는 어떤 요청도 만들지 못한다.
// - 허용 이미지 정책(CSS와 별개): 네트워크 요청을 만드는 것은 <img src> 하나뿐이다.
//   주소는 http(s)·사이트 경로(/...)·상대 경로만 허용하고 data:·blob: 등은 지운다. srcset 은 지운다.
//   video·audio·source·picture, SVG의 image·use·feImage 처럼 다른 리소스를 부르는 태그는 지운다.
//   <a href>는 사용자가 눌러야 이동하므로 요청으로 치지 않는다(javascript: 는 지움).
// 이 함수들은 브라우저에서만 동작한다(서버에서는 빈 문자열을 돌려준다).

import DOMPurify from 'dompurify';

const DESIGN_CLASS = 'lw-detail';

/** 디자인 상세페이지 블록(.lw-detail)이 들어 있는지 */
export function isDesignedDetailHtml(html: string | null | undefined): boolean {
  if (!html) return false;
  return /class\s*=\s*["'][^"']*(?<![\w-])lw-detail(?![\w-])/.test(html);
}

const FORBID_TAGS = [
  'script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'form', 'input', 'button',
  'textarea', 'select', 'option', 'link', 'meta', 'base', 'noscript', 'template', 'portal', 'foreignObject',
  // 이미지 외 리소스를 부르는 태그
  'video', 'audio', 'source', 'track', 'picture', 'image', 'use', 'feImage', 'object', 'slot',
];
const FORBID_ATTR = ['srcset', 'poster', 'background', 'ping', 'formaction', 'xlink:href', 'href:xlink', 'lowsrc', 'dynsrc'];
// CSS에서 요청을 만들거나 스크립트를 부를 수 있는 것
const UNSAFE_CSS = /url\s*\(|image-set\s*\(|image\s*\(|src\s*\(|expression\s*\(|@import|javascript:|behavior\s*:|-moz-binding|\\/i;
// 그림자 트리 경계를 넘는 선택자
const SHADOW_ESCAPE = /:host|::slotted|::part/i;
// 이미지 주소 허용 기준: http(s), 사이트 경로, 상대 경로. data:, blob:, 그 밖의 프로토콜은 불가.
export function isAllowedImageSrc(src: string): boolean {
  const v = src.trim();
  if (!v) return false;
  if (/^https?:\/\//i.test(v)) return true;
  if (v.startsWith('//')) return false;
  return !/^[a-z][a-z0-9+.-]*:/i.test(v);
}

// 선택자 하나가 .lw-detail 로 시작하는지. .lw-detail-x 같은 비슷한 이름은 통과시키지 않는다.
const SCOPED_SELECTOR = /^\.lw-detail(?![\w-])/;

function splitSelectors(selectorText: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of selectorText) {
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  parts.push(current);
  return parts.map((s) => s.trim()).filter(Boolean);
}

function filterRules(rules: CSSRuleList): string {
  let out = '';
  for (const rule of Array.from(rules)) {
    if (rule instanceof CSSStyleRule) {
      const selectors = splitSelectors(rule.selectorText);
      // 중첩 규칙(.lw-detail { & ~ * {...} })은 안쪽 선택자를 따로 검사하기 어려우므로 규칙째 버린다.
      const nested = (rule as CSSStyleRule & { cssRules?: CSSRuleList }).cssRules;
      if (
        selectors.length &&
        selectors.every((s) => SCOPED_SELECTOR.test(s)) &&
        !SHADOW_ESCAPE.test(rule.selectorText) &&
        !(nested && nested.length) &&
        !UNSAFE_CSS.test(rule.cssText)
      ) {
        out += rule.cssText + '\n';
      }
      continue;
    }
    // @media, @container, @supports: 안쪽 규칙을 같은 기준으로 거른 뒤 남는 것이 있을 때만 둔다.
    const isGroup =
      (typeof CSSMediaRule !== 'undefined' && rule instanceof CSSMediaRule) ||
      (typeof CSSSupportsRule !== 'undefined' && rule instanceof CSSSupportsRule) ||
      (typeof CSSContainerRule !== 'undefined' && rule instanceof CSSContainerRule);
    if (isGroup) {
      const group = rule as CSSGroupingRule;
      const inner = filterRules(group.cssRules);
      const prelude = rule.cssText.slice(0, rule.cssText.indexOf('{')).trim();
      if (inner && prelude && !UNSAFE_CSS.test(prelude) && !SHADOW_ESCAPE.test(prelude)) out += `${prelude} {\n${inner}}\n`;
    }
    // 그 밖의 규칙(@import, @font-face, @keyframes, @page, @layer 등)은 버린다.
  }
  return out;
}

/** <style> 내용에서 .lw-detail 범위 안의 안전한 규칙만 남긴다. 처리할 수 없는 브라우저에서는 빈 문자열. */
export function scopeDetailCss(cssText: string): string {
  if (typeof window === 'undefined' || typeof CSSStyleSheet === 'undefined') return '';
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(cssText);
    return filterRules(sheet.cssRules);
  } catch {
    return '';
  }
}

let hooked = false;
function ensureHooks() {
  if (hooked) return;
  hooked = true;
  DOMPurify.addHook('uponSanitizeAttribute', (_node, data) => {
    if (data.attrName === 'style' && UNSAFE_CSS.test(data.attrValue)) {
      data.keepAttr = false;
    }
    if (data.attrName === 'src' && !isAllowedImageSrc(data.attrValue)) {
      data.keepAttr = false;
    }
    // 편집기 링크의 새 창 열기만 허용한다(target="_blank" 외 값은 지움).
    if (data.attrName === 'target' && data.attrValue !== '_blank') {
      data.keepAttr = false;
    }
  });
  // 새 창 링크는 opener를 넘기지 않게 한다.
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node instanceof HTMLAnchorElement && node.getAttribute('target') === '_blank') {
      node.setAttribute('rel', 'noopener noreferrer');
    }
  });
}

/** 상세 설명 HTML을 화면에 넣을 수 있게 정리한다. 브라우저에서만 쓴다. */
export function sanitizeDetailHtml(html: string | null | undefined): string {
  if (!html || typeof window === 'undefined' || !DOMPurify.isSupported) return '';
  ensureHooks();
  const fragment = DOMPurify.sanitize(html, {
    FORCE_BODY: true,
    ADD_TAGS: ['style'],
    FORBID_TAGS,
    FORBID_ATTR,
    ADD_ATTR: ['target'],
    ALLOW_DATA_ATTR: true,
    RETURN_DOM_FRAGMENT: true,
  }) as DocumentFragment;

  fragment.querySelectorAll('style').forEach((el) => {
    const scoped = scopeDetailCss(el.textContent ?? '');
    if (scoped) el.textContent = scoped;
    else el.remove();
  });

  const holder = document.createElement('div');
  holder.appendChild(fragment);
  return holder.innerHTML;
}

/**
 * 관리자가 붙여 넣거나 불러온 HTML을 저장용으로 다듬는다.
 * 문서 전체(<!DOCTYPE html>…)를 넣었으면 <head>의 <style>과 <body> 안쪽만 남긴다.
 * 정리(sanitize)는 화면에 그릴 때 한다. 여기서는 모양만 맞춘다.
 */
export function normalizeDetailHtml(raw: string): string {
  const text = raw.trim();
  if (!/<html[\s>]|<!doctype/i.test(text) || typeof DOMParser === 'undefined') return text;
  const doc = new DOMParser().parseFromString(text, 'text/html');
  const styles = Array.from(doc.head.querySelectorAll('style'))
    .map((s) => `<style>${s.textContent ?? ''}</style>`)
    .join('\n');
  return `${styles}\n${doc.body.innerHTML.trim()}`.trim();
}

// ── <img src> 식별 (LW-20261217-016) ──────────────────────────────────────────
// 정규식 대신 HTML 시작 태그를 앞에서부터 읽으며 속성 경계(따옴표)를 HTML 규칙대로 구분한다.
// 그래서 alt='… src="x" …' 처럼 다른 속성값 안의 글자를 src로 오인하지 않는다.
// 목록(findRelativeImageSources)과 교체(replaceImageSource)는 이 함수 하나만 쓴다.
// - 주석(<!-- -->)과 style·script·textarea·title 안쪽 글자는 태그로 보지 않는다.
// - 태그·속성 이름은 대소문자 무시, src 값은 원문 그대로(대소문자 구분). 같은 이름 속성이 두 번이면 첫 번째만(HTML 규칙).
// - 값은 큰따옴표·작은따옴표·따옴표 없음 세 형태를 모두 읽고, 값의 위치(start~end)만 돌려준다.
interface ImgSrcSpan {
  start: number; // 값 첫 글자 위치(따옴표 안쪽)
  end: number; // 값 끝 다음 위치
  value: string; // 원문 값
  quote: '"' | "'" | '';
}

const RAW_TEXT_TAGS = ['style', 'script', 'textarea', 'title'];
const isSpace = (ch: string) => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';

function scanImgSrc(html: string): ImgSrcSpan[] {
  const spans: ImgSrcSpan[] = [];
  const lower = html.toLowerCase();
  const n = html.length;
  let i = 0;
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt < 0) break;
    if (html.startsWith('<!--', lt)) {
      const close = html.indexOf('-->', lt + 4);
      i = close < 0 ? n : close + 3;
      continue;
    }
    // 태그 이름
    let p = lt + 1;
    const closing = html[p] === '/';
    if (closing) p++;
    if (!/[a-zA-Z]/.test(html[p] ?? '')) {
      i = lt + 1;
      continue;
    }
    const nameStart = p;
    while (p < n && !isSpace(html[p]) && html[p] !== '/' && html[p] !== '>') p++;
    const tag = lower.slice(nameStart, p);
    // 속성 읽기(따옴표 경계를 지켜 태그 끝 '>'를 찾는다)
    let src: ImgSrcSpan | null = null;
    let sawSrc = false;
    while (p < n && html[p] !== '>') {
      if (isSpace(html[p]) || html[p] === '/') {
        p++;
        continue;
      }
      const attrStart = p;
      while (p < n && !isSpace(html[p]) && html[p] !== '/' && html[p] !== '>' && html[p] !== '=') p++;
      const attr = lower.slice(attrStart, p);
      while (p < n && isSpace(html[p])) p++;
      if (html[p] !== '=') continue; // 값 없는 속성
      p++;
      while (p < n && isSpace(html[p])) p++;
      let span: ImgSrcSpan;
      const q = html[p];
      if (q === '"' || q === "'") {
        const close = html.indexOf(q, p + 1);
        const end = close < 0 ? n : close;
        span = { start: p + 1, end, value: html.slice(p + 1, end), quote: q };
        p = close < 0 ? n : close + 1;
      } else {
        const vs = p;
        while (p < n && !isSpace(html[p]) && html[p] !== '>') p++;
        span = { start: vs, end: p, value: html.slice(vs, p), quote: '' };
      }
      if (attr === 'src' && !sawSrc) {
        sawSrc = true;
        src = span;
      }
    }
    i = p + 1;
    if (closing) continue;
    if (tag === 'img' && src) spans.push(src);
    // style·script 등 안쪽은 글자이므로 닫는 태그까지 건너뛴다
    if (RAW_TEXT_TAGS.includes(tag)) {
      const close = lower.indexOf(`</${tag}`, i);
      i = close < 0 ? n : close;
    }
  }
  return spans;
}

/** HTML 안의 상대 경로 이미지 주소 목록(업로드해서 바꿔야 하는 것). 실제 <img>의 src 값만, 양끝 공백을 뺀 값, 대소문자 구분. */
export function findRelativeImageSources(html: string): string[] {
  const found = new Set<string>();
  for (const { value } of scanImgSrc(html)) {
    const src = value.trim();
    if (src && !/^(https?:)?\/\//i.test(src) && !src.startsWith('/') && !/^data:/i.test(src)) found.add(src);
  }
  return Array.from(found);
}

/**
 * 이미지 주소 하나를 바꾼다. 실제 <img>의 src 값이 (양끝 공백을 뺀 뒤 대소문자까지) 같은 것만 모두 바꾸고,
 * 다른 속성값·글자·따옴표 형태 등 나머지 원문은 한 글자도 바꾸지 않는다.
 */
export function replaceImageSource(html: string, from: string, to: string): string {
  const target = from.trim();
  if (!target) return html;
  let out = html;
  // 뒤에서부터 바꿔야 앞쪽 위치가 어긋나지 않는다
  for (const span of scanImgSrc(html).reverse()) {
    if (span.value.trim() !== target) continue;
    let next = to;
    if (span.quote === '"') next = to.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    else if (span.quote === "'") next = to.replace(/&/g, '&amp;').replace(/'/g, '&#39;');
    else if (/[\s"'=<>`]/.test(to) || !to) {
      // 따옴표 없는 값에 넣을 수 없는 글자가 있으면 큰따옴표로 감싼다
      out = `${out.slice(0, span.start)}"${to.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"${out.slice(span.end)}`;
      continue;
    }
    out = out.slice(0, span.start) + next + out.slice(span.end);
  }
  return out;
}

export const DETAIL_DESIGN_CLASS = DESIGN_CLASS;
