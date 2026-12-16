import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import * as resolutions from '../src/lib/extractionResolution.mjs';
import * as requests from '../src/lib/traceRequestPolicy.mjs';
import * as workspaceSource from '../src/lib/workspaceSource.mjs';
import * as references from '../src/lib/referenceCategories.mjs';
import * as availability from '../src/lib/universalAvailability.mjs';
import * as exports from '../src/lib/artworkExport.mjs';
import * as cropRegions from '../src/lib/logoSourceCrop.mjs';

// Render the actual components without a browser or any paid provider requests.
const jsx = (type, props) => ({ type, props: props || {} });
const react = { memo: fn => fn, useState: initial => [initial, () => {}], useRef: value => ({ current: value }),
  useEffect() {}, useCallback: fn => fn };
const modules = {
  react, 'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'fragment' },
  '@/lib/logoSourceCrop.mjs': cropRegions,
  '@/lib/workspaceSource.mjs': workspaceSource,
  '@/lib/extractionResolution.mjs': resolutions, '@/lib/traceRequestPolicy.mjs': requests,
  '@/lib/referenceCategories.mjs': references,
  '@/lib/universalAvailability.mjs': { ...availability, UNIVERSAL_AVAILABLE: true },
  '@/lib/artworkExport.mjs': exports, '@/lib/pricing': { CREDIT_COST: { trace: 12 } },
  '../hooks/useExtractionModels': { useExtractionModels: () => ({ option: null, loading: false }) },
};
async function component(name, globals = {}, overrides = {}) {
  const source = await readFile(new URL(`../src/app/workspace/[id]/components/${name}.js`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { fileName: `${name}.tsx`, compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } });
  const context = vm.createContext({ exports: {}, process: { env: { NODE_ENV: 'test' } }, console, ...globals,
    require: name => overrides[name] || modules[name] || new Proxy({ __esModule: true, default: name.endsWith('.css') ? {} : () => null }, { get: (obj, key) => obj[key] || (() => null) }),
  });
  vm.runInContext(outputText, context);
  return context.exports.default;
}
const CropModal = await component('CropModal');
const PropertiesPanel = await component('PropertiesPanel');
function nodes(tree) {
  if (!tree || typeof tree !== 'object') return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}
const text = tree => typeof tree === 'string' ? tree : Array.isArray(tree) ? tree.map(text).join('') : text(tree?.props?.children || '');
const project = { id: 'uncropped-project', trace_type: 'mockup', original_image_url: 'https://storage.example/original.jpg' };
const panel = props => PropertiesPanel({ project, userCredits: 100, traceState: 'idle', consoleRef: { current: null }, ...props });
const generate = tree => nodes(tree).find(node => node.type === 'button' && node.props['aria-busy'] !== undefined);

test('saved crop and repeated eraser edits keep Generate available on reopen, scoped to the edited source', () => {
  for (const trace_type of ['mockup', 'logo', 'universal']) {
    let current = { ...project, trace_type, canvas_data: { reference_category: 'poster' } };
    for (const [operation, url] of [['crop', 'image-A'], ['erase', 'image-B'], ['erase', 'image-C']]) {
      current = JSON.parse(JSON.stringify({ ...current, ...workspaceSource.sourceEditPatch(current, url, operation) }));
      assert.equal(current.canvas_data.reference_category, 'poster');
      assert.equal(workspaceSource.hasPreparedSource(current), true);
      let generated = 0;
      const button = generate(panel({ project: current, onExecuteTrace: () => generated++ }));
      assert.equal(button.props.disabled, false);
      button.props.onClick();
      assert.equal(generated, 1);
      assert.equal(generate(panel({ project: current, readOnly: true })).props.disabled, true);
      assert.equal(generate(panel({ project: { ...current, original_image_url: 'different.jpg' } })).props.disabled, true);
    }
  }
});

test('legacy eraser saves and edits after Skip Crop work without accepting unrelated filenames or skipping Universal crop', () => {
  const legacy = { ...project, original_image_url: 'https://storage.example/123_erased_456.jpg?v=1' };
  assert.equal(generate(panel({ project: legacy })).props.disabled, false);
  assert.equal(generate(panel({ project: { ...legacy, trace_type: 'universal' } })).props.disabled, true);
  assert.equal(workspaceSource.hasPreparedSource({ ...project, original_image_url: 'uncropped.jpg' }), false);
  const universal = { ...project, trace_type: 'universal' };
  assert.equal(workspaceSource.hasPreparedSource({ ...universal, ...workspaceSource.sourceEditPatch(universal, 'new', 'erase') }), false);
  const edited = { ...project, ...workspaceSource.sourceEditPatch(project, 'new', 'erase') };
  assert.equal(generate(panel({ project: edited })).props.disabled, false);
});

test('Erase Noise loads the applied crop, supports tap and undo, and preserves the edit across a failed save', async () => {
  const calls = [], refs = [], state = [];
  let index, image, effect, request, saved, closed = false, ok = false;
  const ctx = {
    drawImage: img => calls.push(img.src), arc: (x, y, r) => calls.push([x, y, r]),
    clearRect() {}, beginPath() {}, fill() {}, moveTo() {}, lineTo() {}, stroke() {},
  };
  const canvas = { getContext: () => ctx, setPointerCapture() {},
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 400, height: 200 }),
    toBlob: done => done({ width: canvas.width, height: canvas.height }) };
  const source = 'https://storage.example/123_crop_456.jpg';
  const modal = await component('EraseModal', {
    Image: class { constructor() { image = this; this.naturalWidth = 1600; this.naturalHeight = 800; } },
  }, {
    react: { ...react, useEffect: fn => { effect = fn; },
      useRef: value => refs[index++] ??= { current: value },
      useState(initial) {
        const key = index++;
        return [state[key] ?? initial, value => { state[key] = value; }];
      } },
    '@/utils/uploadClient': {
      async uploadImageToStorage(blob) {
        assert.deepEqual(blob, { width: 1600, height: 800 });
        return 'saved-image';
      },
      async fetchWithAuthRetry(path, init) {
        assert.equal(path, '/api/crop');
        request = JSON.parse(init.body);
        return { response: { ok, json: async () => ({ success: ok, error: 'Save failed' }) } };
      },
    },
  });
  const editor = modal({ show: true, project: { ...project, original_image_url: source },
    supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 'test' } } }) } },
    onClose: () => { closed = true; }, onEraseApplied: url => { saved = url; } });
  function render() {
    index = 0;
    return nodes(editor.type(editor.props));
  }
  const find = type => render().find(node => node.type === type).props;
  const button = label => render().find(node => node.type === 'button' && text(node).trim() === label).props;
  find('dialog').ref.current = { showModal() {}, close() {} };
  find('canvas').ref.current = canvas;
  const dispose = effect();
  assert.equal(button('Apply & Save').disabled, true);
  image.onload();
  assert.equal(calls[0], '/api/proxy?url=' + encodeURIComponent(source));
  assert.equal(button('Apply & Save').disabled, true);
  const tap = { pointerId: 1, button: 0, clientX: 110, clientY: 70 };
  find('canvas').onPointerDown(tap);
  find('canvas').onPointerUp(tap);
  assert.deepEqual(calls[1], [400, 200, 40]);
  button('Undo').onClick();
  assert.equal(button('Apply & Save').disabled, true);
  find('canvas').onPointerDown(tap);
  find('canvas').onPointerMove({ ...tap, clientX: 120 });
  find('canvas').onPointerUp(tap);
  await button('Apply & Save').onClick();
  assert.equal(closed, false);
  assert.equal(saved, undefined);
  assert.equal(button('Apply & Save').disabled, false);
  ok = true;
  await button('Apply & Save').onClick();
  assert.deepEqual(request, { projectId: project.id, sourceUrl: source, operation: 'erase', croppedImageUrl: 'saved-image' });
  assert.equal(saved, 'saved-image');
  assert.equal(closed, true);
  dispose();
});

test('the crop readout and saved pixels follow the original image after a preview resize', async () => {
  let index = 0, drawn, saved;
  const state = [];
  const image = { naturalWidth: 2000, naturalHeight: 1000, width: 600, height: 300 };
  const canvas = {
    getContext: () => ({ drawImage: (_, ...args) => { drawn = args; } }),
    toBlob: callback => callback({}),
  };
  const modal = await component('CropModal', { document: { createElement: () => canvas } }, {
    react: { ...react, useRef: () => ({ current: image }), useState(initial) {
      const key = index++;
      return [state[key] ?? initial, value => { state[key] = value; }];
    } },
    '@/utils/uploadClient': {
      uploadImageToStorage: async () => 'local-crop.jpg',
      fetchWithAuthRetry: async (_, init) => {
        saved = JSON.parse(init.body);
        return { response: { ok: true, json: async () => ({}) } };
      },
    },
  });
  function render() {
    index = 0;
    return nodes(modal({ show: true, project, onClose() {},
      supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 'test' } } }) } },
    }));
  }
  const button = name => render().find(node => node.type === 'button' && text(node).trim() === name);
  assert.equal(button('Apply crop').props.disabled, true);
  render().find(node => node.type === 'img').props.onLoad({ currentTarget: image });
  button('Select all').props.onClick();
  assert.ok(render().some(node => text(node) === '2000 × 1000 px'));
  button('Reset').props.onClick();
  assert.equal(button('Apply crop').props.disabled, true);
  render().find(node => node.props.ruleOfThirds).props.onChange({}, { unit: '%', x: 10, y: 20, width: 55, height: 60 });
  button('Crop guide').props.onClick();
  image.width = 280;
  image.height = 140;
  assert.ok(render().some(node => text(node) === '1100 × 600 px'));
  await button('Apply crop').props.onClick();
  assert.deepEqual(drawn, [200, 200, 1100, 600, 0, 0, 1100, 600]);
  assert.deepEqual(saved, { projectId: project.id, croppedImageUrl: 'local-crop.jpg' });
});

test('saved upscales can retry SVG creation while extraction models are loading or unavailable', t => {
  const source = { ...project, upscaled_image_url: 'https://storage.example/upscaled.png' };
  let retries = 0;
  const props = { project: source, onRetryVector: () => retries++, onExecuteTrace: assert.fail, onOpenTopUp: assert.fail };
  const hook = t.mock.method(modules['../hooks/useExtractionModels'], 'useExtractionModels');
  for (const state of [{ loading: true }, { loading: false, error: true }]) {
    hook.mock.mockImplementation(() => state);
    const button = generate(panel(props));
    assert.equal(button.props['aria-label'], 'Retry Syncraft Vector');
    assert.equal(button.props.disabled, false);
    button.props.onClick();
    assert.equal(generate(panel({ ...props, readOnly: true })).props.disabled, true);
  }
  assert.equal(retries, 2);
});

test('Skip Crop unlocks the original for either provider and every resolution, without auto-generating or changing the source', () => {
  for (const garmentProvider of ['nano-banana', 'openai']) for (const extractionResolution of ['1K', '2K', '4K']) {
    let cropSkipped = false, generated = 0;
    const props = { garmentProvider, extractionResolution, onExecuteTrace: () => generated++ };
    assert.equal(generate(panel(props)).props.disabled, true);
    const modal = CropModal({ show: true, project, onClose() {}, onSkipCrop: () => { cropSkipped = true; } });
    nodes(modal).find(node => node.type === 'button' && text(node) === 'Keep Original (Skip Crop)').props.onClick();
    const button = generate(panel({ ...props, cropSkipped }));
    assert.equal(button.props.disabled, false);
    assert.match(button.props['aria-label'], /^Generate now/);
    assert.equal(generated, 0);
    assert.equal(project.original_image_url, 'https://storage.example/original.jpg');
    button.props.onClick();
    assert.equal(generated, 1);
  }
});

test('closing or cancelling crop does not silently approve the original, and Universal still requires crop', () => {
  let skipped = 0, closed = 0;
  const props = { show: true, project, onClose: () => closed++, onSkipCrop: () => skipped++ };
  nodes(CropModal(props)).find(node => node.props['aria-label'] === 'Close crop').props.onClick();
  const existing = CropModal({ ...props, project: { ...project, generated_image_url: 'https://storage.example/flat.png' } });
  nodes(existing).find(node => node.type === 'button' && text(node) === 'Cancel').props.onClick();
  assert.equal(skipped, 0);
  assert.equal(closed, 2);
  const universal = { ...project, trace_type: 'universal' };
  assert.equal(nodes(CropModal({ ...props, project: universal })).some(node => text(node) === 'Keep Original (Skip Crop)'), false);
  assert.equal(generate(panel({ project: universal, cropSkipped: true })).props.disabled, true);
});

test('skip keeps permissions, processing, credits, and missing-source guards in place', () => {
  for (const props of [{ readOnly: true }, { traceState: 'step1' }, { isSavingCrop: true }, { project: { ...project, original_image_url: null } }]) {
    assert.equal(generate(panel({ cropSkipped: true, ...props })).props.disabled, true);
  }
  let generated = 0, topUp = 0;
  const button = generate(panel({ cropSkipped: true, userCredits: 0, onExecuteTrace: () => generated++, onOpenTopUp: () => topUp++ }));
  button.props.onClick();
  assert.equal(generated, 0);
  assert.equal(topUp, 1);
});
