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

test('tool picker shows the selected file and prices and preserves the background removal shortcut', async () => {
  const h = await component('NewProjectModal', { expand: true, context: { UNIVERSAL_AVAILABLE: true } });
  const calls = [];
  const name = 'Tidal championship jersey mockup with a long filename.webp';
  const nodes = elements(h.render({
    show: true, selectedImage: { name }, traceType: 'mockup_erase',
    onSelectBgRemover: () => calls.push('remove'), onClose: () => calls.push('close'),
  }));
  assert.ok(nodes.some(node => node.props?.title === name));
  const choices = nodes.filter(node => node.type === 'button' && node.props.className === 'categoryCard');
  assert.deepEqual(choices.map(node => node.props['aria-label']), [
    `Garment Extraction, ${CREDIT_COST.trace} credits`,
    `Universal Extraction, ${CREDIT_COST.universal} credits`,
    `Logo Extraction, ${CREDIT_COST.trace} credits`,
    `Background Remover, ${CREDIT_COST.removeBg} credits`,
  ]);
  choices[3].props.onClick();
  assert.deepEqual(calls, ['remove', 'close']);
});

test('garment dialog previews the selected file and keeps both extraction modes mapped to their original actions', async () => {
  const h = await component('NewProjectModal', { expand: true });
  const changes = [];
  let creates = 0;
  const selectedImage = { name: 'Ravens.webp' };
  const render = traceType => elements(h.render({
    show: true, initialCategory: 'garment', selectedImage, traceType,
    setTraceType: value => changes.push(value), onSelectImage: () => creates++,
  }));
  const nodes = render('mockup_erase');
  assert.ok(nodes.some(node => node.type === 'img'));
  assert.ok(nodes.some(node => node.props?.title === selectedImage.name));
  const radios = list => list.filter(node => node.props?.type === 'radio');
  const [pattern, artwork] = radios(nodes);
  assert.equal(pattern.props.checked, true);
  assert.equal(artwork.props.checked, false);
  artwork.props.onChange();
  const updated = render(changes[0]);
  assert.equal(radios(updated)[1].props.checked, true);
  radios(updated)[0].props.onChange();
  assert.deepEqual(changes, ['mockup_preserve', 'mockup_erase']);
  assert.equal(creates, 0);
  updated.find(node => node.type === 'button' && textContent(node).includes('Create Project')).props.onClick();
  assert.equal(creates, 1);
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

test('the spotlight launches the same Vectorizer picker without starting a generation', async () => {
  const dashboard = await startScreen();
  dashboard.nodes.find(node => node.type === 'PrintShopSpotlight').props.onVectorize();
  assert.equal(dashboard.events.clicks, 1);
  assert.equal(dashboard.events.uploaded, 0);
  assert.deepEqual(dashboard.events.created, []);
});

for (const enabled of [false, true]) {
  test(`workspace highlights loop with direct navigation dots (Separate Art enabled: ${enabled})`, async () => {
    const launch = () => {};
    let step = 0;
    const sequence = enabled ? ['shop', 'ASTRA', 'solar', 'shop', 'Falcon', 'solar'] : ['shop', 'ASTRA', 'shop', 'Falcon'];
    for (const example of sequence) {
      let tick;
      const carousel = await component('PrintShopSpotlight', {
        expand: true, states: { 3: step, 4: true },
        context: {
          pilotEnabled: enabled,
          useEffect(effect, deps) { if (deps.length && deps[0] === step && deps[1] === true) effect(); },
          setTimeout(fn, delay) { assert.equal(delay, 6500); tick = fn; },
        },
      });
      const nodes = elements(carousel.render({ onVectorize: launch }));
      const slides = nodes.filter(node => node.props?.role === 'group');
      assert.equal(slides.length, enabled ? 3 : 2);
      const active = slides.filter(node => !node.props.inert);
      assert.equal(active.length, 1);
      if (example === 'shop') {
        assert.match(active[0].props['aria-label'], /Print shop/);
      } else if (example === 'solar') {
        assert.equal(active[0].props.children.type, 'SeparateArtBanner');
      } else {
        const banner = elements(active[0]).find(node => node.type === 'VectorizerBanner');
        assert.equal(banner.props.onVectorize, launch);
        assert.equal(banner.props.falcon, example === 'Falcon');
      }
      const dots = elements(nodes.find(node => node.props?.className === 'dots')).filter(node => node.type === 'button');
      assert.equal(dots.length, slides.length);
      assert.equal(nodes.some(node => /^(Play|Pause) highlights$/.test(node.props?.['aria-label'])), false);
      dots.forEach((dot, index) => {
        assert.equal(dot.props['aria-current'], slides[index].props.inert ? undefined : 'true');
        assert.ok(slides[index].props['aria-label'].endsWith(dot.props['aria-label'].slice(5)));
        dot.props.onClick();
        assert.equal(carousel.changes.at(-1).value % slides.length, index);
      });
      tick();
      step = carousel.changes.at(-1).value(step);
    }
    assert.equal(step, 0);
  });
}

test('Separate Art highlight uses the SOLAR project and links to the upload workspace', async () => {
  const banner = await component('SeparateArtBanner');
  const nodes = elements(banner.render({}));
  assert.equal(nodes.find(n => n.type === 'Link').props.href, '/workspace/separate-art');
  assert.deepEqual(nodes.filter(n => n.type === 'img').map(n => n.props.src),
    ['original','sunset','rays','sides','palms','sun','lettering'].map(file => '/samples/separate-art/solar/' + file + '.webp'));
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

test('Separate Art shows only Generating and the logo for every active phase', async () => {
  for (const phase of ['starting', 'generating', 'arranging', 'opening', undefined]) {
    const h = await component('../workspace/[id]/layers/ObjectLayersGenerateButton', {
      context: { useRateCooldown: () => phase ? 3 : 0 },
    });
    const bar = h.render({ label: 'VELA PRO', cost: 16, phase });
    assert.equal(bar.props['data-generation-progress'], true);
    assert.equal(bar.props['data-generation-phase'], phase);
    assert.equal(bar.props['aria-busy'], !!phase);
    assert.equal(textContent(bar).trim(), phase ? 'Generating' : 'VELA PRO');
    assert.equal(elements(bar).some(node => node.type === 'CreditAmount'), !phase);
    assert.equal(elements(bar).some(node => node.type === 'GenerationLogo'), !!phase);
    if (phase) assert.equal(bar.props.title, 'Generating');
    else assert.equal(h.render({ ready: true }).props['data-generation-phase'], 'complete');
  }
});

test('shared upscale and background removal controls hide their price only while generating', async () => {
  const h = await component('../../components/GenerateButton');
  const props = { children: 'Remove Background', detail: '2 credits' };
  const busy = h.render({ ...props, busy: true });
  assert.equal(textContent(busy).trim(), 'Generating');
  assert.equal(busy.props.title, 'Generating');
  assert.equal(busy.props['data-generation-phase'], 'running');
  assert.ok(elements(busy).some(node => node.type === 'GenerationLogo'));
  assert.match(textContent(h.render(props)), /Remove Background\s+2 credits/);
  assert.equal(textContent(h.render({ busy: true, busyLabel: 'Creating Workspace…' })).trim(), 'Creating Workspace…');
});

test('Vectorizer shows the Separate Art logo without a circle only during generation', async () => {
  const panelStyles = new Proxy({}, { get: (_target, key) => key });
  const LOGO_ACTIVE = ['starting', 'queued', 'running', 'saving', 'refunding'];
  for (const status of ['request', ...LOGO_ACTIVE, 'failed', 'succeeded', 'idle', 'cooldown', 'download']) {
    const busy = status === 'request' ? 'vectorize' : status === 'download' ? 'download' : '';
    const h = await component('../workspace/vectorizer/VectorizerWorkspace', {
      states: { 1: busy },
      context: { panelStyles, LOGO_ACTIVE, useRateCooldown: () => ['running', 'cooldown'].includes(status) ? 3 : 0 },
    });
    const jobs = [{ id: 'source', operation: 'import' }];
    if (!['request', 'idle', 'cooldown'].includes(status)) jobs.push({ id: 'job', operation: 'vectorize', status });
    const nodes = elements(h.render({ initialProject: { id: 'test', jobs } }));
    const bar = nodes.find(node => node.props.className === 'generationBar');
    const button = elements(bar).find(node => node.type === 'button');
    const generating = status === 'request' || LOGO_ACTIVE.includes(status);
    assert.equal(button.props['aria-busy'], generating);
    assert.equal(bar.props['data-generation-progress'], true);
    assert.equal(bar.props['data-generation-phase'], generating ? (status === 'saving' ? 'saving' : 'running') : status === 'succeeded' ? 'complete' : undefined);
    assert.equal(elements(bar).some(node => node.type === 'CreditAmount'), !generating);
    if (generating) {
      assert.equal(textContent(bar).trim(), 'Generating');
      assert.equal(button.props['aria-label'], 'Generating');
      assert.equal(button.props.title, 'Generating');
    }
    assert.equal(elements(button).some(node => node.type === 'GenerationLogo'), generating);
    assert.equal(elements(button).some(node => node.props.className === 'generateCircle'), !generating);
    assert.equal(elements(button).some(node => node.type === 'Loader2'), false);
    if (generating) assert.equal(button.props.disabled, true);
  }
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
