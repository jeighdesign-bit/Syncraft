const { node, div, button, field, label, note, section, preview, position } = require('./ui');

const sides = ['top', 'right', 'bottom', 'left'];
const percent = n => n * 100 + '%';

function regionFrom(a, b) {
  return { left: Math.min(a[0], b[0]), right: Math.max(a[0], b[0]), top: Math.min(a[1], b[1]), bottom: Math.max(a[1], b[1]) };
}

function box(region) {
  if (!region) return null;
  return div('crop-box');
}

function showBox(element, region) {
  if (!element) return;
  element.style.left = percent(region.left);
  element.style.top = percent(region.top);
  element.style.width = percent(region.right - region.left);
  element.style.height = percent(region.bottom - region.top);
}

function mark(point, size, overlay) {
  const rect = overlay.getBoundingClientRect();
  const diameter = Math.max(4, Math.min(rect.width, rect.height) * size);
  return node('div', { class: 'mark', style: {
    left: 'calc(' + percent(point[0]) + ' - ' + diameter / 2 + 'px)',
    top: 'calc(' + percent(point[1]) + ' - ' + diameter / 2 + 'px)',
    width: diameter + 'px', height: diameter + 'px',
  } });
}

function drawTool(state, actions) {
  let last = null;
  let begin = null;
  let stroke = null;
  let selector = box(state.region);
  if (selector) showBox(selector, state.region);
  const overlay = node('div', {
    class: 'overlay',
    onMouseDown: event => {
      const p = position(event, overlay);
      if (!p) return;
      if (state.tool === 'crop') {
        begin = p;
        if (selector) overlay.removeChild(selector);
        selector = box(state.region || regionFrom(p, p));
        overlay.appendChild(selector);
        showBox(selector, regionFrom(p, p));
      } else if (state.strokes.length < 40 && state.strokes.reduce((sum, line) => sum + line.points.length, 0) < 1550) {
        stroke = { size: state.brush, points: [p] };
        last = p;
        state.strokes.push(stroke);
        overlay.appendChild(mark(p, stroke.size, overlay));
      }
    },
    onMouseMove: event => {
      const p = position(event, overlay);
      if (!p) return;
      if (begin) {
        state.region = regionFrom(begin, p);
        showBox(selector, state.region);
      } else if (stroke && stroke.points.length < 50 && Math.hypot(p[0] - last[0], p[1] - last[1]) > 0.008) {
        last = p;
        stroke.points.push(p);
        overlay.appendChild(mark(p, stroke.size, overlay));
      }
    },
    onMouseUp: () => { begin = null; stroke = null; },
    onMouseLeave: () => { begin = null; stroke = null; },
  }, selector);
  for (const line of state.strokes) for (const point of line.points) overlay.appendChild(mark(point, line.size, overlay));
  const cropping = state.tool === 'crop';
  const regionInputs = cropping && div('row', sides.map(side => label(side, field(
    Math.round((state.region?.[side] ?? (side === 'right' || side === 'bottom' ? 1 : 0)) * 100),
    value => {
      state.region ||= { top: 0, left: 0, right: 1, bottom: 1 };
      state.region[side] = Math.min(100, Math.max(0, Number(value))) / 100;
      if (selector) showBox(selector, state.region);
    }, { type: 'number', min: 0, max: 100 },
  ))));
  return section(cropping ? 'Crop Region' : 'Erase Noise',
    note(cropping ? (state.project.mode === 'logo' ? 'Frame the full logo tightly.' : 'Frame the printed area you want to extract.')
      : 'Brush over noise in the reference to make it transparent.'),
    preview(state.images.source, { overlay }),
    regionInputs,
    !cropping && label('Brush size', field(Math.round(state.brush * 100), value => { state.brush = Number(value) / 100; },
      { type: 'range', min: 1, max: 20 })),
    div('row', button(cropping ? 'Use Full Image' : 'Undo', () => {
      if (cropping) actions.tool(null);
      else { state.strokes.pop(); actions.draw(); }
    }, { disabled: state.busy }),
    button(cropping ? 'Apply Crop' : 'Apply Erase', actions.saveReference,
      { class: 'primary', disabled: state.busy || !state.images.source })),
    !cropping && button('Cancel', () => actions.tool(null), { class: 'quiet', disabled: state.busy }),
  );
}

function aiEdit(state, actions) {
  const { candidate, versions = [], pending } = state.edits || {};
  const id = state.editVersion || candidate?.id;
  const showingFlat = state.editOriginal || !id;
  const source = showingFlat ? state.images.flat : state.images['edit:' + id];
  const overlay = node('div', { class: 'overlay', onClick: event => {
    const p = position(event, event.currentTarget || overlay);
    if (!p || state.busy || state.pins.length >= 8 || state.editVersion) return;
    state.pins.push({ x: p[0], y: p[1], text: '' });
    actions.draw();
  } }, state.pins.map((pin, i) => node('div', { class: 'pin', style: { left: percent(pin.x), top: percent(pin.y) } }, String(i + 1))));
  const cost = state.home.capabilities.costs.artworkEdit;
  return section('AI Edit', preview(source, { overlay }), note('Click the artwork to pin a comment.'),
    field(state.prompt, value => { state.prompt = value; }, { tag: 'textarea', maxlength: 1500, placeholder: 'Describe what to change', 'aria-label': 'Edit instruction' }),
    state.pins.map((pin, i) => div('split', label('Pin ' + (i + 1), field(pin.text, value => { pin.text = value; }, { maxlength: 300 })),
      button('Remove', () => { state.pins.splice(i, 1); actions.draw(); }, { class: 'quiet' }))),
    pending && note('Your AI Edit is processing.'),
    div('row', button('Close', () => actions.tool(null), { disabled: state.busy }),
      button('Generate Preview · ⚡' + cost, actions.submitEdit, { class: 'primary', disabled: state.busy || Boolean(pending) || Boolean(state.editVersion) })),
    candidate && div('row',
      button(state.editOriginal ? 'Show Preview' : 'Show Original', actions.toggleEditOriginal, { disabled: state.busy }),
      button('Discard', () => actions.changeEdit('discard', candidate.id), { disabled: state.busy }),
      button('Apply Edit', () => actions.changeEdit('accept', candidate.id), { disabled: state.busy })),
    versions.length > 0 && headingVersions(versions, state, actions),
  );
}

function headingVersions(versions, state, actions) {
  return div('stack', node('h2', {}, 'Versions'), versions.slice().reverse().map(item =>
    div('split', button((item.prompt || 'Saved version').slice(0, 48), () => actions.previewVersion(item.id), { class: 'version', disabled: state.busy }),
      button('Restore', () => actions.changeEdit('restore', item.id), { disabled: state.busy || Boolean(state.edits.candidate) }))));
}

function extendTool(state, actions) {
  const cost = state.home.capabilities.costs.extend;
  const frame = div('extend-frame', preview(state.images.flat, {}));
  function updateFrame() {
    for (const side of sides) frame.style['padding' + side[0].toUpperCase() + side.slice(1)] = Math.min(40, state.pads[side] / 12) + 'px';
  }
  updateFrame();
  return section('Extend Design', note('Set how many pixels to add to each edge.'), frame,
    div('fields', sides.slice(0, 2).map(side => padInput(side))),
    div('fields', sides.slice(2).map(side => padInput(side))),
    div('row', button('Cancel', () => actions.tool(null), { disabled: state.busy }),
      button('Extend · ⚡' + cost, actions.extend, { class: 'primary', disabled: state.busy })));

  function padInput(side) {
    return label(side[0].toUpperCase() + side.slice(1), field(state.pads[side], value => {
      state.pads[side] = Math.max(0, Math.round(Number(value) || 0));
      updateFrame();
    }, { type: 'number', min: 0 }));
  }
}

function activeTool(state, actions) {
  if (state.tool === 'crop' || state.tool === 'erase') return drawTool(state, actions);
  if (state.tool === 'extend') return extendTool(state, actions);
  if (state.tool === 'edit') return aiEdit(state, actions);
  if (state.tool === 'remove-bg') return section('Remove BG',
    preview(state.images.source), note('This removes the background from the reference and clears its old extraction results.'),
    div('row', button('Cancel', () => actions.tool(null), { disabled: state.busy }),
      button('Remove BG · ⚡' + state.home.capabilities.costs.removeBg, actions.removeBg, { class: 'primary', disabled: state.busy })));
  return null;
}

module.exports = { activeTool };
