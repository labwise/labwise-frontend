'use client';

// 관리자 상품 상세 설명의 "HTML 직접 입력" 칸 (LW-20261217-016)
// 디자인 상세페이지(.lw-detail) HTML은 편집기에 넣으면 스타일이 지워지므로 여기서 그대로 다룬다.
// - HTML 파일을 불러오거나 붙여 넣는다. 문서 전체를 넣으면 <style>과 본문만 남긴다.
// - 상대 경로 이미지(images/...)는 하나씩 업로드해 주소를 바꾼다.
// - 미리보기는 상품 화면과 같은 IsolatedHtml(정리 + Shadow DOM 격리)로 그린다.
// - 이미지 업로드가 끝나면 그때의 최신 내용에서 주소만 바꾼다. 업로드 중 문서를 바꾸거나(파일 불러오기, 빈 칸·전체 선택
//   상태의 붙여넣기, 전체 삭제), 입력 방식을 바꿔 이 칸이 사라졌으면 늦게 온 응답은 버린다. 같은 경로를 쓰는 새 문서에
//   이전 문서의 업로드 주소가 들어가지 않게 하기 위해서다. 부분 편집·부분 붙여넣기는 그대로 두고 주소를 바꾼다.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Upload, FileCode, Eye, EyeOff } from 'lucide-react';
import {
  findRelativeImageSources,
  isDesignedDetailHtml,
  normalizeDetailHtml,
  replaceImageSource,
} from '@/lib/detail-html';
import IsolatedHtml from '@/components/ui/IsolatedHtml';

interface Props {
  value: string;
  onChange: (html: string) => void;
  onImageUpload: (file: File) => Promise<string>;
}

export default function DetailHtmlInput({ value, onChange, onImageUpload }: Props) {
  const [preview, setPreview] = useState(false);
  const [busySrc, setBusySrc] = useState<string | null>(null);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const imageRef = useRef<HTMLInputElement>(null);
  const pendingSrc = useRef<string | null>(null);
  // 최신 입력값과 문서 세대(불러오기·통째 붙여넣기마다 1 증가). 비동기 업로드가 끝났을 때 이 둘을 기준으로 판단한다.
  const latest = useRef(value);
  const docGen = useRef(0);
  const alive = useRef(true);
  useLayoutEffect(() => {
    latest.current = value; // 부모가 바꾼 값(AI 생성 등)도 따라간다
  }, [value]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const replaceDocument = (html: string) => {
    docGen.current += 1;
    latest.current = html;
    onChange(html);
  };

  const relativeImages = useMemo(() => findRelativeImageSources(value), [value]);
  const designed = isDesignedDetailHtml(value);

  const loadFile = async (file: File) => {
    setError('');
    try {
      replaceDocument(normalizeDetailHtml(await file.text()));
    } catch {
      setError('HTML 파일을 읽지 못했습니다.');
    }
  };

  const pickImageFor = (src: string) => {
    pendingSrc.current = src;
    imageRef.current?.click();
  };

  const uploadFor = async (file: File) => {
    const src = pendingSrc.current;
    pendingSrc.current = null;
    if (!src) return;
    setError('');
    setBusySrc(src);
    const gen = docGen.current;
    try {
      const url = await onImageUpload(file);
      if (!alive.current) return; // 입력 방식이 바뀌어 이 칸이 사라짐
      if (gen !== docGen.current) {
        setError(`업로드 중 문서가 바뀌어 ${src} 주소를 바꾸지 않았습니다. 다시 올려 주세요.`);
        return;
      }
      const current = latest.current;
      const next = replaceImageSource(current, src, url);
      if (next !== current) {
        latest.current = next;
        onChange(next);
      }
    } catch {
      if (alive.current) setError(`이미지 업로드에 실패했습니다: ${src}`);
    } finally {
      if (alive.current) setBusySrc(null);
    }
  };

  return (
    <div className="space-y-3 rounded-lg border border-gray-200 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          className="flex items-center gap-1.5 rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
        >
          <FileCode className="h-3.5 w-3.5" /> HTML 파일 불러오기
        </button>
        <button
          type="button"
          onClick={() => setPreview((v) => !v)}
          className="flex items-center gap-1.5 rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
        >
          {preview ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          {preview ? '미리보기 닫기' : '미리보기'}
        </button>
        <span className={`text-xs ${designed ? 'text-emerald-600' : 'text-gray-400'}`}>
          {designed ? '디자인 상세페이지(lw-detail) 인식됨' : '디자인 블록(lw-detail) 없음 — 일반 HTML로 표시됩니다'}
        </span>
        <input
          ref={fileRef}
          type="file"
          accept=".html,.htm,text/html"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void loadFile(f);
          }}
        />
        <input
          ref={imageRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void uploadFor(f);
            else pendingSrc.current = null;
          }}
        />
      </div>

      <textarea
        value={value}
        onChange={(e) => {
          const next = e.target.value;
          // 전부 지우면(잘라내기 포함) 이전 문서는 끝난 것으로 본다. 그 문서의 늦은 업로드 응답은 버린다.
          if (!next.trim() && latest.current.trim()) docGen.current += 1;
          latest.current = next;
          onChange(next);
        }}
        onPaste={(e) => {
          const el = e.currentTarget;
          const text = e.clipboardData.getData('text/plain');
          // 빈 칸에 붙이거나 내용 전체를 선택한 채 붙이면 문서 교체다(완전한 HTML 문서든 본문 조각이든).
          const whole = !el.value.trim() || (el.selectionStart === 0 && el.selectionEnd === el.value.length);
          if (!whole) return; // 부분 붙여넣기는 편집으로 보고 진행 중 업로드를 유지한다
          if (/<html[\s>]|<!doctype/i.test(text)) {
            e.preventDefault();
            replaceDocument(normalizeDetailHtml(text));
          } else {
            docGen.current += 1; // 본문 조각은 기본 붙여넣기 뒤 onChange가 최신값을 맞춘다
          }
        }}
        rows={14}
        spellCheck={false}
        aria-label="상세 설명 HTML"
        placeholder="상세페이지 HTML을 붙여 넣거나 'HTML 파일 불러오기'를 누르세요."
        className="w-full rounded-lg border border-gray-300 px-3 py-2 font-mono text-xs leading-relaxed focus:border-blue-500 focus:outline-none"
      />

      {relativeImages.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
          <p className="mb-2 text-xs font-medium text-amber-800">
            업로드가 필요한 이미지 {relativeImages.length}개 — 같은 이름의 파일을 골라 올리면 주소가 바뀝니다.
          </p>
          <ul className="space-y-1.5">
            {relativeImages.map((src) => (
              <li key={src} className="flex items-center justify-between gap-2 text-xs">
                <code className="truncate text-amber-900">{src}</code>
                <button
                  type="button"
                  disabled={busySrc !== null}
                  onClick={() => pickImageFor(src)}
                  className="flex flex-none items-center gap-1 rounded-md bg-amber-600 px-2 py-1 font-medium text-white hover:bg-amber-700 disabled:opacity-50"
                >
                  {busySrc === src ? <Loader2 className="h-3 w-3 animate-spin" /> : <Upload className="h-3 w-3" />}
                  업로드
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {error && <p className="text-xs text-red-600">{error}</p>}

      {preview && (
        <div className="max-h-[640px] overflow-auto rounded-lg border border-gray-200 bg-gray-50 p-2">
          <IsolatedHtml
            html={value}
            plainClassName="bg-white p-4 text-sm text-gray-700"
            empty={<p className="p-4 text-xs text-gray-400">미리볼 내용이 없습니다.</p>}
          />
        </div>
      )}
    </div>
  );
}
