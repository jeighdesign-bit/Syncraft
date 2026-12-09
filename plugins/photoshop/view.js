const { node, div, label, note, heading, button, section, select, field, preview } = require('./ui');
const { activeTool } = require('./tools');

const stages = [['source', 'Reference'], ['flat', 'Flat'], ['hd', 'HD'], ['vector', 'Vector']];
const flow = [['mockup_preserve', 'Keep All Artwork'], ['mockup_erase', 'Extract Pattern Only']];
const colors = [['auto', 'Auto'], ['16', '16 colors'], ['8', '8 colors'], ['4', '4 colors'], ['2', '2 colors']];
const typeName = mode => mode === 'logo' ? 'Logo Extraction' : 'Garment Extraction';

function signIn(state, actions) {
  return div('stack',
    heading('Connect to Syncraft', 'h1'),
    note('Sign in to use your Syncraft projects and credits in Photoshop.', 'muted'),
    state.pair ? div('section stack', note('Enter this code on the Syncraft connection page.'), div('code', state.pair.code),
      button('Open Connection Page', actions.openPair, { class: 'primary' }),
      button('Start Over', actions.cancelPair, { class: 'quiet' }))
      : button('Sign In', actions.signIn, { class: 'primary', disabled: state.busy }));
}

function home(state, actions) {
  const reference = state.reference;
  return div('stack',
    heading('New extraction', 'h1'),
    section('Source',
      div('row',
        button('Selected Layer', () => actions.capture('layer'), { disabled: state.busy }),
        button('Choose File', () => actions.capture('file'), { disabled: state.busy })),
      button('Use Merged Document', () => actions.capture('merged'), { class: 'quiet', disabled: state.busy }),
      reference ? div('stack', note(reference.name), preview(reference.preview, { empty: 'Preview available after the reference is saved.' }))
        : note('Choose the layer or image you want to extract.')),
    section('Extraction',
      div('row',
        button('Garment', () => actions.selectWorkflow('mockup_preserve'), { pressed: state.mode !== 'logo', disabled: state.busy }),
        button('Logo', () => actions.selectWorkflow('logo'), { pressed: state.mode === 'logo', disabled: state.busy })),
      state.mode !== 'logo' && label('Garment mode', select(state.mode, flow, actions.selectWorkflow, state.busy)),
      label('Project name', field(state.name, value => { state.name = value; }, { type: 'text', maxlength: 100, placeholder: 'Untitled project' })),
      button('Continue', actions.create, { class: 'primary', disabled: state.busy || !reference })),
    state.home.recent.length > 0 && section('Recent projects', state.home.recent.map(item =>
      node('button', { type: 'button', class: 'project-link', onClick: () => actions.openProject(item.id), disabled: state.busy },
        node('strong', {}, item.name), node('span', {}, typeName(item.mode) + (item.access === 'view' ? ' · View only' : ''))))),
    div('row', button('Open Syncraft', () => actions.open('/workspace'), { class: 'quiet', disabled: state.busy }),
      button('Sign Out', actions.signOut, { class: 'quiet', disabled: state.busy })));
}

function resultPreview(state, actions) {
  return div('stack',
    div('row', stages.map(([stage, name]) => button(name, () => actions.selectStage(stage), {
      class: 'tab', pressed: state.stage === stage, disabled: !state.project.stages[stage],
    }))),
    state.compare
      ? div('compare', div('stack', note('Reference'), preview(state.images.source)),
        div('stack', note(stages.find(([key]) => key === state.stage)?.[1] || 'Result'), preview(state.images[state.stage])))
      : preview(state.images[state.stage], { zoom: state.zoom }),
    div('row',
      button(state.compare ? 'Close Comparison' : 'Before / After', actions.toggleCompare,
        { class: 'quiet', disabled: !state.project.stages.flat || state.stage === 'source' }),
      button(state.zoom ? 'Fit' : 'Zoom', actions.toggleZoom, { class: 'quiet', disabled: state.compare }))
  );
}

function generation(state, actions) {
  const { resolutions, vela } = state.home.capabilities;
  const tier = resolutions.find(option => option.value === state.resolution) || resolutions[0];
  const { flat, hd, vector } = state.project.stages;
  const recover = flat && !vector;
  const buttonText = recover ? (hd ? 'Retry Vector · Free' : 'Resume Upscale · Free') : 'Generate · ⚡' + tier.credits;
  return section('Extraction settings',
    !recover && label('Resolution', select(tier.value, resolutions.map(option => [option.value, option.value + ' · ⚡' + option.credits]), actions.selectResolution, state.busy)),
    vela && !recover && label('Model', select(state.provider, [['default', 'Syncraft'], ['vela', 'Syncraft Vela']], actions.selectProvider, state.busy)),
    label('Vector colors', select(state.colors, colors, actions.selectColors, state.busy)),
    !recover && state.home.account.credits < tier.credits
      ? button('Get Credits', () => actions.open('/workspace?topup=open'), { class: 'primary', disabled: state.busy })
      : button(buttonText, recover ? actions.resume : actions.generate, { class: 'primary', disabled: state.busy || !state.project.stages.source || state.operation?.status === 'interrupted' }));
}

function projectTools(state, actions) {
  const { flat } = state.project.stages;
  const { removeBg, artworkEdit, extend } = state.home.capabilities.costs;
  return section('Actions',
    div('row', button('Crop Region', () => actions.tool('crop'), { disabled: state.busy }),
      button('Erase Noise', () => actions.tool('erase'), { disabled: state.busy }),
      button('Remove BG · ⚡' + removeBg, () => actions.tool('remove-bg'), { disabled: state.busy })),
    div('row', button('AI Edit · ⚡' + artworkEdit, () => actions.tool('edit'), { disabled: state.busy || !flat }),
      button('Extend Design · ⚡' + extend, () => actions.tool('extend'), { disabled: state.busy || !flat })));
}

function exportsSection(state, actions) {
  const { flat, hd, vector } = state.project.stages;
  const raster = flat || hd;
  return section('Export',
    div('row',
      button('Open Layered PSD', () => actions.export('psd', true), { class: 'primary', disabled: state.busy || !vector }),
      button('Place PNG', actions.choosePlacement, { disabled: state.busy || !raster })),
    state.placement && div('callout stack',
      note('Place the artwork in “' + state.placement.name + '”?'),
      div('row', button('Cancel', actions.cancelPlacement), button('Place Here', actions.place, { class: 'primary', disabled: state.busy }))),
    div('row', [['png', 'PNG'], ['jpg', 'JPEG'], ['svg', 'SVG'], ['psd', 'PSD'], ['zip', 'ZIP']].map(([kind, name]) =>
      button(name, () => actions.export(kind, false), { disabled: state.busy || (kind === 'svg' || kind === 'psd' ? !vector : !raster) }))),
    note(vector ? 'Layered PSD has a 2,048 px long edge. Export SVG for editable Illustrator paths.' : 'Layered PSD becomes available when the vector is ready.'));
}

function workspace(state, actions) {
  const owner = state.project.access !== 'view';
  return div('stack',
    div('split', button('← Projects', actions.home, { class: 'quiet', disabled: state.busy }),
      button('Open in Syncraft ↗', () => actions.open('/workspace/' + state.project.id), { class: 'quiet' })),
    heading(state.project.name, 'h1'),
    note(typeName(state.project.mode) + (owner ? '' : ' · View only')),
    state.operation?.status === 'interrupted' && note('Syncraft could not confirm the last operation. Check your project and credit balance before retrying.', 'callout'),
    activeTool(state, actions) || div('stack', resultPreview(state, actions),
      owner && generation(state, actions), owner && projectTools(state, actions), owner && exportsSection(state, actions)));
}

function render(root, state, actions) {
  const credits = state.home?.account?.credits;
  const header = div('top', node('span', { class: 'brand' }, 'Syncraft'),
    typeof credits === 'number' ? button('⚡ ' + credits + ' credits', () => actions.open('/workspace?topup=open'), { class: 'balance' })
      : node('span', { class: 'hint' }, 'Photoshop'));
  const error = state.error && node('p', { class: 'callout error', role: 'alert' }, state.error);
  const message = state.message && node('p', { class: 'callout', role: 'status' }, state.message);
  const content = state.home ? (state.project ? workspace(state, actions) : home(state, actions)) : signIn(state, actions);
  while (root.firstChild) root.removeChild(root.firstChild);
  root.appendChild(header);
  root.appendChild(div('stack', error, message, content));
}

module.exports = { render, stages };
