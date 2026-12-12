import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { CREDIT_COST } from '../src/lib/pricing.js';
import { SEPARATE_ART_TOOL } from '../src/lib/objectLayers/review.mjs';
import { VECTORIZER_WORKSPACE } from '../src/lib/recraftVectorizer.mjs';
import { MAX_DIRECT_UPLOAD_BYTES } from '../src/lib/uploadPolicy.mjs';
import * as availability from '../src/lib/universalAvailability.mjs';

function elements(root) {
  const nodes = [];
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    nodes.push(node);
    [node.props?.children].flat(Infinity).forEach(visit);
  }
  visit(root);
  return nodes;
}

function textContent(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  return [node?.props?.children].flat(Infinity).map(child => child && typeof child === 'object' ? textContent(child) : child || '').join(' ');
}

async function component(file, options = {}) {
  const source = (await readFile(new URL(`../src/app/components/${file}.js`, import.meta.url), 'utf8'))
    .replace(/^import[\s\S]*?;\r?\n/gm, '');
  const code = ts.transpileModule(source, { fileName: `${file}.jsx`, compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS } }).outputText;
  const module = { exports: {} };
  const names = Object.fromEntries([...source.matchAll(/<([A-Z][A-Za-z0-9]*)\b/g)].map(match => [match[1], match[1]]));
  const changes = [];
  let stateIndex = 0;
  const icons = Object.fromEntries(['Shirt', 'PenTool', 'ScanLine', 'Image', 'LayoutDashboard', 'FolderOpen', 'FileText', 'Send', 'ShoppingBag', 'Menu', 'Scissors', 'Layers2', 'Spline'].map(name => [name, name]));
  const context = vm.createContext({ useRateCooldown: () => 0, reportCooldown() {},  ...icons, ...names, ...availability, CREDIT_COST, SEPARATE_ART_TOOL, VECTORIZER_WORKSPACE, MAX_DIRECT_UPLOAD_BYTES, pilotEnabled: false, module, exports: module.exports,
    styles: new Proxy({}, { get: (_target, key) => key }), memo: fn => fn,
    useState(initial) {
      const index = stateIndex++;
      const value = options.states?.[index] ?? (initial === 'mockup_erase' && options.traceType ? options.traceType : initial);
      return [value, next => changes.push({ index, value: next })];
    },
    useEffect() {}, useRef: initial => ({ current: initial }), useCallback: fn => fn,
    React: { Fragment: 'fragment', createElement(type, props, ...children) {
      const node = { type, props: { ...props, children: children.length === 1 ? children[0] : children } };
      return options.expand && typeof type === 'function' ? type(node.props) : node;
    } },
    console, ...options.context,
  });
  vm.runInContext(code, context);
  return { render: module.exports.default, changes };
}

test('Universal sidebar remains visible and cannot open or close the tool menu, including direct handler invocation', async () => {
  const opened = [];
  let closed = 0;
  const h = await component('WorkspaceSidebar', { expand: true, context: { ResponsivePanel: ({ children }) => children({ close: () => closed++ }) } });
  const nodes = elements(h.render({ onOpenFeature: action => opened.push(action) }));
  const unavailable = nodes.find(node => node.type === 'button' && textContent(node).includes('Universal Extraction'));
  assert.equal(unavailable.props.disabled, true);
  assert.match(textContent(unavailable), /Unavailable/);
  assert.ok(textContent(unavailable).includes('Unavailable'));
  assert.ok(!textContent(unavailable).includes(availability.UNIVERSAL_UNAVAILABLE_MESSAGE));
  unavailable.props.onClick();
  assert.deepEqual(opened, []); assert.equal(closed, 0);
  nodes.find(node => node.type === 'button' && textContent(node).trim() === 'Garment Extraction').props.onClick();
  assert.deepEqual(opened, ['garment']); assert.equal(closed, 1);
});

test('workspace feature names and new badges are shown without per-tool credit labels', async () => {
  const sidebar = await component('WorkspaceSidebar', { expand: true, context: {
    pilotEnabled: true, ResponsivePanel: ({ children }) => children({ close() {} }),
  } });
  const rows = elements(sidebar.render({})).filter(node => node.type === 'button' && node.props.className?.startsWith('featureButton'));
  assert.equal(rows.length, 8);
  assert.ok(rows.every(row => !elements(row).some(node => node.type === 'CreditAmount')));
  const vectorizer = rows.find(row => textContent(row).includes('Vectorizer'));
  assert.equal(textContent(vectorizer.props.children.at(-1)), 'NEW');
});

test('Universal new-project card is disabled while garment selection still works', async () => {
  const traceTypes = [];
  let uploads = 0;
  const h = await component('NewProjectModal', { expand: true });
  const nodes = elements(h.render({ show: true, traceType: 'mockup_erase', setTraceType: value => traceTypes.push(value), onSelectImage: () => uploads++ }));
  const universal = nodes.find(node => node.type === 'button' && node.props['aria-label']?.includes('Universal'));
  assert.equal(universal.props.disabled, true); assert.match(textContent(universal), /Unavailable/);
  assert.ok(textContent(universal).includes(availability.UNIVERSAL_UNAVAILABLE_MESSAGE));
  universal.props.onClick();
  assert.deepEqual(h.changes, []); assert.deepEqual(traceTypes, []); assert.equal(uploads, 0);
  nodes.find(node => node.type === 'button' && node.props['aria-label']?.startsWith('Garment')).props.onClick();
  assert.deepEqual(traceTypes, ['mockup_erase']);
});

test('stale Universal category or trace state cannot expose an active create action', async () => {
  let uploads = 0;
  for (const options of [{ initialCategory: 'universal' }, { states: ['details', 'universal'], initialCategory: 'garment' }]) {
    const h = await component('NewProjectModal', { expand: true, states: options.states });
    const nodes = elements(h.render({ show: true, initialCategory: options.initialCategory, traceType: 'universal_preserve', onSelectImage: () => uploads++ }));
    assert.equal(nodes.some(node => node.type === 'button' && /Create.*→/.test(textContent(node))), false);
  }
  const stale = await component('NewProjectModal', { expand: true });
  const nodes = elements(stale.render({ show: true, initialCategory: 'garment', traceType: 'universal_erase', onSelectImage: () => uploads++ }));
  const create = nodes.find(node => node.type === 'button' && /Select Image.*Create/.test(textContent(node)));
  assert.equal(create.props.disabled, true); create.props.onClick(); assert.equal(uploads, 0);
  const garment = await component('NewProjectModal', { expand: true });
  const active = elements(garment.render({ show: true, initialCategory: 'garment', traceType: 'mockup_erase', onSelectImage: () => uploads++ }))
    .find(node => node.type === 'button' && /Select Image.*Create/.test(textContent(node)));
  assert.equal(active.props.disabled, false); active.props.onClick(); assert.equal(uploads, 1);
});

async function startScreen(traceType = 'mockup_erase', { pilotEnabled = false } = {}) {
  const events = { clicks: 0, errors: [], compressed: 0, uploaded: 0, created: [], navigated: [] };
  const refs = [];
  const h = await component('StartScreen', { traceType, context: {
    pilotEnabled,
    useRouter: () => ({ push: path => events.navigated.push(path) }),
    createClient: () => ({ auth: { getSession: async () => ({ data: { session: { access_token: 'token' } } }) } }),
    useRef(initial) {
      const ref = { current: initial === null ? { click: () => events.clicks++ } : initial };
      if (refs.length === 2) ref.current = 'universal';
      refs.push(ref); return ref;
    },
    toast: { error: message => events.errors.push(message) },
    CREDIT_PLANS: { tingi: { price: 'price' } }, trackEvent() {},
    compressImageClientSide: async file => { events.compressed++; return file; },
    uploadImageToStorage: async () => { events.uploaded++; return 'https://storage.test/file.png'; },
    fetchWithAuthRetry: async (url, init) => {
      events.created.push(JSON.parse(init.body));
      return { response: { ok: true, url } };
    },
    readApiResponse: async response => response.url === '/api/logo-studio' ? { project: { id: 'new-vectorizer' } } : { projectId: 'new-project' },
  } });
  const tree = h.render({ workspaceRoute: true, initialUser: { id: 'user' } });
  return { tree, nodes: elements(tree), refs, events };
}

test('stale sidebar, selected file, modal upload and dropped-file routes cannot launch Universal', async () => {
  const h = await startScreen('universal_preserve');
  const file = { name: 'design.png', type: 'image/png', size: 100 };
  h.nodes.find(node => node.type === 'WorkspaceSidebar').props.onOpenFeature('universal');
  h.nodes.find(node => node.type === 'input' && node.props.ref === h.refs[1]).props.onChange({ target: { files: [file], value: 'old' } });
  h.nodes.find(node => node.type === 'NewProjectModal').props.onSelectImage();
  h.tree.props.onDrop({ preventDefault() {}, dataTransfer: { files: [file] } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.events.clicks, 0); assert.equal(h.events.compressed, 0); assert.equal(h.events.uploaded, 0);
  assert.deepEqual(h.events.created, []); assert.deepEqual(h.events.navigated, []);
  assert.equal(h.events.errors.length, 4);
  assert.ok(h.events.errors.every(message => message === availability.UNIVERSAL_UNAVAILABLE_MESSAGE));
});

test('garment creation and Logo Studio launch retain their existing routes', async () => {
  const h = await startScreen();
  const file = { name: 'jersey.png', type: 'image/png', size: 100 };
  h.tree.props.onDrop({ preventDefault() {}, dataTransfer: { files: [file] } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.events.uploaded, 1); assert.equal(h.events.created[0].traceType, 'mockup_erase');
  assert.deepEqual(h.events.navigated, ['/workspace/new-project']);
  h.nodes.find(node => node.type === 'WorkspaceSidebar').props.onOpenFeature('logo');
  assert.deepEqual(h.events.navigated, ['/workspace/new-project', '/logo-studio']);
});

test('Separate Art opens the upload workspace from the dashboard sidebar', async () => {
  const dashboard = await startScreen(undefined, { pilotEnabled: true });
  const onOpenFeature = dashboard.nodes.find(node => node.type === 'WorkspaceSidebar').props.onOpenFeature;
  const sidebar = await component('WorkspaceSidebar', { expand: true, context: {
    pilotEnabled: true, ResponsivePanel: ({ children }) => children({ close() {} }),
  } });
  const feature = elements(sidebar.render({ onOpenFeature })).find(node => node.type === 'button' && /^Separate Art\s+NEW$/.test(textContent(node).trim()));
  feature.props.onClick();
  const shortcut = dashboard.nodes.find(node => node.type === 'button' && textContent(node).trim() === 'Separate Art');
  assert.equal(shortcut, undefined);
  assert.deepEqual(dashboard.events.navigated, ['/workspace/separate-art']);
  assert.equal(dashboard.events.clicks, 0);
  assert.equal(dashboard.events.uploaded, 0);
});

test('Vectorizer opens the file picker first and uploads directly into its dedicated workspace', async () => {
  const dashboard = await startScreen();
  const onOpenFeature = dashboard.nodes.find(node => node.type === 'WorkspaceSidebar').props.onOpenFeature;
  const sidebar = await component('WorkspaceSidebar', { expand: true, context: {
    ResponsivePanel: ({ children }) => children({ close() {} }),
  } });
  const vectorizer = elements(sidebar.render({ onOpenFeature })).find(node => node.type === 'button' && /^Vectorizer\s+NEW$/.test(textContent(node).trim()));
  vectorizer.props.onClick();
  assert.equal(dashboard.events.clicks, 1);
  assert.deepEqual(dashboard.events.navigated, []);
  const upload = dashboard.nodes.find(node => node.type === 'input' && node.props['aria-label'] === 'Upload image for Vectorizer');
  const target = { files: [{ name: 'artwork.png', type: 'image/png', size: 1024 }], value: 'chosen' };
  upload.props.onChange({ target });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(target.value, '');
  assert.equal(dashboard.events.uploaded, 1);
  assert.equal(dashboard.events.compressed, 0);
  assert.deepEqual(dashboard.events.created, [{ action: 'create-vectorizer', sourceUrl: 'https://storage.test/file.png', name: 'artwork' }]);
  dashboard.nodes.find(node => node.type === 'RecentProjects').props.onNavigate({ id: 'saved', canvas_data: { tool: VECTORIZER_WORKSPACE } });
  assert.deepEqual(dashboard.events.navigated, ['/workspace/vectorizer?project=new-vectorizer', '/workspace/vectorizer?project=saved']);
});

test('the populated Vectorizer uses Garment workspace controls and shows the VELA model name', async () => {
  const sharedStyles = new Proxy({}, { get: (_target, key) => key });
  const h = await component('../workspace/vectorizer/VectorizerWorkspace', { context: {
    panelStyles: sharedStyles, LOGO_ACTIVE: [],
  } });
  const source = { id: 'raster', operation: 'import', url: 'https://storage.test/art.png' };
  const project = { id: 'project', name: 'Artwork', access: 'owner', jobs: [source] };
  const ready = elements(h.render({ initialProject: project }));
  const canvas = ready.find(node => node.type === 'SplitViewCanvas');
  assert.equal(canvas.props.project.original_image_url, source.url);
  assert.ok(ready.some(node => node.props.className === 'generationBar'));
  assert.ok(ready.some(node => node.props.className === 'activitySection'));
  assert.ok(ready.some(node => node.props.className === 'resolutionValue' && textContent(node) === 'VELA Vectorizer Pro'));
  assert.equal(ready.find(node => node.props['aria-label'] === 'Export as SVG').props.disabled, true);
  assert.equal(ready.some(node => node.type === 'input'), false);

  const output = { id: 'vector', operation: 'vectorize', status: 'succeeded', url: 'https://storage.test/art.svg' };
  const finished = elements(h.render({ initialProject: { ...project, jobs: [source, output] } }));
  assert.equal(finished.find(node => node.type === 'SplitViewCanvas').props.project.svg_url, output.url);
  assert.equal(finished.find(node => node.props['aria-label'] === 'Export as SVG').props.disabled, false);
});
