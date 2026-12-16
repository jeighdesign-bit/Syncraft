import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import { bindPreviewWheel, canvasImageUrl, canvasZoomLayout, comparePreviewLayout, preferredCanvasTab, previewProxyUrl, svgPreviewUrl, zoomAt, zoomMotion } from '../src/lib/workspacePreview.mjs';

test('shared workspace motion keeps the cursor anchored on an already panned image', () => {
  const start = { zoom: 2, x: 50, y: -20 };
  const target = zoomAt(start, 3, -100, 80);
  assert.deepEqual(target, { zoom: 3, x: 125, y: -70 });
  assert.deepEqual(zoomAt(target, 2, -100, 80), start);
  assert.equal(zoomMotion(-0.25).duration, 222);
  assert.equal(zoomMotion(4).duration, 360);
  assert.equal(zoomMotion(0.25).easing, zoomMotion(-4).easing);
});

test('wheel gestures batch ticks, anchor to the hovered comparison pane and stop on unmount', () => {
  const frames = new Map();
  let wheel, reads = 0, prevented = 0;
  const host = {
    addEventListener(name, fn, options) {
      assert.equal(name, 'wheel');
      assert.equal(options.passive, false);
      wheel = fn;
    },
    removeEventListener(name, fn) { assert.equal(fn, wheel); wheel = null; },
  };
  const pane = { getBoundingClientRect() { reads++; return { left: 500, top: 50, width: 400, height: 200 }; } };
  const bind = vm.runInNewContext('(' + bindPreviewWheel.toString() + ')', {
    requestAnimationFrame(fn) { frames.set(1, fn); return 1; },
    cancelAnimationFrame(key) { frames.delete(key); },
  });
  const updates = [];
  const cleanup = bind(host, 0.25, (...args) => updates.push(args.slice(0, 3)));
  const tick = (deltaY, clientX = 680, kind = 'figure') => wheel({
    target: { closest: name => name === kind ? pane : null }, preventDefault() { prevented++; },
    deltaY, clientX, clientY: 100,
  });
  tick(-1, 680, 'button');
  tick(0);
  tick(-100); tick(-100); tick(-100); tick(100, 740);
  assert.equal(prevented, 4);
  assert.equal(reads, 0);
  frames.get(1)();
  assert.equal(reads, 1);
  assert.deepEqual(updates, [[0.5, 40, -50]]);
  tick(-100);
  cleanup();
  assert.equal(wheel, null);
  assert.equal(frames.size, 0);
});

test('display derivatives preserve the complete source URL and do not modify the editor URL', () => {
  const source = '/api/proxy?url=https%3A%2F%2Fstorage.test%2Flarge.png%3Ftoken%3Da%26b%3Dc';
  assert.equal(previewProxyUrl(source), `${source}&preview=1`);
  assert.equal(new URL(previewProxyUrl(source), 'https://app.test').searchParams.get('url'), 'https://storage.test/large.png?token=a&b=c');
  assert.equal(source.includes('preview='), false);
  assert.equal(previewProxyUrl(null), null);
});

test('SVG canvas preview flags preserve the vector source URL for full-detail downloads', () => {
  const source = '/api/proxy?url=https%3A%2F%2Fstorage.test%2Fvector.svg';
  assert.equal(svgPreviewUrl(source), `${source}&preview=1&svgPreview=1`);
  assert.equal(new URL(svgPreviewUrl(source), 'https://app.test').searchParams.get('url'), 'https://storage.test/vector.svg');
  assert.equal(source.includes('preview='), false);
  assert.equal(svgPreviewUrl(null), null);
});

test('the HD canvas keeps the full-resolution proxy while ordinary previews use derivatives', () => {
  const source = '/api/proxy?url=https%3A%2F%2Fstorage.test%2Fupscaled.png';
  assert.equal(canvasImageUrl(source), `${source}&preview=1`);
  assert.equal(canvasImageUrl(source, { fullResolution: true }), source);
  assert.equal(canvasImageUrl(null, { fullResolution: true }), null);
});

test('fit is the minimum readable view and explicit zoom-in remains available', () => {
  for (const zoom of [0.25, 0.5, 0.75, 1]) {
    const { scrollPercent, contentScale } = canvasZoomLayout(zoom);
    assert.equal(scrollPercent, 100);
    assert.equal(contentScale, 1);
    assert.equal((800 * scrollPercent / 100) * contentScale, 800);
  }
  assert.deepEqual(canvasZoomLayout(2), { scrollPercent: 200, contentScale: 1 });
  assert.deepEqual(canvasZoomLayout(Number.NaN), { scrollPercent: 100, contentScale: 1 });
});

test('completed generation opens Syncraft Upscale first even when the SVG is available', () => {
  assert.equal(preferredCanvasTab({ svg_url: 'vector', upscaled_image_url: 'large-raster' }), 'upscaled');
  assert.equal(preferredCanvasTab({ svg_url: 'vector' }), 'svg');
  assert.equal(preferredCanvasTab({ upscaled_image_url: 'raster' }), 'upscaled');
  assert.equal(preferredCanvasTab({ generated_image_url: 'flat' }), 'generated');
  assert.equal(preferredCanvasTab({ trace_type: 'upscale', svg_url: 'legacy-vector' }), 'generated');
});

test('comparison layers use the same centered cover crop without letterboxing', () => {
  const regular = comparePreviewLayout(0.52);
  assert.equal(regular.rotateTallPreview, false);
  assert.equal(regular.previewAspect, 0.52);
  assert.equal(regular.imageStyle.objectFit, 'cover');
  assert.equal(regular.imageStyle.objectPosition, 'center');
  assert.equal(regular.imageStyle.width, '100%');
  assert.equal(regular.imageStyle.height, '100%');

  const tall = comparePreviewLayout(0.25);
  assert.equal(tall.rotateTallPreview, false);
  assert.equal(tall.previewAspect, 0.25);
  assert.equal(tall.imageStyle.objectFit, 'cover');
  assert.equal(tall.imageStyle.transform, undefined);
});

async function rasterHarness() {
  const source = (await readFile(new URL('../src/app/workspace/[id]/components/SplitViewCanvas.js', import.meta.url), 'utf8'))
    .replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export default SplitViewCanvas;?\r?\n?/m, '');
  const compiled = ts.transpileModule(source, { fileName: 'SplitViewCanvas.jsx', compilerOptions: {
    jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
  } }).outputText;
  const states = [], effects = [], timers = new Map();
  let cursor = 0, timerId = 0;
  const context = vm.createContext({
    React: { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }) },
    memo: component => component,
    useRef: initial => { const index = cursor++; return states[index] ||= { current: initial }; },
    useState: initial => {
      const index = cursor++;
      if (!(index in states)) states[index] = initial;
      return [states[index], next => { states[index] = typeof next === 'function' ? next(states[index]) : next; }];
    },
    useEffect: effect => effects.push(effect),
    setTimeout: (callback, ms) => { const id = ++timerId; timers.set(id, { callback, ms }); return id; },
    clearTimeout: id => timers.delete(id),
  });
  const { RasterPreview } = vm.runInContext(`${compiled}\n({RasterPreview})`, context);
  return { timers, effects, render(props = {}) {
    cursor = 0; effects.length = 0;
    const tree = RasterPreview({ url: '/api/proxy?url=image&preview=1', alt: 'Output', style: { objectFit: 'contain' }, ...props });
    return { tree, image: tree.props.children[0], feedback: tree.props.children[1] };
  } };
}

test('an original already loaded at hydration becomes visible and is checked only once', async () => {
  const h = await rasterHarness();
  const cached = { complete: true, naturalWidth: 750, naturalHeight: 750 };
  const checks = [];
  const view = h.render({ onLoad: image => checks.push(image) });
  view.image.props.ref(cached);
  view.image.props.onLoad({ currentTarget: cached });
  assert.equal(h.render().image.props.style.visibility, 'visible');
  assert.deepEqual(checks, [cached]);
});

test('a partial raster remains hidden until its complete load event', async () => {
  const h = await rasterHarness();
  let view = h.render();
  assert.equal(view.image.props.style.visibility, 'hidden');
  assert.equal(view.tree.props['aria-busy'], true);
  view.image.props.onLoad({ currentTarget: { naturalWidth: 893, naturalHeight: 1600 } });
  view = h.render();
  assert.equal(view.image.props.style.visibility, 'visible');
  assert.equal(view.feedback, false);
  assert.equal(view.tree.props['aria-busy'], false);
});

test('failed raster loads expose retry while preserving display-only URLs', async () => {
  const h = await rasterHarness();
  let view = h.render();
  view.image.props.onError();
  view = h.render();
  assert.equal(view.feedback.props.error, true);
  assert.equal(view.image.props.style.visibility, 'hidden');
  view.feedback.props.onRetry();
  view = h.render();
  assert.match(view.image.props.src, /preview=1&preview_retry=1$/);
  assert.equal(view.feedback.props.error, false);
});

test('changing the preview source never flashes the previous loaded image', async () => {
  const h = await rasterHarness();
  const old = h.render();
  old.image.props.onLoad({ currentTarget: { naturalWidth: 800, naturalHeight: 1600 } });
  let view = h.render({ url: '/api/proxy?url=new&preview=1' });
  assert.equal(view.image.props.style.visibility, 'hidden');
  old.image.props.onLoad({ currentTarget: { naturalWidth: 800, naturalHeight: 1600 } });
  view = h.render({ url: '/api/proxy?url=new&preview=1' });
  assert.equal(view.image.props.style.visibility, 'hidden');
});

test('a stalled preview times out into retry feedback and its timer can be cancelled', async () => {
  const h = await rasterHarness(); h.render();
  const cleanup = h.effects[0]();
  assert.equal(h.timers.size, 1);
  assert.equal([...h.timers.values()][0].ms, 45_000);
  [...h.timers.values()][0].callback();
  assert.equal(h.render().feedback.props.error, true);
  cleanup();
  assert.equal(h.timers.size, 0);
});

test('zoom keeps the HD request and viewport feedback host until the image loads', async () => {
  const h = await rasterHarness();
  const props = { url: '/api/proxy?url=hd', feedbackHost: {} };
  const before = h.render(props);
  const zoomed = h.render({ ...props, contentScale: 3 });
  assert.equal(zoomed.image.props.key, before.image.props.key);
  assert.equal(zoomed.image.props.src, before.image.props.src);
  assert.equal(zoomed.feedback.props.host, props.feedbackHost);
  zoomed.image.props.onLoad({ currentTarget: { naturalWidth: 2400, naturalHeight: 4800 } });
  const ready = h.render(props);
  assert.equal(ready.feedback, false);
  assert.equal(ready.image.props.style.visibility, 'visible');
});
