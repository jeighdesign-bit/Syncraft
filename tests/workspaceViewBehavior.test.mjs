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

async function harness({ reducedMotion = false } = {}) {
  const source = (await readFile(new URL('../src/app/workspace/[id]/components/SplitViewCanvas.js', import.meta.url), 'utf8'))
    .replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export default SplitViewCanvas;?\r?\n?/m, '');
  const code = ts.transpileModule(source, { fileName: 'canvas.jsx', compilerOptions: {
    jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
  } }).outputText;
  const states = [], refs = [], effects = [], pending = [], events = {};
  const frames = new Map(), timers = new Map(), layouts = [];
  let id = 0;
  let stateIndex, refIndex, effectIndex;
  const context = vm.createContext({ ...preview,
    React: { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }) },
    memo: fn => fn, useMemo: fn => fn(), useLayoutEffect: fn => layouts.push(fn),
    zoomMotion: distance => ({ ...preview.zoomMotion(distance), ...(reducedMotion ? { duration: 0 } : {}) }),
    useState: initial => { const i = stateIndex++; if (!(i in states)) states[i] = initial;
      return [states[i], value => { states[i] = typeof value === 'function' ? value(states[i]) : value; }]; },
    useRef: initial => { const i = refIndex++; return refs[i] ||= { current: initial }; },
    useEffect: (fn, deps) => { const i = effectIndex++; const old = effects[i];
      if (!old || deps.some((v, j) => !Object.is(v, old[j]))) pending.push(fn); effects[i] = deps; },
    requestAnimationFrame(fn) { frames.set(++id, fn); return id; },
    cancelAnimationFrame(key) { frames.delete(key); },
    setTimeout(fn) { timers.set(++id, fn); return id; },
    clearTimeout(key) { timers.delete(key); },
    ...Object.fromEntries(['Scissors', 'ZoomIn', 'ZoomOut', 'Maximize', 'AlertCircle', 'Eraser', 'Loader2', 'ImageMinus', 'Zap', 'Expand', 'GenerationLoading', 'ExtendCanvas', 'WorkspaceTabs', 'SvgPreview'].map(name => [name, name])),
  });
  const Component = vm.runInContext(`${code}\nSplitViewCanvas`, context);
  return { states, refs, events, frames, timers,
    flush() { for (const [key, fn] of frames) { frames.delete(key); fn(); } },
    render(traceState = 'idle', projectOverrides = {}, vectorOnly = false) {
      stateIndex = refIndex = effectIndex = 0;
      const tree = Component({ project: { id: 'p', original_image_url: 'original', generated_image_url: 'flat',
        upscaled_image_url: 'upscale', svg_url: 'vector', ...projectOverrides }, traceState, vectorOnly, nodeErrors: {} });
      tree.props.ref.current = { addEventListener: (name, fn) => { events[name] = fn; }, removeEventListener() {} };
      for (const fn of layouts.splice(0)) fn();
      for (const fn of pending.splice(0)) fn();
      return tree;
    },
  };
}

test('Vectorizer uses the saved SVG at fit, 325% and maximum zoom', async () => {
  const h = await harness();
  const project = { generated_image_url: null, upscaled_image_url: null, svg_url: 'result.svg' };
  for (const zoom of [1, 3.25, 5]) {
    h.states[1] = zoom;
    const tree = h.render('idle', project, true);
    const image = findElement(tree, node => node.type === 'SvgPreview');
    assert.equal(image.props.url, '/api/proxy?url=result.svg');
    assert.equal(image.props.nativeSvg, true);
    assert.equal(image.props.contentScale, 1);
  }
});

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
  h.flush();
  assert.equal(h.states[1], 1.25); assert.equal(prevented, true);
  h.render();
  prevented = false;
  h.events.wheel({ clientX: 600, clientY: 50, deltaY: -100, preventDefault: () => { prevented = true; } });
  assert.equal(h.states[1], 1.25); assert.equal(prevented, false);
});

test('wheel bursts share a frame, settle back to native SVG and Fit cancels queued zoom', async () => {
  const h = await harness();
  const render = () => h.render('idle', {}, true);
  render();
  for (const ref of h.refs.slice(0, 2)) ref.current = { scrollLeft: 0, scrollTop: 0,
    getBoundingClientRect: () => ({ left: 0, right: 400, top: 100, bottom: 700 }) };
  const tick = deltaY => h.events.wheel({ clientX: 200, clientY: 300, deltaY, preventDefault() {} });
  for (let i = 0; i < 9; i++) tick(-100);
  assert.equal(h.frames.size, 1);
  h.flush();
  assert.equal(h.states[1], 3.25);
  const preview = () => findElement(render(), node => node.type === 'SvgPreview');
  assert.equal(preview().props.moving, true);
  tick(100); h.flush();
  assert.equal(h.states[1], 3);
  assert.equal(h.timers.size, 1);
  for (const callback of h.timers.values()) callback();
  assert.equal(preview().props.moving, false);
  tick(-100);
  findElement(render(), node => node.props['aria-label'] === 'Fit images to canvas').props.onClick();
  h.flush();
  assert.equal(h.frames.size, 0);
  assert.equal(h.states[1], 1);
});

function installZoomPanes(h) {
  const animations = [];
  for (const [index, ref] of h.refs.slice(0, 2).entries()) {
    const left = index * 400;
    const pane = ref.current = {
      clientWidth: 400, clientHeight: 600, scrollLeft: 0, scrollTop: 0,
      getBoundingClientRect: () => ({ left, right: left + 400, top: 100, bottom: 700 }),
    };
    const frame = {
      querySelector: () => ({ naturalWidth: 750, naturalHeight: 750 }),
      firstElementChild: { getBoundingClientRect: () => pane.visual || ({
        left: left + 24 - pane.scrollLeft, top: 124 - pane.scrollTop,
        width: 400 * h.states[1] - 48, height: 600 * h.states[1] - 48,
      }) },
      animate(keys, options) {
        const animation = { keys, options, cancel() { this.cancelled = true; pane.visual = null; } };
        animations.push(animation);
        return animation;
      },
    };
    pane.querySelector = () => frame;
  }
  return animations;
}

test('zoom animates both panes from the visible size, anchors the pointer and reverses in flight', async () => {
  const h = await harness();
  h.render();
  const animations = installZoomPanes(h);
  const wheel = deltaY => {
    h.events.wheel({ clientX: 500, clientY: 400, deltaY, preventDefault() {} });
    h.flush();
    h.render();
  };
  wheel(-100);
  assert.equal(animations.length, 2);
  assert.equal(animations[0].options.duration, animations[1].options.duration);
  assert.match(animations[0].options.easing, /cubic-bezier/);
  assert.ok(animations[0].keys[0].transform.endsWith('scale(' + (352 / 452) + ')'));
  for (const ref of h.refs.slice(0, 2)) {
    assert.ok(Math.abs(ref.current.scrollLeft - (150 - 100 * 452 / 352)) < 0.01);
    assert.equal(ref.current.scrollTop, 75);
    ref.current.visual = { left: 10, top: 100, width: 400, height: 620 };
  }
  wheel(100);
  assert.equal(animations.length, 4);
  assert.ok(animations[0].cancelled && animations[1].cancelled);
  assert.ok(animations[2].keys[0].transform.endsWith('scale(' + (400 / 352) + ')'));
  assert.equal(h.refs[0].current.scrollLeft, 0);
});

test('toolbar zoom stays centered and Fit animates unless reduced motion is requested', async () => {
  for (const reducedMotion of [true, false]) {
    const h = await harness({ reducedMotion });
    h.render();
    const animations = installZoomPanes(h);
    const click = name => {
      findElement(h.render(), node => node.props['aria-label'] === name).props.onClick();
      h.flush();
      h.render();
    };
    click('Zoom in');
    assert.equal(h.refs[0].current.scrollLeft, 50);
    assert.equal(h.refs[1].current.scrollTop, 75);
    click('Fit images to canvas');
    assert.equal(h.states[1], 1);
    assert.equal(animations.length, reducedMotion ? 0 : 4);
  }
});

test('drag applies the latest position once per frame to both panes and flushes on release', async () => {
  const h = await harness();
  const render = () => h.render('idle', {}, true);
  render();
  h.states[1] = 3;
  for (const ref of h.refs.slice(0, 2)) ref.current = { scrollLeft: 100, scrollTop: 100 };
  const panes = findElement(render(), node => node.props.className === 'split-canvas-panes').props;
  const event = { button: 0, pointerId: 2, clientX: 200, clientY: 300, target: { closest: () => null }, currentTarget: { setPointerCapture() {} } };
  panes.onPointerDown(event);
  assert.equal(findElement(render(), node => node.type === 'SvgPreview').props.moving, true);
  for (let i = 0; i <= 40; i++) panes.onPointerMove({ ...event, clientX: 200 - i });
  assert.equal(h.frames.size, 1);
  h.flush();
  for (const ref of h.refs.slice(0, 2)) assert.equal(ref.current.scrollLeft, 140);
  panes.onPointerMove({ ...event, clientY: 250 });
  panes.onPointerUp(event);
  assert.equal(h.frames.size, 0);
  for (const ref of h.refs.slice(0, 2)) assert.equal(ref.current.scrollTop, 150);
  assert.equal(findElement(render(), node => node.type === 'SvgPreview').props.moving, false);
});

test('users can still select Vector SVG manually after generation completes', async () => {
  const h = await harness(); const tree = h.render();
  findElement(tree, node => node.type === 'WorkspaceTabs').props.onChange('svg');
  h.render();
  assert.equal(h.states[0], 'svg');
});
