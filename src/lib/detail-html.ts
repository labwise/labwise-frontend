// 상품 상세 설명 HTML 정리 (LW-20261217-016)
//
// 상세 설명에는 두 종류가 있다.
// 1. 관리자 편집기(Tiptap)가 만든 HTML: 문단·목록·이미지·링크뿐이다.
// 2. 디자인 상세페이지 HTML: <article class="lw-detail"> 블록과 그 블록 전용 <style>을 가진다.
//
// 둘 다 화면에 넣기 전에 여기서 정리한다.
// - DOMPurify로 스크립트, 이벤트 속성(on*), javascript: 주소, iframe·form 같은 위험 태그를 지운다.
// - <style> 안에서는 선택자가 모두 .lw-detail 로 시작하는 규칙만 남기고, 외부 주소를 부르는 url()·@import·@font-face는 지운다.
//   그래서 상세 HTML이 쇼핑몰의 다른 화면 모양을 바꾸거나 외부로 요청을 보낼 수 없다.
// - 인라인 style 속성도 url()·expression()이 있으면 지운다.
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
];
const UNSAFE_CSS = /url\s*\(|expression\s*\(|@import|javascript:|behavior\s*:|-moz-binding/i;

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
      if (selectors.length && selectors.every((s) => SCOPED_SELECTOR.test(s)) && !UNSAFE_CSS.test(rule.cssText)) {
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
      if (inner && prelude && !UNSAFE_CSS.test(prelude)) out += `${prelude} {\n${inner}}\n`;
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

/** HTML 안의 상대 경로 이미지 주소 목록(업로드해서 바꿔야 하는 것) */
export function findRelativeImageSources(html: string): string[] {
  const found = new Set<string>();
  const re = /<img\b[^>]*?\ssrc\s*=\s*(["'])(.*?)\1/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const src = m[2].trim();
    if (src && !/^(https?:)?\/\//i.test(src) && !src.startsWith('/') && !/^data:/i.test(src)) found.add(src);
  }
  return Array.from(found);
}

/** 이미지 주소 하나를 바꾼다(같은 주소가 여러 번 있으면 모두) */
export function replaceImageSource(html: string, from: string, to: string): string {
  const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return html.replace(
    new RegExp(`(<img\\b[^>]*?\\ssrc\\s*=\\s*)(["'])${escaped}\\2`, 'gi'),
    (_m, head: string, quote: string) => `${head}${quote}${to}${quote}`,
  );
}

export const DETAIL_DESIGN_CLASS = DESIGN_CLASS;
