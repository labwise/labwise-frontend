'use strict';
/* eslint-disable @typescript-eslint/no-require-imports -- plain Node test file, same CommonJS style as scripts/release/release.spec.cjs */
// LW-20261216-001: image alignment in the detail editor. Loads the real RichTextEditor.tsx (transpiled
// with the installed TypeScript) and checks the saved HTML format through Tiptap's own schema, without a DOM.
// Run: node --test scripts/editor-image-align.spec.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const { getSchema } = require('@tiptap/core');
const Document = require('@tiptap/extension-document').default;
const Paragraph = require('@tiptap/extension-paragraph').default;
const Text = require('@tiptap/extension-text').default;

const root = path.join(__dirname, '..');
const file = path.join(root, 'src/components/ui/RichTextEditor.tsx');
const source = fs.readFileSync(file, 'utf8');

function loadEditorModule() {
  const out = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    fileName: file,
  }).outputText;
  const m = new Module(file, module);
  m.filename = file;
  m.paths = Module._nodeModulePaths(path.dirname(file));
  m._compile(out, file);
  return m.exports;
}

const mod = loadEditorModule();
const schema = getSchema([Document, Paragraph, Text, mod.AlignedImage.configure({ inline: false, allowBase64: true })]);
const image = schema.nodes.image;

const toDomAttrs = attrs => {
  const spec = image.spec.toDOM(image.create(attrs));
  assert.equal(spec[0], 'img');
  return spec[1];
};
const fakeImg = attrs => ({ getAttribute: name => (name in attrs ? attrs[name] : null), hasAttribute: name => name in attrs });
const parse = attrs => {
  const rule = image.spec.parseDOM.find(r => typeof r.tag === 'string' && r.tag.startsWith('img'));
  assert.ok(rule, 'image parse rule');
  // Tiptap omits attributes whose parsed value is null; the node then takes the default. Check the node.
  return image.create(rule.getAttrs ? rule.getAttrs(fakeImg(attrs)) : {}).attrs;
};

test('exports the aligned image extension and the three alignment values', () => {
  assert.deepEqual([...mod.IMAGE_ALIGNS], ['left', 'center', 'right']);
  assert.equal(typeof mod.AlignedImage, 'object');
  assert.equal(mod.AlignedImage.name, 'image');
});

test('center and right are saved as data-align', () => {
  assert.equal(toDomAttrs({ src: '/a.png', align: 'center' })['data-align'], 'center');
  assert.equal(toDomAttrs({ src: '/a.png', align: 'right' })['data-align'], 'right');
});

test('no value and left keep the old HTML (no data-align attribute)', () => {
  assert.equal('data-align' in toDomAttrs({ src: '/a.png' }), false);
  assert.equal('data-align' in toDomAttrs({ src: '/a.png', align: 'left' }), false);
  assert.equal(toDomAttrs({ src: '/a.png' }).src, '/a.png');
});

test('unknown values are never written', () => {
  for (const bad of ['middle', 'CENTER', '', '" onerror="x', 1, true]) {
    assert.equal('data-align' in toDomAttrs({ src: '/a.png', align: bad }), false, String(bad));
  }
});

test('saved HTML is read back with the same alignment', () => {
  assert.equal(parse({ src: '/a.png', 'data-align': 'center' }).align, 'center');
  assert.equal(parse({ src: '/a.png', 'data-align': 'right' }).align, 'right');
  assert.equal(parse({ src: '/a.png', 'data-align': 'center' }).src, '/a.png');
});

test('legacy HTML, left and unknown values read back as no alignment', () => {
  assert.equal(parse({ src: '/a.png' }).align, null);
  assert.equal(parse({ src: '/a.png', 'data-align': 'left' }).align, null);
  assert.equal(parse({ src: '/a.png', 'data-align': 'middle' }).align, null);
});

test('round trip: write then read gives the same value', () => {
  for (const align of ['center', 'right']) {
    const written = toDomAttrs({ src: '/a.png', align });
    assert.equal(parse(written).align, align);
  }
});

test('text alignment for paragraphs and headings is unchanged', () => {
  assert.match(source, /TextAlign\.configure\(\{ types: \['heading', 'paragraph'\] \}\)/);
  assert.match(source, /setTextAlign\(value\)/);
});

test('editor and public display both place aligned images', () => {
  const css = fs.readFileSync(path.join(root, 'src/app/globals.css'), 'utf8');
  assert.match(css, /\.ProseMirror img\[data-align="center"\], \.rich-content img\[data-align="center"\] \{ display: block; margin-left: auto; margin-right: auto; \}/);
  assert.match(css, /\.ProseMirror img\[data-align="right"\], \.rich-content img\[data-align="right"\] \{ display: block; margin-left: auto; margin-right: 0; \}/);
  assert.match(css, /\.rich-content img \{ max-width: 100%; border-radius: 0\.5rem; margin: 0\.75rem 0; \}/);
});
