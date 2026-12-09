const { app, constants, core, action } = require('photoshop');
const { shell, storage } = require('uxp');
const fs = storage.localFileSystem;
const binary = storage.formats.binary;
const config = require('./config');
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

function activeDocument() {
  if (!app.documents.length) return null;
  const document = app.activeDocument;
  return { id: document.id, name: document.title || document.name };
}

function selectionPath(layers, id) {
  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i];
    if (layer.id === id) return [i];
    if (layer.kind === constants.LayerKind.GROUP) {
      const nested = selectionPath(layer.layers, id);
      if (nested) return [i, ...nested];
    }
  }
  return null;
}

function isolate(layers, [chosen, ...rest]) {
  for (let i = 0; i < layers.length; i++) layers[i].visible = i === chosen;
  if (rest.length) isolate(layers[chosen].layers, rest);
}

async function temporaryFile(name) {
  const folder = await fs.getTemporaryFolder();
  return folder.createFile(Date.now() + '-' + Math.floor(Math.random() * 1e6) + '-' + name);
}

async function readLayer(merged) {
  const target = activeDocument();
  if (!target) throw new Error('Open a Photoshop document first.');
  const document = app.activeDocument;
  const layers = document.activeLayers;
  if (!merged && layers.length !== 1) throw new Error('Select one layer or group, or choose Merged document.');
  if (!merged && (layers[0].isClippingMask || layers[0].kind === constants.LayerKind.ADJUSTMENT))
    throw new Error('This layer depends on other layers. Choose Merged document.');
  const layerPath = merged ? null : selectionPath(document.layers, layers[0].id);
  if (!merged && !layerPath) throw new Error('The selected layer is unavailable.');
  const name = (merged ? target.name : layers[0].name).replace(/[^\w -]/g, '').slice(0, 60) || 'Reference';
  const file = await temporaryFile('source.png');
  try {
    await core.executeAsModal(async () => {
      if (activeDocument()?.id !== target.id) throw new Error('The active document changed. Choose the reference again.');
      const scratch = await document.duplicate('Syncraft — Reference', merged);
      try {
        if (layerPath) {
          isolate(scratch.layers, layerPath);
          try { await scratch.trim(constants.TrimType.TRANSPARENT); }
          catch { throw new Error('This layer has no visible pixels. Choose a different reference.'); }
        }
        if (scratch.mode !== constants.DocumentMode.RGB) await scratch.changeMode(constants.ChangeMode.RGB);
        if (scratch.bitsPerChannel !== constants.BitsPerChannelType.EIGHT) scratch.bitsPerChannel = constants.BitsPerChannelType.EIGHT;
        const scale = Math.min(1, 8192 / Math.max(scratch.width, scratch.height), Math.sqrt(40_000_000 / (scratch.width * scratch.height)));
        if (scale < 1) await scratch.resizeImage(Math.floor(scratch.width * scale), Math.floor(scratch.height * scale));
        await scratch.saveAs.png(file, {}, true);
      } finally {
        await scratch.closeWithoutSaving();
      }
    }, { commandName: 'Capture Syncraft reference' });
    return { name: name + '.png', type: MIME.png, bytes: await file.read({ format: binary }), target };
  } finally {
    await file.delete().catch(() => {});
  }
}

async function readFile() {
  const file = await fs.getFileForOpening({ types: Object.keys(MIME), allowMultiple: false });
  if (!file) return null;
  const type = MIME[file.name.split('.').pop().toLowerCase()];
  if (!type) throw new Error('Choose a PNG, JPEG or WebP image.');
  return { name: file.name, type, bytes: await file.read({ format: binary }) };
}

async function save(bytes, fileName, openPsd) {
  const file = await fs.getFileForSaving(fileName);
  if (!file) return false;
  await file.write(bytes, { format: binary });
  if (openPsd) await core.executeAsModal(() => app.open(file), { commandName: 'Open Syncraft layered PSD' });
  return true;
}

async function place(bytes, target) {
  const file = await temporaryFile('Syncraft artwork.png');
  try {
    await file.write(bytes, { format: binary });
    await core.executeAsModal(async () => {
      if (!target || activeDocument()?.id !== target.id) throw new Error('The active document changed. Confirm the placement again.');
      const [result] = await action.batchPlay([{
        _obj: 'placeEvent', null: { _path: fs.createSessionToken(file), _kind: 'local' },
        _options: { dialogOptions: 'dontDisplay' },
      }], {});
      if (result?._obj === 'error') throw new Error('Photoshop could not place the PNG.');
    }, { commandName: 'Place Syncraft artwork' });
  } finally {
    await file.delete().catch(() => {});
  }
}

async function open(path) {
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) throw new Error('Invalid Syncraft link.');
  const result = await shell.openExternal(config.origin + path, 'Open Syncraft in your browser.');
  if (result) throw new Error('Could not open Syncraft in the browser.');
}

module.exports = { activeDocument, readLayer, readFile, save, place, open, secureStorage: storage.secureStorage };
