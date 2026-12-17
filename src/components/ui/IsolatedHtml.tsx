'use client';

// 상품 상세 설명을 격리된 영역(Shadow DOM)에 그린다 (LW-20261217-016)
// - 설명 안의 CSS는 그림자 트리 안의 요소만 고를 수 있어, 쇼핑몰의 다른 화면 모양을 바꾸지 못한다.
// - 바깥 상자(.detail-host)의 contain: layout paint 로 position: fixed 요소도 상자 기준으로 놓이고 상자 밖은 잘린다.
// - 넣기 전에 sanitizeDetailHtml로 정리한다. 일반(편집기) 설명은 기존 rich-content 모양을 그림자 트리 안에 같이 넣는다.

import { useLayoutEffect, useRef } from 'react';
import { isDesignedDetailHtml, sanitizeDetailHtml } from '@/lib/detail-html';

// 그림자 트리 안 기본 모양. 일반 설명은 globals.css의 .rich-content 규칙과 같게 유지한다.
const BASE_CSS = `
:host { display: block; }
.root { overflow-wrap: anywhere; }
.root img { max-width: 100%; height: auto; }
.rich-content p { margin: 0.5rem 0; line-height: 1.7; }
.rich-content h2 { font-size: 1.25rem; font-weight: 700; margin: 1.2rem 0 0.5rem; }
.rich-content h3 { font-size: 1.05rem; font-weight: 600; margin: 1rem 0 0.4rem; }
.rich-content ul { list-style: disc; padding-left: 1.5rem; margin: 0.5rem 0; }
.rich-content ol { list-style: decimal; padding-left: 1.5rem; margin: 0.5rem 0; }
.rich-content li { margin: 0.2rem 0; }
.rich-content strong { font-weight: 700; }
.rich-content em { font-style: italic; }
.rich-content u { text-decoration: underline; }
.rich-content s { text-decoration: line-through; }
.rich-content a { color: #2c94d2; text-decoration: underline; }
.rich-content hr { border: none; border-top: 1px solid #e5e7eb; margin: 1rem 0; }
.rich-content img { border-radius: 0.5rem; margin: 0.75rem 0; }
.rich-content img[data-align="center"] { display: block; margin-left: auto; margin-right: auto; }
.rich-content img[data-align="right"] { display: block; margin-left: auto; margin-right: 0; }
.rich-content > :first-child { margin-top: 0; }
.rich-content > :last-child { margin-bottom: 0; }
`;

interface Props {
  html: string | null | undefined;
  /** 일반 설명을 감싸는 바깥 상자 클래스(테두리·여백) */
  plainClassName?: string;
  /** 디자인 설명 바깥 상자 클래스 */
  designedClassName?: string;
  /** 정리 뒤 내용이 비었을 때 */
  empty?: React.ReactNode;
}

export default function IsolatedHtml({ html, plainClassName = '', designedClassName = '', empty = null }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const designed = isDesignedDetailHtml(html);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
    const clean = sanitizeDetailHtml(html);
    const style = document.createElement('style');
    style.textContent = BASE_CSS;
    style.dataset.base = 'true';
    const wrap = document.createElement('div');
    wrap.className = designed ? 'root' : 'root rich-content';
    wrap.innerHTML = clean;
    root.replaceChildren(style, wrap);
    host.dataset.empty = clean ? 'false' : 'true';
  }, [html, designed]);

  if (!html) return <>{empty}</>;
  return (
    <div
      ref={hostRef}
      data-detail-kind={designed ? 'designed' : 'plain'}
      className={`detail-host ${designed ? `detail-html ${designedClassName}` : plainClassName}`}
    />
  );
}
