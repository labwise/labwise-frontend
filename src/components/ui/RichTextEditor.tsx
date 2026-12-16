'use client';

import { useEditor, useEditorState, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Image from '@tiptap/extension-image';
import Link from '@tiptap/extension-link';
import TextAlign from '@tiptap/extension-text-align';
import Underline from '@tiptap/extension-underline';
import Placeholder from '@tiptap/extension-placeholder';
import { useEffect, useRef } from 'react';
import {
  Bold, Italic, UnderlineIcon, Strikethrough,
  AlignLeft, AlignCenter, AlignRight,
  List, ListOrdered, Link2, ImageIcon, Minus,
  Undo2, Redo2, Heading2, Heading3,
} from 'lucide-react';

// 이미지 정렬. 이미지는 문단 밖 블록이라 TextAlign(문단·제목 전용)이 닿지 않으므로,
// 이미지 자체에 정렬 값을 두고 HTML에는 data-align으로 남긴다. 값이 없으면 지금처럼 왼쪽이다.
export const IMAGE_ALIGNS = ['left', 'center', 'right'] as const;
export type ImageAlign = (typeof IMAGE_ALIGNS)[number];
const isImageAlign = (value: unknown): value is ImageAlign =>
  typeof value === 'string' && (IMAGE_ALIGNS as readonly string[]).includes(value);

export const AlignedImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      align: {
        default: null,
        parseHTML: (element: HTMLElement) => {
          const value = element.getAttribute('data-align');
          // 왼쪽은 기본 배치와 같으므로 값 없이 둔다.
          return isImageAlign(value) && value !== 'left' ? value : null;
        },
        renderHTML: (attributes: { align?: unknown }) =>
          isImageAlign(attributes.align) && attributes.align !== 'left' ? { 'data-align': attributes.align } : {},
      },
    };
  },
});

interface Props {
  value: string;
  onChange: (html: string) => void;
  onImageUpload?: (file: File) => Promise<string>;
  placeholder?: string;
}

export default function RichTextEditor({ value, onChange, onImageUpload, placeholder }: Props) {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const editor = useEditor({
    extensions: [
      StarterKit,
      Underline,
      AlignedImage.configure({ inline: false, allowBase64: true }),
      Link.configure({ openOnClick: false }),
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      Placeholder.configure({ placeholder: placeholder ?? '상품 상세 설명을 입력하세요.' }),
    ],
    content: value,
    onUpdate: ({ editor }) => {
      onChange(editor.getHTML());
    },
    editorProps: {
      attributes: {
        class: 'prose prose-sm max-w-none min-h-[300px] px-4 py-3 focus:outline-none',
      },
    },
  });

  useEffect(() => {
    if (editor && value !== editor.getHTML()) {
      editor.commands.setContent(value, { emitUpdate: false });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  // 정렬 버튼의 활성 표시. useEditor는 선택만 바뀐 transaction에는 다시 그리지 않으므로,
  // 선택에 따라 달라지는 정렬 상태만 구독해 이미지·문단 선택이 바뀌는 즉시 표시가 바뀌게 한다.
  const alignState = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      if (!current) return { left: false, center: false, right: false };
      if (current.isActive('image')) {
        const value = current.getAttributes('image').align;
        return { left: !isImageAlign(value) || value === 'left', center: value === 'center', right: value === 'right' };
      }
      return {
        left: current.isActive({ textAlign: 'left' }),
        center: current.isActive({ textAlign: 'center' }),
        right: current.isActive({ textAlign: 'right' }),
      };
    },
  });

  // 고른 순서대로 한 장씩 올리고 넣는다. 한 장이 실패해도 나머지는 계속한다.
  async function handleImageFiles(files: File[]) {
    if (!editor) return;
    let failed = 0;
    for (const file of files) {
      try {
        const url = onImageUpload ? await onImageUpload(file) : URL.createObjectURL(file);
        // setImage는 현재 선택을 대체한다. 방금 넣은 이미지가 노드 선택으로 남아
        // 다음 이미지가 그것을 덮어썼으므로, 선택의 끝 뒤에 넣는다.
        editor
          .chain()
          .focus()
          .insertContentAt(editor.state.selection.to, { type: 'image', attrs: { src: url } })
          .run();
      } catch {
        failed += 1;
      }
    }
    if (failed > 0) {
      alert(files.length > 1
        ? `이미지 ${files.length}장 중 ${failed}장 업로드에 실패했습니다.`
        : '이미지 업로드에 실패했습니다.');
    }
  }

  function setLink() {
    const url = prompt('링크 URL을 입력하세요:');
    if (!url) return;
    editor?.chain().focus().setLink({ href: url }).run();
  }

  if (!editor) return null;

  // 이미지가 선택돼 있으면 정렬 버튼은 그 이미지에, 아니면 지금처럼 문단·제목에 적용한다.
  // 대상은 클릭한 순간의 선택으로 정한다. 렌더 때 계산한 값은 선택 변경 뒤 낡을 수 있다.
  const align = (value: ImageAlign) => {
    if (editor.isActive('image')) {
      editor.chain().focus().updateAttributes('image', { align: value === 'left' ? null : value }).run();
    } else {
      editor.chain().focus().setTextAlign(value).run();
    }
  };

  const btn = (active: boolean, onClick: () => void, children: React.ReactNode, title?: string) => (
    <button
      type="button"
      title={title}
      onMouseDown={(e) => { e.preventDefault(); onClick(); }}
      className={`rounded p-1.5 transition-colors ${active ? 'bg-gray-200 text-gray-900' : 'text-gray-500 hover:bg-gray-100 hover:text-gray-900'}`}
    >
      {children}
    </button>
  );

  return (
    <div className="overflow-hidden rounded-xl border border-gray-300 bg-white focus-within:ring-2 focus-within:ring-blue-500">
      {/* 툴바 */}
      <div className="flex flex-wrap items-center gap-0.5 border-b border-gray-200 bg-gray-50 px-2 py-1.5">
        {btn(editor.isActive('heading', { level: 2 }), () => editor.chain().focus().toggleHeading({ level: 2 }).run(), <Heading2 size={16} />, '제목2')}
        {btn(editor.isActive('heading', { level: 3 }), () => editor.chain().focus().toggleHeading({ level: 3 }).run(), <Heading3 size={16} />, '제목3')}

        <div className="mx-1 h-5 w-px bg-gray-300" />

        {btn(editor.isActive('bold'), () => editor.chain().focus().toggleBold().run(), <Bold size={15} />, '굵게')}
        {btn(editor.isActive('italic'), () => editor.chain().focus().toggleItalic().run(), <Italic size={15} />, '기울임')}
        {btn(editor.isActive('underline'), () => editor.chain().focus().toggleUnderline().run(), <UnderlineIcon size={15} />, '밑줄')}
        {btn(editor.isActive('strike'), () => editor.chain().focus().toggleStrike().run(), <Strikethrough size={15} />, '취소선')}

        <div className="mx-1 h-5 w-px bg-gray-300" />

        {btn(alignState.left, () => align('left'), <AlignLeft size={15} />, '왼쪽 정렬')}
        {btn(alignState.center, () => align('center'), <AlignCenter size={15} />, '가운데 정렬')}
        {btn(alignState.right, () => align('right'), <AlignRight size={15} />, '오른쪽 정렬')}

        <div className="mx-1 h-5 w-px bg-gray-300" />

        {btn(editor.isActive('bulletList'), () => editor.chain().focus().toggleBulletList().run(), <List size={15} />, '글머리 기호')}
        {btn(editor.isActive('orderedList'), () => editor.chain().focus().toggleOrderedList().run(), <ListOrdered size={15} />, '번호 목록')}

        <div className="mx-1 h-5 w-px bg-gray-300" />

        {btn(editor.isActive('link'), setLink, <Link2 size={15} />, '링크')}
        {btn(false, () => fileInputRef.current?.click(), <ImageIcon size={15} />, '이미지 삽입')}
        {btn(false, () => editor.chain().focus().setHorizontalRule().run(), <Minus size={15} />, '구분선')}

        <div className="mx-1 h-5 w-px bg-gray-300" />

        {btn(false, () => editor.chain().focus().undo().run(), <Undo2 size={15} />, '실행 취소')}
        {btn(false, () => editor.chain().focus().redo().run(), <Redo2 size={15} />, '다시 실행')}
      </div>

      {/* 에디터 본문 */}
      <EditorContent editor={editor} />

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (files.length > 0) handleImageFiles(files);
        }}
      />
    </div>
  );
}
