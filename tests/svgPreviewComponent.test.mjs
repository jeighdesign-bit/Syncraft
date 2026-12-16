import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import { svgPreviewUrl } from '../src/lib/workspacePreview.mjs';

async function harness() {
  const source = (await readFile(new URL('../src/components/SvgPreview.js', import.meta.url), 'utf8')).replace(/^import[\s\S]*?;\r?\n/gm, '');
  const compiled = ts.transpileModule(source, { fileName: 'SvgPreview.jsx', compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS } }).outputText;
  const states = [], effects = [], idle = [];
  let cursor = 0;
  const module = { exports: {} };
  vm.runInNewContext(compiled, {
    exports: module.exports, module, svgPreviewUrl, setTimeout, clearTimeout,
    window: { requestIdleCallback: fn => idle.push(fn), cancelIdleCallback() {} },
    useRef: initial => { const index = cursor++; return states[index] ||= { current: initial }; },
    GenerationLoading: () => null,
    React: { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }) },
    useState: initial => { const index = cursor++; if (!(index in states)) states[index] = initial; return [states[index], next => { states[index] = typeof next === 'function' ? next(states[index]) : next; }]; },
    useEffect: effect => effects.push(effect),
  });
  return { effects, idle, render(props = {}) { cursor = 0; effects.length = 0; return module.exports.default({ url: '/api/proxy?url=large.svg', ...props }); } };
}

test('detailed SVG previews use one image element instead of inserting vector paths into the page', async () => {
  const h = await harness();
  const tree = h.render();
  assert.equal(tree.props.dangerouslySetInnerHTML, undefined);
  const image = tree.props.children[0];
  assert.equal(image.type, 'img');
  assert.match(image.props.src, /preview=1&svgPreview=1$/);
  assert.equal(image.props.decoding, 'async');
});

test('zoomable SVG images preserve the same native source while resizing', async () => {
  const h = await harness();
  const tree = h.render({ nativeSvg: true });
  const image = tree.props.children[0];
  assert.equal(image.type, 'img');
  assert.equal(image.props.src, '/api/proxy?url=large.svg&preview=1&svgPreview=native');
  image.props.onLoad({ currentTarget: { naturalWidth: 750 } });
  const zoomed = h.render({ nativeSvg: true, style: { width: '2600px' } });
  assert.equal(zoomed.props.children[0].props.src, image.props.src);
  assert.equal(zoomed.props.children[0].props.style.visibility, 'visible');
});

test('a cached SVG that finished before hydration appears without a second load event', async () => {
  const h = await harness();
  const props = { nativeSvg: true };
  h.render(props).props.children[0].props.ref({ complete: false, naturalWidth: 750 });
  assert.equal(h.render(props).props['aria-busy'], true);
  h.render(props).props.children[0].props.ref({ complete: true, naturalWidth: 750 });
  assert.equal(h.render(props).props.children[0].props.style.visibility, 'visible');
});

test('gestures reuse one bounded snapshot of the SVG and return to native detail on release', async () => {
  const h = await harness();
  const props = { nativeSvg: true, moving: true };
  const image = { complete: true, naturalWidth: 750, naturalHeight: 500, clientWidth: 1800, clientHeight: 1000 };
  h.render(props).props.children[0].props.ref(image);
  const tree = h.render(props);
  assert.equal(tree.props.children[0].props.style.visibility, 'visible');
  const draws = [];
  tree.props.children[2].props.ref.current = { getContext: () => ({ drawImage: (...args) => draws.push(args) }) };
  h.effects[0]();
  h.idle[0]();
  assert.deepEqual(draws, [[image, 0, 0, 2560, 1707]]);
  const moving = h.render(props).props.children;
  assert.equal(moving[0].props.style.visibility, 'hidden');
  assert.equal(moving[2].props.style.visibility, 'visible');
  const still = h.render({ nativeSvg: true }).props.children;
  assert.equal(still[0].props.style.visibility, 'visible');
  assert.equal(still[2].props.style.visibility, 'hidden');
  assert.equal(still[0].props.src, moving[0].props.src);
  assert.equal(h.render({ ...props, url: 'new.svg' }).props.children[2], false);
});

test('SVG preview failures can retry without touching the saved source and loading clears on success', async () => {
  const h = await harness();
  let tree = h.render();
  tree.props.children[0].props.onError();
  tree = h.render();
  const feedback = tree.props.children[1];
  assert.equal(feedback.props.role, 'alert');
  const fragment = feedback.props.children[0];
  fragment.props.children[1].props.onClick();
  tree = h.render();
  assert.match(tree.props.children[0].props.src, /svgPreview=1&preview_retry=1$/);
  tree.props.children[0].props.onLoad({ currentTarget: { naturalWidth: 2286 } });
  tree = h.render();
  assert.equal(tree.props.children[1], false);
  assert.equal(tree.props.children[0].props.style.visibility, 'visible');
});

test('changing SVG source hides stale artwork while comparison cropping remains supported', async () => {
  const h = await harness();
  let tree = h.render();
  tree.props.children[0].props.onLoad({ currentTarget: { naturalWidth: 100 } });
  tree = h.render({ url: '/api/proxy?url=new.svg', objectFit: 'cover' });
  assert.equal(tree.props.children[0].props.style.visibility, 'hidden');
  assert.equal(tree.props.children[0].props.style.objectFit, 'cover');
});
