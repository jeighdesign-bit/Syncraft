import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const file = new URL('../src/app/workspace/[id]/layers/ObjectLayersCanvas.js', import.meta.url);
const source = (await readFile(file, 'utf8')).replace(/^import .*;\r?\n/gm, '');
const { outputText } = ts.transpileModule(source, { fileName: 'ObjectLayersCanvas.jsx', compilerOptions: {
  jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
} });

function canvas() {
  const states = [];
  let i;
  const exports = {};
  vm.runInNewContext(outputText, {
    exports, styles: {}, tabStyles: {}, editStyles: {},
    React: { createElement: (type, props, ...children) => ({ type, props, children }) },
    useState(value) {
      const index = i++;
      if (!(index in states)) states[index] = value;
      return [states[index], next => { states[index] = next; }];
    },
    useMemo: fn => fn(), useRef: current => ({ current }), useEffect() {},
    useCompositionView: () => ({ view: { zoom: 1, x: 0, y: 0 } }), useLayerDrag: () => ({}),
    compositionBounds: () => ({ left: 0, top: 0, width: 100, height: 100 }),
    ...Object.fromEntries(['Eye', 'Hand', 'Upload', 'Maximize', 'Minus', 'Plus', 'Redo2', 'Undo2',
      'CompositionArtwork', 'GenerationLoading', 'GenerationLogo'].map(name => [name, name])),
  });
  function flatten(node) {
    return node?.type ? [node, ...node.children.flat(Infinity).flatMap(flatten)] : [];
  }
  return props => {
    i = 0;
    const nodes = flatten(exports.default(props));
    return {
      loaders: nodes.filter(node => node.type === 'GenerationLoading').map(node => node.props.label),
      source: nodes.find(node => node.type === 'img'),
      logo: nodes.find(node => node.type === 'GenerationLogo'),
      choose: nodes.find(node => node.children.includes('Choose artwork')),
      alert: nodes.find(node => node.props?.role === 'alert'),
    };
  };
}

test('Separate Art shows one animated loader while uploading and clears it on failure', () => {
  const render = canvas();
  const idle = { onChooseArtwork() {}, uploadControl: true };
  const ready = render(idle);
  assert.equal(ready.logo, undefined);
  assert.equal(ready.choose.props.onClick, idle.onChooseArtwork);
  assert.deepEqual(ready.loaders, []);
  const uploading = render({ ...idle, opening: 'Uploading artwork' });
  assert.deepEqual(uploading.loaders, ['Uploading artwork']);
  assert.ok(!uploading.choose);
  const failed = render({ ...idle, error: 'Upload failed' });
  assert.ok(failed.alert);
  assert.equal(failed.choose.props.onClick, idle.onChooseArtwork);
  assert.equal(failed.logo, undefined);
  assert.deepEqual(failed.loaders, []);
  assert.deepEqual(render({ opening: 'Opening artwork.' }).loaders, ['Opening artwork.']);
});

test('source images keep one loader until ready and expose load failures', () => {
  const render = canvas();
  const first = { sourceUrl: 'blob:first' };
  assert.deepEqual(render(first).loaders, ['Loading artwork']);
  render(first).source.props.onLoad();
  assert.deepEqual(render(first).loaders, []);
  assert.equal(render(first).source.props.style.visibility, 'visible');
  const next = { sourceUrl: 'blob:next' };
  assert.deepEqual(render(next).loaders, ['Loading artwork']);
  render(next).source.props.onError();
  assert.ok(render(next).alert);
  assert.deepEqual(render(next).loaders, []);
});

test('generation, preview assembly and completed layers do not stack loaders', () => {
  const render = canvas();
  const job = { width: 100, height: 100 };
  assert.deepEqual(render({ job, generationLoading: true }).loaders, ['Processing artwork layers']);
  const preview = { ...job };
  assert.deepEqual(render({ job, preview }).loaders, ['Opening layers']);
  assert.deepEqual(render({ job, preview, assets: { pieces: new Map() } }).loaders, []);
  const failed = render({ job, preview, error: 'Layer unavailable' });
  assert.ok(failed.alert);
  assert.deepEqual(failed.loaders, []);
});
