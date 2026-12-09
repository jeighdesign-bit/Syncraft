function node(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key === 'style') Object.assign(element.style, value);
    else if (key.startsWith('on')) element.addEventListener(key.slice(2).toLowerCase(), value);
    else element.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    element.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return element;
}

const div = (className, ...children) => node('div', { class: className }, ...children);
const label = (name, child) => node('label', {}, name, child);
const note = (text, cls = 'hint') => node('p', { class: cls }, text);
const heading = (text, level = 'h2') => node(level, {}, text);
const button = (text, onClick, opts = {}) => node('button', {
  type: 'button', class: opts.class, onClick, disabled: opts.disabled, 'aria-pressed': opts.pressed,
}, text);
const section = (title, ...children) => div('section stack', heading(title), ...children);

function select(value, items, onChange, disabled) {
  return node('select', { value, onChange: e => onChange(e.target.value), disabled },
    items.map(([id, text]) => node('option', { value: id, selected: id === value }, text)));
}

function field(value, onInput, options = {}) {
  const { tag = 'input', ...attrs } = options;
  const element = node(tag, { ...attrs, onInput: e => onInput(e.target.value) });
  element.value = value;
  return element;
}

function preview(data, opts = {}) {
  if (!data) return div('preview empty', note(opts.empty || 'Loading preview…'));
  const image = node('img', { src: data, alt: opts.alt || 'Artwork preview', draggable: 'false' });
  return div('preview', div('artboard' + (opts.zoom ? ' zoom' : '') + (opts.overlay ? ' editable' : ''), image, opts.overlay));
}

function position(event, element) {
  const rect = element.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const clamp = value => Math.min(1, Math.max(0, value));
  return [clamp((event.clientX - rect.left) / rect.width), clamp((event.clientY - rect.top) / rect.height)];
}

module.exports = { node, div, label, note, heading, button, section, select, field, preview, position };
