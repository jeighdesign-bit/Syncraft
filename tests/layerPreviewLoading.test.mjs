import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import { artworkResponse } from '../src/lib/objectLayers/artworkResponse.mjs';
import { sheetOutputScale, sheetPartBounds } from '../src/lib/objectLayers/sheetLayout.mjs';

const directory = new URL('../src/app/workspace/[id]/layers/', import.meta.url);
const sourceFile = async name => (await readFile(new URL(name, directory), 'utf8')).replace(/^import .*;\r?\n/gm, '');

test('saved layer downloads start in bounded parallel batches', async () => {
  const source = (await sourceFile('useLayerPreview.js')).replace(/^export /gm, '');
  const loadLayers = vm.runInNewContext(source + '\nloadLayers', {
    Blob,
    Image: class { async decode() {} },
    document: { createElement: () => ({ getContext: () => ({ drawImage() {} }) }) },
  });
  const parts = Array.from({ length: 6 }, (_, id) => ({ id, left: 0, top: 0, width: 8, height: 12 }));
  const releases = [];
  const signal = new AbortController().signal;
  const result = loadLayers({ parts, loadPart: async id => {
    await new Promise(resolve => { releases[id] = resolve; });
    return 'layer-' + id;
  } }, signal);
  assert.equal(releases.length, 3);
  releases.forEach(resolve => resolve());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(releases.length, 6);
  releases.slice(3).forEach(resolve => resolve());
  const { pieces } = await result;
  assert.deepEqual(Array.from(pieces.keys()), [0, 1, 2, 3, 4, 5]);
});

function find(tree, predicate) {
  if (!tree || typeof tree !== 'object') return undefined;
  if (predicate(tree)) return tree;
  return (tree.props?.children || []).flat(Infinity).map(child => find(child, predicate)).find(Boolean);
}

test('the canvas keeps the original visible during layer loading and allows retry after a preview error', async () => {
  const source = (await sourceFile('ObjectLayersCanvas.js')).replace('export default function', 'function');
  const code = ts.transpileModule(source, { fileName: 'artwork.jsx', compilerOptions: {
    jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022,
  } }).outputText;
  const names = ['Eye', 'Hand', 'ImageIcon', 'Maximize', 'Minus', 'Plus', 'Redo2', 'Undo2',
    'GenerationLoading', 'SidebarToggle', 'CompositionArtwork'];
  const Canvas = vm.runInNewContext(code + '\nObjectLayersCanvas', {
    ...Object.fromEntries(names.map(name => [name, name])),
    React: { Fragment: 'fragment', createElement: (type, props, ...children) => ({ type, props: { ...props, children } }) },
    useRef: current => ({ current }), useState: current => [current, () => {}], useMemo: fn => fn(), useEffect() {},
    useCompositionView: () => ({ view: { zoom: 1, x: 0, y: 0 }, tool: 'select' }),
    useLayerDrag: () => ({}), compositionBounds: (_rows, _pieces, width, height) => ({ left: 0, top: 0, width, height }),
    styles: {}, editStyles: {}, tabStyles: {},
  });
  const props = { preview: { width: 800, height: 1000 }, sourceUrl: 'blob:original', rows: [] };
  const pending = Canvas(props);
  assert.equal(find(pending, node => node.props.alt === 'Source artwork').props.src, props.sourceUrl);
  assert.equal(find(pending, node => node.props.role === 'status').props.children[0], 'Loading layers…');
  assert.equal(find(pending, node => node.type === 'CompositionArtwork'), undefined);

  const retry = () => {};
  const failure = Canvas({ ...props, error: 'Could not load the layer preview.', onRetryPreview: retry });
  assert.ok(find(failure, node => node.props.alt === 'Source artwork'));
  assert.equal(find(failure, node => node.props.children.includes('Retry preview')).props.onClick, retry);

  const ready = Canvas({ ...props, assets: { pieces: new Map() } });
  assert.ok(find(ready, node => node.type === 'CompositionArtwork'));
  assert.equal(find(ready, node => node.props.alt === 'Source artwork'), undefined);
});

test('native layer preview streams the saved PNG with a single store read, while output can still render at 2x', async () => {
  const route = (await readFile(new URL('../src/app/api/object-layers/route.js', import.meta.url), 'utf8'))
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
  const pixels = Buffer.from('saved PNG');
  const resized = Buffer.from('output PNG');
  const objects = [{ id: 0, left: 0, top: 0, width: 800, height: 1200 }];
  const calls = [];
  const job = { width: 800, height: 1200, engine: 'vela', state: 'ready', objects };
  const get = vm.runInNewContext(route + '\nGET', {
    Response, artworkResponse, sheetOutputScale, sheetPartBounds,
    objectProject: request => ({ project: { id: 'project' }, params: new URL(request.url).searchParams }),
    jobStore: () => ({
      get: async () => { calls.push('job'); return job; },
      layerImage: async (_project, _job, _part, detail) => { calls.push(detail ? 'detail' : 'native'); return pixels; },
    }),
    renderSheetImage: async (image, width, height) => {
      assert.equal(image, pixels);
      assert.deepEqual([width, height], [1600, 2400]);
      calls.push('resize');
      return resized;
    },
    errorResponse: error => { throw error; },
  });
  const request = query => new Request('http://localhost/api/object-layers?job=art&' + query);
  const preview = await get(request('view=preview&resolution=native'));
  assert.equal((await preview.json()).width, 800);
  calls.length = 0;
  const native = await get(request('view=layer&part=0'));
  assert.deepEqual(Buffer.from(await native.arrayBuffer()), pixels);
  assert.deepEqual(calls, ['native']);
  calls.length = 0;
  const output = await get(request('view=layer&part=0&resolution=output'));
  assert.deepEqual(Buffer.from(await output.arrayBuffer()), resized);
  assert.deepEqual(calls, ['job', 'detail', 'resize']);
});
