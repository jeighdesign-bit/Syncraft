const { client, imageData, identifier } = require('./api');
const { render, stages } = require('./view');
const { wait, waitForOperation, finishUpscale } = require('./pipeline');

const names = { extract: 'Extracting artwork…', vector: 'Creating editable vectors…', extend: 'Extending artwork…', 'remove-bg': 'Removing the background…' };
const sessionKey = 'syncraft.session.v1';
const emptyPads = () => ({ top: 0, right: 0, bottom: 0, left: 0 });

function mount(root, host, makeApi = client) {
  let token = null;
  const state = {
    home: null, project: null, reference: null, pair: null, operation: null,
    mode: 'mockup_preserve', name: '', resolution: '', colors: 'auto', provider: 'default',
    stage: 'source', compare: false, zoom: false, images: {}, busy: false, error: '', message: '',
  };
  const api = makeApi(() => token);
  const previews = new Set();
  const pending = new Map();
  const draw = () => render(root, state, actions);

  function errorMessage(error) {
    state.error = error.message || 'Syncraft could not finish the action.';
    if (error.status === 401 && token) {
      token = null;
      state.home = state.project = state.pair = null;
      host.secureStorage.removeItem(sessionKey).catch(() => {});
    }
  }

  async function run(message, operation) {
    if (state.busy) return;
    state.busy = true;
    state.error = '';
    state.message = message || '';
    draw();
    try { await operation(); }
    catch (error) { errorMessage(error); }
    finally {
      state.busy = false;
      state.message = '';
      draw();
    }
  }

  async function readHome() {
    state.home = await api.home();
    if (!state.home.capabilities.resolutions.some(tier => tier.value === state.resolution))
      state.resolution = state.home.capabilities.defaultResolution;
  }

  function setProject(data) {
    const previous = state.project;
    state.project = data.project;
    state.operation = data.operation;
    if (previous?.revision !== state.project.revision || previous?.id !== state.project.id) state.images = {};
    if (!state.project.stages[state.stage]) state.stage = preferredStage();
  }

  function preferredStage() {
    return stages.slice().reverse().find(([stage]) => state.project?.stages[stage])?.[0] || 'source';
  }

  async function syncProject() {
    const data = await api.view(state.project.id);
    setProject(data);
    return data.operation;
  }

  async function refreshPreviews(...keys) {
    if (!state.project) return;
    await Promise.all([...new Set(keys)].map(async key => {
      if (!key || state.images[key]) return;
      const isEdit = key.startsWith('edit:');
      if (!isEdit && !state.project.stages[key]) return;
      const project = state.project;
      const cacheKey = project.id + ':' + project.revision + ':' + key;
      if (previews.has(cacheKey)) return;
      previews.add(cacheKey);
      try {
        const bytes = await api.asset(project, 'preview', isEdit ? 'edit' : key, isEdit ? key.slice(5) : null);
        if (state.project?.revision === project.revision && state.project?.id === project.id) {
          state.images[key] = imageData(bytes);
          draw();
        }
      } finally { previews.delete(cacheKey); }
    }));
  }

  async function openProject(id, target) {
    setProject(await api.view(id));
    state.target = target;
    state.stage = preferredStage();
    state.compare = state.zoom = false;
    state.tool = state.placement = state.edits = null;
    draw();
    await refreshPreviews(state.stage);
    if (state.operation?.status === 'running') {
      const action = state.operation.action;
      state.message = names[action];
      draw();
      await checkOperation(state.operation);
      if (action === 'extract' || action === 'extend') await finishPipeline();
    }
  }

  async function checkOperation(initial) {
    const operation = await waitForOperation(syncProject, initial, updated => {
      state.operation = updated;
      draw();
    });
    if (operation?.status !== 'succeeded') {
      if (operation?.status === 'failed') pending.delete(state.project.id + ':' + operation.action);
      await readHome().catch(() => {});
      throw new Error(operation?.error || 'This operation is saved. Reopen the project to check its status.');
    }
    pending.delete(state.project.id + ':' + operation.action);
    await syncProject();
    await readHome().catch(() => {});
  }

  async function startOperation(action, fields = {}) {
    const key = state.project.id + ':' + action;
    const existing = pending.get(key);
    const input = existing || { projectId: state.project.id, revision: state.project.revision, requestId: identifier(), ...fields };
    pending.set(key, input);
    state.message = names[action];
    draw();
    let response;
    try { response = await api.action(action, input); }
    catch (error) {
      if (error.status >= 400 && error.status < 500) pending.delete(key);
      throw error;
    }
    state.operation = response.operation;
    await checkOperation(response.operation);
  }

  function projectInput(extra = {}) {
    return { projectId: state.project.id, revision: state.project.revision, ...extra };
  }

  async function finishPipeline() {
    state.stage = preferredStage();
    draw();
    await refreshPreviews(state.stage);
    if (!state.project.stages.hd) {
      state.message = 'Upscaling the flat artwork…';
      draw();
      const input = { projectId: state.project.id, flatRevision: state.project.flatRevision };
      await finishUpscale(stageAction => api.action('upscale', { ...input, stageAction }));
      await syncProject();
      state.stage = preferredStage();
      draw();
      await refreshPreviews(state.stage);
    }
    if (!state.project.stages.vector) await startOperation('vector', { colors: state.colors });
    state.stage = preferredStage();
    draw();
    await refreshPreviews(state.stage);
  }

  async function pollPair(pair) {
    while (state.pair === pair && Date.now() < Date.parse(pair.expiresAt)) {
      await wait(3300);
      if (state.pair !== pair) return;
      try {
        const result = await api.session('claim', pair.token);
        if (state.pair !== pair) return;
        if (result.status !== 'connected') continue;
        token = pair.token;
        await host.secureStorage.setItem(sessionKey, token);
        await readHome();
        state.pair = null;
        state.error = '';
        draw();
        return;
      } catch (error) {
        if (error.status === 401) break;
        state.error = error.message;
        draw();
      }
    }
    if (state.pair === pair) {
      state.pair = null;
      state.error = 'The connection code expired. Sign in again.';
      draw();
    }
  }

  async function refreshEdits() {
    state.edits = await api.action('edit-status', projectInput());
    if (state.edits.candidate) await refreshPreviews('edit:' + state.edits.candidate.id);
  }

  async function waitForEdit() {
    const deadline = Date.now() + 5 * 60_000;
    while (state.edits?.pending && Date.now() < deadline) {
      if (state.edits.pending.status === 'unknown') throw new Error('Syncraft could not confirm the edit. Check the project before retrying.');
      draw();
      await wait(3200);
      await refreshEdits();
    }
    if (state.edits?.pending) throw new Error('Your edit is saved. Reopen AI Edit to check it.');
  }

  const actions = {
    draw,
    open: path => run('', () => host.open(path)),
    signIn: () => run('Creating a secure connection…', async () => {
      state.pair = await api.session('start', null);
      pollPair(state.pair);
      await host.open(state.pair.connectPath);
    }),
    openPair: () => run('', () => host.open(state.pair.connectPath)),
    cancelPair: () => run('', async () => {
      const pair = state.pair;
      state.pair = null;
      await api.session('sign-out', pair.token);
    }),
    signOut: () => run('', async () => {
      await api.session('sign-out');
      await host.secureStorage.removeItem(sessionKey);
      token = null;
      state.home = state.project = state.reference = state.pair = null;
      pending.clear();
    }),
    home: () => run('', async () => { state.project = null; state.reference = null; state.name = ''; await readHome(); }),
    selectWorkflow: value => { state.mode = value; draw(); },
    selectResolution: value => { state.resolution = value; draw(); },
    selectProvider: value => { state.provider = value; },
    selectColors: value => { state.colors = value; },
    capture: kind => run('Reading the reference…', async () => {
      const selected = await (kind === 'file' ? host.readFile() : host.readLayer(kind === 'merged'));
      if (!selected) return;
      state.reference = { ...selected, ...(selected.bytes.byteLength <= 6 * 1024 * 1024 && { preview: imageData(selected.bytes, selected.type) }) };
      state.name = selected.name.replace(/\.[^.]+$/, '');
    }),
    create: () => run('Saving your reference…', async () => {
      const { reference, mode, name } = state;
      const imageUrl = await api.upload(reference);
      const created = await api.action('create', { imageUrl, mode, name });
      await openProject(created.projectId, reference.target);
      state.reference = null;
    }),
    openProject: id => run('Opening your project…', () => openProject(id)),
    selectStage: stage => {
      state.stage = stage;
      if (stage === 'source') state.compare = false;
      draw();
      refreshPreviews(stage).catch(error => { errorMessage(error); draw(); });
    },
    toggleCompare: () => {
      state.compare = !state.compare;
      draw();
      if (state.compare) refreshPreviews('source', state.stage).catch(error => { errorMessage(error); draw(); });
    },
    toggleZoom: () => { state.zoom = !state.zoom; draw(); },
    generate: () => run('', async () => {
      await startOperation('extract', { resolution: state.resolution, provider: state.provider });
      await finishPipeline();
    }),
    resume: () => run('', finishPipeline),
    tool: tool => run('', async () => {
      state.tool = tool;
      state.region = { left: 0, top: 0, right: 1, bottom: 1 };
      state.strokes = [];
      state.brush = 0.045;
      state.pads = emptyPads();
      state.editVersion = null;
      state.editOriginal = false;
      state.prompt = '';
      state.pins = [];
      draw();
      if (['crop', 'erase', 'remove-bg'].includes(tool)) await refreshPreviews('source');
      if (['extend', 'edit'].includes(tool)) await refreshPreviews('flat');
      if (tool === 'edit') { await refreshEdits(); await waitForEdit(); }
    }),
    saveReference: () => run('Saving the reference edit…', async () => {
      await api.action('source-edit', projectInput({ kind: state.tool, region: state.region, strokes: state.strokes }));
      state.tool = null;
      state.stage = 'source';
      state.compare = false;
      await syncProject();
      await refreshPreviews('source');
    }),
    removeBg: () => run('', async () => {
      await startOperation('remove-bg');
      state.tool = null;
      state.stage = 'source';
      state.compare = false;
      await refreshPreviews('source');
    }),
    extend: () => run('', async () => {
      if (!Object.values(state.pads).some(Boolean)) throw new Error('Enter padding for at least one edge.');
      await startOperation('extend', { pads: state.pads });
      state.tool = null;
      await finishPipeline();
    }),
    submitEdit: () => run('Generating an edit preview…', async () => {
      if (state.pins.some(pin => !pin.text.trim())) throw new Error('Add an instruction to each pin or remove it.');
      const key = state.project.id + ':edit-preview';
      const input = pending.get(key) || projectInput({ requestId: identifier(), prompt: state.prompt,
        comments: state.pins.map(pin => ({ ...pin })), previewId: state.edits?.candidate?.id ?? null });
      pending.set(key, input);
      try { state.edits = await api.action('edit-preview', input); }
      catch (error) {
        if (error.status >= 400 && error.status < 500) pending.delete(key);
        throw error;
      }
      pending.delete(key);
      state.editOriginal = false;
      state.prompt = '';
      state.pins = [];
      await refreshEdits();
      await waitForEdit();
      await readHome();
    }),
    toggleEditOriginal: () => { state.editOriginal = !state.editOriginal; state.editVersion = null; draw(); },
    previewVersion: id => run('', async () => {
      state.editVersion = id; state.editOriginal = false;
      await refreshPreviews('edit:' + id);
    }),
    changeEdit: (change, editId) => run('Saving your artwork…', async () => {
      state.edits = await api.action('edit-change', projectInput({ change, editId }));
      state.editVersion = null;
      state.pins = [];
      if (change !== 'discard') { state.tool = null; await syncProject(); await finishPipeline(); }
    }),
    export: (kind, openPsd) => run('Preparing ' + kind.toUpperCase() + '…', async () => {
      const bytes = await api.asset(state.project, kind);
      const name = state.project.name.replace(/[^a-z0-9_-]/gi, '_') || 'Syncraft';
      await host.save(bytes, name + '.' + kind, openPsd);
    }),
    choosePlacement: () => run('', async () => {
      const target = host.activeDocument();
      if (!target) throw new Error('Open the Photoshop document that should receive the artwork.');
      if (!state.target || state.target.id !== target.id) state.placement = target;
      else await placeArtwork(target);
    }),
    cancelPlacement: () => { state.placement = null; draw(); },
    place: () => run('Placing your artwork…', () => placeArtwork(state.placement)),
  };

  async function placeArtwork(target) {
    if (!target) return;
    await host.place(await api.asset(state.project, 'png'), target);
    state.placement = null;
  }

  draw();
  run('Checking your session…', async () => {
    const saved = await host.secureStorage.getItem(sessionKey);
    token = typeof saved === 'string' ? saved : saved?.length ? String.fromCharCode(...saved) : null;
    if (token) await readHome();
  });
  return actions;
}

module.exports = { mount };
