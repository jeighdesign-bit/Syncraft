import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import * as preview from '../src/lib/workspacePreview.mjs';

function findElement(node, predicate) {
  if (!node || typeof node !== 'object') return null;
  if (predicate(node)) return node;
  return (node.props?.children || []).flat(Infinity).map(child => findElement(child, predicate)).find(Boolean);
}

async function harness() {
  const source = (await readFile(new URL('../src/app/workspace/[id]/components/SplitViewCanvas.js', import.meta.url), 'utf8'))
    .replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export default SplitViewCanvas;?\r?\n?/m, '');
  const code = ts.transpileModule(source, { fileName: 'canvas.jsx', compilerOptions: {
    jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
  } }).outputText;
  const states = [], refs = [], effects = [], pending = [], events = {};
  let stateIndex, refIndex, effectIndex;
  const context = vm.createContext({ ...preview,
    React: { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }) },
    memo: fn => fn, useMemo: fn => fn(), useLayoutEffect() {},
    useState: initial => { const i = stateIndex++; if (!(i in states)) states[i] = initial;
      return [states[i], value => { states[i] = typeof value === 'function' ? value(states[i]) : value; }]; },
    useRef: initial => { const i = refIndex++; return refs[i] ||= { current: initial }; },
    useEffect: (fn, deps) => { const i = effectIndex++; const old = effects[i];
      if (!old || deps.some((v, j) => !Object.is(v, old[j]))) pending.push(fn); effects[i] = deps; },
    setTimeout: () => 1, clearTimeout() {},
    ...Object.fromEntries(['Scissors', 'ZoomIn', 'ZoomOut', 'Maximize', 'AlertCircle', 'Eraser', 'Loader2', 'ImageMinus', 'Zap', 'Expand', 'GenerationLoading', 'ExtendCanvas', 'WorkspaceTabs', 'SvgPreview'].map(name => [name, name])),
  });
  const Component = vm.runInContext(`${code}\nSplitViewCanvas`, context);
  return { states, refs, events,
    render(traceState = 'idle', projectOverrides = {}) {
      stateIndex = refIndex = effectIndex = 0;
      const tree = Component({ project: { id: 'p', original_image_url: 'original', generated_image_url: 'flat',
        upscaled_image_url: 'upscale', svg_url: 'vector', ...projectOverrides }, traceState, nodeErrors: {} });
      tree.props.ref.current = { addEventListener: (name, fn) => { events[name] = fn; }, removeEventListener() {} };
      for (const fn of pending.splice(0)) fn();
      return tree;
    },
  };
}

test('generation completion restores fit and opens Artwork Preview', async () => {
  const h = await harness(); h.render('step3');
  h.states[1] = 2;
  h.refs[0].current = { scrollLeft: 30, scrollTop: 40 };
  h.refs[1].current = { scrollLeft: 30, scrollTop: 40 };
  h.render('idle');
  assert.equal(h.states[0], 'upscaled');
  assert.equal(h.states[1], 1);
  assert.equal(h.refs[0].current.scrollTop, 0);
  assert.equal(h.refs[1].current.scrollLeft, 0);
});

test('generation uses two preview tabs and keeps loading feedback active through every step', async () => {
  const h = await harness();
  for (const [step, selectedTab, project] of [
    ['step1', 'upscaled', { generated_image_url: null, upscaled_image_url: null, svg_url: null }],
    ['step2', 'upscaled', { upscaled_image_url: null, svg_url: null }],
    ['step3', 'svg', { svg_url: null }],
  ]) {
    h.render(step, project);
    const tree = h.render(step, project);
    const tabs = findElement(tree, node => node.type === 'WorkspaceTabs');
    assert.equal(Array.from(tabs.props.items, item => item.label).join(', '), 'ARTWORK PREVIEW, VECTOR PRO PREVIEW');
    assert.equal(tabs.props.value, selectedTab);
    assert.ok(findElement(tree, node => node.type === 'GenerationLoading'));
  }
});

test('Artwork Preview opens the saved flat artwork when the upscale is pending', async () => {
  const h = await harness();
  const project = { upscaled_image_url: null, svg_url: null };
  const tree = h.render('idle', project);
  const tabs = findElement(tree, node => node.type === 'WorkspaceTabs');
  assert.equal(tabs.props.value, 'upscaled');
  assert.equal(tabs.props.items[0].hasContent, true);
  tabs.props.onChange('upscaled');
  const selected = h.render('idle', project);
  const artwork = findElement(selected, node => node.props?.alt === 'Artwork');
  assert.equal(artwork.props.url, '/api/proxy?url=flat&preview=1');
});

test('wheel zooms while the pointer is over an image pane and ignores the toolbar', async () => {
  const h = await harness(); h.render();
  h.refs[0].current = { scrollLeft: 0, scrollTop: 0, getBoundingClientRect: () => ({ left: 0, right: 400, top: 100, bottom: 700 }) };
  h.refs[1].current = { scrollLeft: 0, scrollTop: 0, getBoundingClientRect: () => ({ left: 400, right: 800, top: 100, bottom: 700 }) };
  let prevented = false;
  h.events.wheel({ clientX: 200, clientY: 300, deltaY: -100, preventDefault: () => { prevented = true; } });
  assert.equal(h.states[1], 1.25); assert.equal(prevented, true);
  h.render();
  prevented = false;
  h.events.wheel({ clientX: 600, clientY: 50, deltaY: -100, preventDefault: () => { prevented = true; } });
  assert.equal(h.states[1], 1.25); assert.equal(prevented, false);
});

test('users can still select Vector SVG manually after generation completes', async () => {
  const h = await harness(); const tree = h.render();
  findElement(tree, node => node.type === 'WorkspaceTabs').props.onChange('svg');
  h.render();
  assert.equal(h.states[0], 'svg');
});
